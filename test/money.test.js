import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, createPlayer, getGame, sha256, DAY } from '../src/db.js';
import { verifyToken } from '../src/tokens.js';
import { bearerPlayer } from '../src/api.js';
import * as money from '../src/money.js';
import { moneyV1, stripeWebhook } from '../src/money-api.js';
import { verifyWebhook, hmacHex } from '../src/stripe.js';

const env = { SITE_URL: 'https://rg.test', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' };
const SITE = 'https://rg.test';
const req = (ip = '1.2.3.4') => new Request('https://rg.test/api/v1/ads/start', { headers: { 'cf-connecting-ip': ip } });

// Stripe stand-in: records calls and answers by path.
let calls = [], answers = {};
const realFetch = globalThis.fetch;
beforeEach(() => {
  calls = []; answers = {};
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname, body: init.body ? new URLSearchParams(init.body) : u.searchParams, headers: init.headers });
    const a = answers[`${init.method} ${u.pathname}`];
    const out = typeof a === 'function' ? a() : a;
    if (out instanceof Error) return new Response(JSON.stringify({ error: { message: out.message } }), { status: 400 });
    return new Response(JSON.stringify(out || {}), { status: 200 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

async function setup() {
  const DB = fakeD1();
  await migrate(DB);
  const devId = await createPlayer(DB, { name: 'dev', email: 'dev@example.com' });
  await DB.prepare('INSERT INTO developers (player_id, name, created_at) VALUES (?, ?, 0)').bind(devId, 'dev').run();
  for (const slug of ['dodge', 'other']) {
    await DB.prepare(`INSERT INTO games (slug, title, kind, developer, owner_id, live, released_at, created_at) VALUES (?, ?, 'hosted', 'dev', ?, 1, 0, 0)`).bind(slug, slug, devId).run();
  }
  const player = await createPlayer(DB, { name: 'sam', email: 'sam@example.com' });
  return { DB, devId, player, game: () => getGame(DB, 'dodge') };
}
const rewind = (DB, view, ms) => DB.prepare('UPDATE ad_views SET started_at = started_at - ? WHERE id = ?').bind(ms, view).run();
const approve = async (DB, slug) => { await DB.prepare('UPDATE games SET ads_agreed_at = 1 WHERE slug = ?').bind(slug).run(); return money.reviewAds(DB, slug, { status: 'approved' }); };
const secretOf = start => new URL(start.url).searchParams.get('s');

test('accepting the terms joins the ad loop at once; paid ads wait for approval', async () => {
  const { DB, game } = await setup();
  assert.deepEqual(await money.startAd(DB, env, req(), SITE, await game(), { format: 'rewarded' }, null), { fill: false, reason: 'not-in-ad-loop' });
  await DB.prepare('UPDATE games SET live = 0 WHERE slug = ?').bind('dodge').run();
  await assert.rejects(money.requestAds(DB, await game()), /Publish the game first/);
  await DB.prepare('UPDATE games SET live = 1 WHERE slug = ?').bind('dodge').run();
  await assert.rejects(money.requestAds(DB, await game(), { formats: ['rewarded'] }), /ad terms/);
  await assert.rejects(money.reviewAds(DB, 'dodge', { status: 'approved' }), /hasn't accepted/);
  await money.createCampaign(DB, { name: 'Acme', headline: 'Acme chairs', cpmCents: 800, budgetCents: 10000 });
  const asked = await money.requestAds(DB, await game(), { formats: ['rewarded'], agree: true });
  assert.equal(asked.status, 'requested');
  assert.ok(asked.agreedAt);
  assert.equal(asked.inLoop, true);
  assert.equal(asked.monetized, false);
  assert.equal((await money.adsQueue(DB))[0].status, 'requested');
  // In the loop but not monetized: ads run, but only the unpaid rotation, even with a sponsor waiting.
  const env2 = { ...env, ADSENSE_CLIENT: 'ca-pub-1' };
  for (let i = 0; i < 5; i++) {
    await DB.prepare('DELETE FROM ad_views').run();
    const s = await money.startAd(DB, env2, req(), SITE, await game(), { format: 'rewarded', mode: 'portal' }, null);
    assert.equal(s.fill, true);
    assert.equal(s.source, 'house');
  }
  await assert.rejects(money.reviewAds(DB, 'dodge', { status: 'rejected' }), /Say why/);
  await money.reviewAds(DB, 'dodge', { status: 'approved' });
  assert.equal(money.adsView(await game()).monetized, true);
  await DB.prepare('DELETE FROM ad_views').run();
  const s = await money.startAd(DB, env, req(), SITE, await game(), { format: 'rewarded' }, null);
  assert.equal(s.source, 'sponsor');
  // Only the formats asked for are on.
  assert.equal((await money.startAd(DB, env, req(), SITE, await game(), { format: 'midgame' }, null)).reason, 'not-in-ad-loop');
  // Rejected or paused games leave the loop.
  await money.reviewAds(DB, 'dodge', { status: 'paused' });
  assert.equal((await money.startAd(DB, env, req(), SITE, await game(), { format: 'rewarded' }, null)).reason, 'not-in-ad-loop');
});

test('a rewarded ad has to run its time, counts once, and signs a receipt that is not a login', async () => {
  const { DB, game, player } = await setup();
  await approve(DB, 'dodge');
  const s = await money.startAd(DB, env, req(), SITE, await game(), { format: 'rewarded' }, player);
  assert.equal((await money.completeAd(DB, env, s.view, secretOf(s))).status, 400, 'too early');
  assert.equal((await money.completeAd(DB, env, s.view, 'wrong')).status, 404);
  await rewind(DB, s.view, 15000);
  const r = await money.completeAd(DB, env, s.view, secretOf(s));
  assert.equal(r.rewarded, true);
  const claims = await verifyToken(DB, env, r.receipt, { aud: 'dodge' });
  assert.equal(claims.sub, player);
  assert.equal(claims.use, 'receipt');
  assert.equal((await money.completeAd(DB, env, s.view, secretOf(s))).status, 409, 'once');
  const fake = new Request('https://rg.test', { headers: { authorization: 'Bearer ' + r.receipt } });
  assert.equal(await bearerPlayer(DB, env, fake, 'dodge'), null, 'a receipt never signs anyone in');
});

test('midgame ads are spaced out, and ad unlocks grant the item', async () => {
  const { DB, game, player } = await setup();
  await approve(DB, 'dodge');
  const m1 = await money.startAd(DB, env, req(), SITE, await game(), { format: 'midgame' }, null);
  assert.equal(m1.fill, true);
  assert.equal((await money.startAd(DB, env, req(), SITE, await game(), { format: 'midgame' }, null)).reason, 'too-soon');
  assert.equal((await money.startAd(DB, env, req('5.6.7.8'), SITE, await game(), { format: 'midgame' }, null)).fill, true, 'another visitor');

  await money.putProduct(DB, await game(), 'skin.gold', { title: 'Gold skin', adUnlock: 2, priceCents: 199 });
  assert.equal((await money.startAd(DB, env, req(), SITE, await game(), { format: 'rewarded', sku: 'skin.gold' }, null)).reason, 'signin');
  for (let i = 1; i <= 2; i++) {
    const s = await money.startAd(DB, env, req(), SITE, await game(), { format: 'rewarded', sku: 'skin.gold' }, player);
    await rewind(DB, s.view, 15000);
    const r = await money.completeAd(DB, env, s.view, secretOf(s));
    assert.equal(r.progress, i);
    assert.equal(r.unlocked, i === 2);
  }
  assert.deepEqual((await money.owned(DB, player, 'dodge')).map(o => [o.sku, o.source]), [['skin.gold', 'ads']]);
  const store = await money.storeFor(DB, await game(), player);
  assert.equal(store.items[0].owned, true);
});

test('products check their prices and keep sold items', async () => {
  const { DB, game, player } = await setup();
  await assert.rejects(money.putProduct(DB, await game(), 'Bad Sku!', { title: 'x' }), /sku/);
  await assert.rejects(money.putProduct(DB, await game(), 'cheap', { title: 'Cheap', priceCents: 10 }), /99 cents/);
  await assert.rejects(money.putProduct(DB, await game(), 'free', { title: 'Free' }), /cash price/);
  const p = await money.putProduct(DB, await game(), 'pass', { title: 'Season pass', kind: 'pass', priceCents: 499, adUnlock: 3 });
  assert.equal(p.kind, 'pass');
  assert.match(p.note, /joins the ad loop/);
  await money.grant(DB, player, 'dodge', 'pass', 'cash', Date.now() + DAY);
  assert.deepEqual(await money.deleteProduct(DB, await game(), 'pass'), { deleted: false, active: false });
  assert.equal((await money.listProducts(DB, await game())).length, 0);
  // A coin game shows the coin price ($15 cash = $10 coin).
  await DB.prepare('UPDATE games SET coin = 1 WHERE slug = ?').bind('dodge').run();
  assert.equal((await money.putProduct(DB, await game(), 'big', { title: 'Big', priceCents: 1500 })).coinPriceCents, 1000);
});

test('a sale through Stripe grants the item, credits 90% after fees with a hold, and a refund takes it back', async () => {
  const { DB, game, player, devId } = await setup();
  await money.putProduct(DB, await game(), 'skin.gold', { title: 'Gold skin', priceCents: 999 });
  answers['POST /v1/checkout/sessions'] = { id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' };
  const co = await money.createCheckout(DB, env, SITE, await game(), player, 'skin.gold');
  assert.equal(co.url, 'https://checkout.stripe.test/cs_1');
  const sent = calls[0].body;
  assert.equal(sent.get('mode'), 'payment');
  assert.equal(sent.get('line_items[0][price_data][unit_amount]'), '999');
  assert.equal(sent.get('client_reference_id'), co.order);
  assert.equal(calls[0].headers['idempotency-key'], co.order);

  answers['GET /v1/payment_intents/pi_1'] = { latest_charge: { balance_transaction: { fee: 59 } } };
  const ev = { id: 'evt_1', type: 'checkout.session.completed', data: { object: { client_reference_id: co.order, payment_status: 'paid', payment_intent: 'pi_1', amount_total: 999, total_details: { amount_tax: 0 } } } };
  await money.handleStripeEvent(DB, env, ev);
  assert.deepEqual(await money.handleStripeEvent(DB, env, ev), { duplicate: true });
  assert.equal((await money.orderStatus(DB, co.order, player)).paid, true);
  assert.equal((await money.owned(DB, player, 'dodge'))[0].sku, 'skin.gold');
  const b = await money.balances(DB, devId);
  assert.equal(b.pendingCents, Math.floor((999 - 59) * 0.9));
  assert.equal(b.availableCents, 0, 'held for 30 days');
  await assert.rejects(money.createCheckout(DB, env, SITE, await game(), player, 'skin.gold'), /already own/);

  await money.handleStripeEvent(DB, env, { id: 'evt_2', type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_1', amount: 999, amount_refunded: 999, refunded: true } } });
  const after = await money.balances(DB, devId);
  assert.equal(after.pendingCents + after.availableCents, 0);
  assert.equal((await money.owned(DB, player, 'dodge')).length, 0);
});

test('a monthly pass renews from invoices and ends when the subscription does', async () => {
  const { DB, game, player, devId } = await setup();
  await money.putProduct(DB, await game(), 'vip', { title: 'VIP', kind: 'pass', priceCents: 499 });
  answers['POST /v1/checkout/sessions'] = { id: 'cs_2', url: 'https://checkout.stripe.test/cs_2' };
  const co = await money.createCheckout(DB, env, SITE, await game(), player, 'vip');
  assert.equal(calls[0].body.get('mode'), 'subscription');
  assert.equal(calls[0].body.get('line_items[0][price_data][recurring][interval]'), 'month');
  await money.handleStripeEvent(DB, env, { id: 'e1', type: 'checkout.session.completed', data: { object: { client_reference_id: co.order, payment_status: 'paid', subscription: 'sub_1', amount_total: 499 } } });
  const end = Math.floor((Date.now() + 40 * DAY) / 1000);
  answers['GET /v1/charges/ch_9'] = { balance_transaction: { fee: 44 } };
  await money.handleStripeEvent(DB, env, { id: 'e2', type: 'invoice.paid', data: { object: { id: 'in_1', subscription: 'sub_1', amount_paid: 499, tax: 0, charge: 'ch_9', lines: { data: [{ period: { end } }] } } } });
  const own = await money.owned(DB, player, 'dodge');
  assert.ok(own[0].expiresAt >= end * 1000);
  assert.equal((await money.balances(DB, devId)).pendingCents, Math.floor((499 - 44) * 0.9));
  await money.handleStripeEvent(DB, env, { id: 'e3', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', current_period_end: Math.floor(Date.now() / 1000) - 10 } } });
  assert.equal((await money.owned(DB, player, 'dodge')).length, 0);
});

test('Connect status webhook uses its own secret and cannot fulfill purchases', async () => {
  const { DB, devId } = await setup();
  await DB.prepare('UPDATE developers SET stripe_account = ? WHERE player_id = ?').bind('acct_connect', devId).run();
  const config = { ...env, STRIPE_CONNECT_WEBHOOK_SECRET: 'whsec_connect' };
  const event = { id: 'evt_connect_status', type: 'account.updated', data: { object: { id: 'acct_connect', payouts_enabled: true, capabilities: { transfers: 'active' } } } };
  const signedRequest = async (ev, secret) => {
    const payload = JSON.stringify(ev), t = Math.floor(Date.now() / 1000);
    const sig = await hmacHex(secret, `${t}.${payload}`);
    return new Request('https://rg.test/stripe/connect-webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}` }, body: payload });
  };
  assert.equal((await stripeWebhook(await signedRequest(event, env.STRIPE_WEBHOOK_SECRET), config, DB, { connect: true })).status, 400);
  assert.equal((await stripeWebhook(await signedRequest(event, 'whsec_connect'), env, DB, { connect: true })).status, 400);
  const accepted = await stripeWebhook(await signedRequest(event, 'whsec_connect'), config, DB, { connect: true });
  assert.equal(accepted.status, 200);
  assert.equal((await DB.prepare('SELECT payouts_ready FROM developers WHERE player_id = ?').bind(devId).first()).payouts_ready, 1);
  assert.equal((await stripeWebhook(await signedRequest(event, 'whsec_connect'), config, DB)).status, 400);
  const purchase = { id: 'evt_connect_purchase', type: 'checkout.session.completed', data: { object: {} } };
  const ignored = await stripeWebhook(await signedRequest(purchase, 'whsec_connect'), config, DB, { connect: true });
  assert.deepEqual(await ignored.json(), { ok: true, ignored: purchase.type });
  assert.equal(await DB.prepare('SELECT id FROM stripe_events WHERE id = ?').bind(purchase.id).first(), null);
});

test('webhook signatures are checked', async () => {
  const body = JSON.stringify({ id: 'evt', type: 'ping' });
  const t = Math.floor(Date.now() / 1000);
  const good = `t=${t},v1=${await hmacHex(env.STRIPE_WEBHOOK_SECRET, `${t}.${body}`)}`;
  assert.equal((await verifyWebhook(env, body, good)).id, 'evt');
  assert.equal(await verifyWebhook(env, body, `t=${t},v1=${'0'.repeat(64)}`), null);
  assert.equal(await verifyWebhook(env, body + ' ', good), null);
  const old = t - 3600;
  assert.equal(await verifyWebhook(env, body, `t=${old},v1=${await hmacHex(env.STRIPE_WEBHOOK_SECRET, `${old}.${body}`)}`), null);
});

test('ad revenue: sponsors are priced from views, and the network report splits by views, 70% to developers', async () => {
  const { DB, game, devId } = await setup();
  for (const slug of ['dodge', 'other']) await approve(DB, slug);
  const lastMonth = new Date(Date.now() - 32 * DAY);
  const month = lastMonth.toISOString().slice(0, 7);
  const at = Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth(), 10);
  const cmp = await money.createCampaign(DB, { name: 'Acme', headline: 'Acme chairs', cpmCents: 800, budgetCents: 100 });
  const views = [['dodge', 'network'], ['dodge', 'network'], ['dodge', 'network'], ['other', 'network'], ['dodge', 'sponsor'], ['dodge', 'sponsor']];
  for (const [i, [g, source]] of views.entries()) {
    await DB.prepare(`INSERT INTO ad_views (id, secret, game, who, format, source, campaign, status, started_at) VALUES (?, 'x', ?, 'w', 'rewarded', ?, ?, 'done', ?)`)
      .bind('av' + String(i).padStart(20, '0'), g, source, source === 'sponsor' ? cmp.id : null, at).run();
  }
  const sp = await money.closeSponsorMonth(DB, month);
  assert.deepEqual(sp.games, [{ game: 'dodge', views: 2, grossCents: 1 }]);
  assert.equal((await money.closeSponsorMonth(DB, month)).games.length, 0, 'once');
  await assert.rejects(money.closeSponsorMonth(DB, new Date().toISOString().slice(0, 7)), /isn't over/);

  const net = await money.importNetworkReport(DB, { month, grossCents: 1001 });
  assert.deepEqual(net.games.map(g => [g.game, g.grossCents]).sort(), [['dodge', 751], ['other', 250]]);
  await assert.rejects(money.importNetworkReport(DB, { month, grossCents: 5 }), /already in/);
  const b = await money.balances(DB, devId);
  assert.equal(b.availableCents, Math.floor(751 * 0.7) + Math.floor(250 * 0.7) + Math.floor(1 * 0.7));
  const gm = await money.gameMoney(DB, (await game()).slug);
  assert.equal(gm.months[0].adsCents, 752);
});

test('payouts: monthly over $10 by Stripe transfer, once, and failures are retried', async () => {
  const { DB, devId } = await setup();
  await DB.prepare(`UPDATE developers SET stripe_account = 'acct_1', payouts_ready = 1 WHERE player_id = ?`).bind(devId).run();
  const add = (ref, dev, available = Date.now() - 1000) => DB.prepare(`INSERT INTO ledger (id, developer, game, kind, ref, gross_cents, dev_cents, month, available_at, created_at) VALUES (?, ?, 'dodge', 'store', ?, 0, ?, '2026-10', ?, 0)`).bind('lg' + ref, devId, ref, dev, available).run();
  await add('a', 600);
  await add('held', 5000, Date.now() + DAY);
  assert.equal((await money.runPayouts(DB, env)).payouts[0].reason, 'under-minimum');
  await add('b', 500);
  assert.equal((await money.runPayouts(DB, env, { dryRun: true })).payouts[0].amountCents, 1100);

  answers['POST /v1/transfers'] = new Error('Insufficient funds in the platform balance.');
  const failed = await money.runPayouts(DB, env);
  assert.equal(failed.payouts[0].reason, 'failed');
  assert.equal((await money.balances(DB, devId)).availableCents, 1100, 'given back');

  answers['POST /v1/transfers'] = { id: 'tr_1' };
  const paid = await money.runPayouts(DB, env);
  assert.deepEqual(paid.payouts[0], { developer: devId, amountCents: 1100, paid: true, payout: paid.payouts[0].payout, transfer: 'tr_1' });
  const tr = calls.filter(c => c.path === '/v1/transfers').pop();
  assert.equal(tr.body.get('amount'), '1100');
  assert.equal(tr.body.get('destination'), 'acct_1');
  const st = await money.payoutStatus(DB, devId);
  assert.equal(st.paidCents, 1100);
  assert.equal(st.availableCents, 0);
  assert.equal(st.pendingCents, 5000);
  assert.equal((await money.runPayouts(DB, env)).payouts[0].reason, 'under-minimum', 'nothing paid twice');
});

test('a Stripe account update turns payouts on', async () => {
  const { DB, devId } = await setup();
  answers['POST /v1/accounts'] = { id: 'acct_9' };
  answers['POST /v1/account_links'] = { url: 'https://connect.stripe.test/onboard' };
  assert.equal((await money.connectLink(DB, env, SITE, devId, { country: 'gb' })).url, 'https://connect.stripe.test/onboard');
  const acct = calls.find(c => c.path === '/v1/accounts').body;
  assert.equal(acct.get('type'), 'express');
  assert.equal(acct.get('country'), 'GB');
  assert.equal(acct.get('tos_acceptance[service_agreement]'), 'recipient');
  await money.handleStripeEvent(DB, env, { id: 'e', type: 'account.updated', data: { object: { id: 'acct_9', payouts_enabled: true, capabilities: { transfers: 'active' } } } });
  assert.equal((await money.payoutStatus(DB, devId)).ready, true);
});

test('a consumable can be bought again and again, is used up once, and shows its refund', async () => {
  const { DB, player, game } = await setup();
  await assert.rejects(money.putProduct(DB, await game(), 'cups', { title: 'Cups', kind: 'consumable', priceCents: 199, adUnlock: 3 }), /cash only/);
  assert.equal((await money.putProduct(DB, await game(), 'cups', { title: 'Cups', kind: 'consumable', priceCents: 199 })).kind, 'consumable');
  const buy = async n => {
    answers['POST /v1/checkout/sessions'] = { id: 'cs_' + n, url: 'https://checkout.stripe.com/' + n };
    const co = await money.createCheckout(DB, env, SITE, await game(), player, 'cups');
    assert.equal(calls.findLast(c => c.path === '/v1/checkout/sessions').body.get('mode'), 'payment');
    assert.deepEqual((await money.purchases(DB, player, 'dodge')).filter(p => p.id === co.order), [], 'unpaid orders never show');
    const ev = { id: 'evt_c' + n, type: 'checkout.session.completed', data: { object: { client_reference_id: co.order, payment_status: 'paid', payment_intent: 'pi_c' + n, amount_total: 199 } } };
    await money.handleStripeEvent(DB, env, ev);
    assert.equal((await money.handleStripeEvent(DB, env, ev)).duplicate, true);
    return co.order;
  };
  const a = await buy(1), b = await buy(2);
  assert.deepEqual(await money.owned(DB, player, 'dodge'), []);
  assert.deepEqual((await money.purchases(DB, player, 'dodge')).map(p => p.id).sort(), [a, b].sort());
  assert.equal((await money.consumePurchase(DB, 'dodge', a)).first, true);
  assert.equal((await money.consumePurchase(DB, 'dodge', a)).first, false);
  await assert.rejects(money.consumePurchase(DB, 'other', b), /No such purchase/);
  assert.deepEqual((await money.purchases(DB, player, 'dodge')).map(p => p.id), [b]);
  assert.equal((await money.purchases(DB, player, 'dodge', { all: true })).length, 2);
  await money.handleStripeEvent(DB, env, { id: 'evt_r', type: 'charge.refunded', data: { object: { id: 'ch_c', payment_intent: 'pi_c1', amount: 199, amount_refunded: 199, refunded: true } } });
  assert.deepEqual((await money.purchases(DB, player, 'dodge')).find(p => p.id === a), { id: a, sku: 'cups', paidAt: (await money.purchases(DB, player, 'dodge')).find(p => p.id === a).paidAt, consumed: true, refunded: true });
  await assert.rejects(money.consumePurchase(DB, 'dodge', a), /refunded/);
  assert.deepEqual(await money.deleteProduct(DB, await game(), 'cups'), { deleted: false, active: false });
});

test('only the game\'s own server key can read purchases or use them up', async () => {
  const { DB, player } = await setup();
  await DB.prepare('UPDATE games SET key_hash = ? WHERE slug = ?').bind(await sha256('rgs_dodge'), 'dodge').run();
  await DB.prepare('UPDATE games SET key_hash = ? WHERE slug = ?').bind(await sha256('rgs_other'), 'other').run();
  const id = 'or' + 'a'.repeat(20);
  await DB.prepare("INSERT INTO orders (id, game, sku, player_id, kind, amount_cents, status, created_at, paid_at) VALUES (?, 'dodge', 'cups', ?, 'consumable', 199, 'paid', 1, 1)").bind(id, player).run();
  const go = async (method, path, key) => {
    const url = new URL(SITE + '/api/v1' + path);
    const r = await moneyV1(new Request(url, { method, headers: key ? { authorization: 'Bearer ' + key } : {} }), env, DB, url, url.pathname.slice(7));
    return { status: r.status, ...(await r.json()) };
  };
  const list = `/store/dodge/purchases?player=${player}`, use = `/store/dodge/purchases/${id}/consume`;
  for (const key of [null, 'rgs_other', 'nope']) { assert.equal((await go('GET', list, key)).status, 401); assert.equal((await go('POST', use, key)).status, 401); }
  assert.deepEqual((await go('GET', list, 'rgs_dodge')).purchases.map(p => p.id), [id]);
  assert.equal((await go('GET', '/store/dodge/purchases?player=p_nobody', 'rgs_dodge')).status, 404);
  assert.equal((await go('POST', `/store/other/purchases/${id}/consume`, 'rgs_other')).status, 404);
  assert.equal((await go('POST', use, 'rgs_dodge')).first, true);
  assert.deepEqual((await go('GET', list, 'rgs_dodge')).purchases, []);
  assert.deepEqual((await go('GET', `/store/dodge/entitlements?player=${player}`, 'rgs_dodge')).owned, []);
});

test('a player can cancel a monthly pass, keep it to the end of the month, and undo the cancel', async () => {
  const { DB, game, player } = await setup();
  await money.putProduct(DB, await game(), 'vip', { title: 'VIP', kind: 'pass', priceCents: 499 });
  answers['POST /v1/checkout/sessions'] = { id: 'cs_3', url: 'https://checkout.stripe.test/cs_3' };
  const co = await money.createCheckout(DB, env, SITE, await game(), player, 'vip');
  await money.handleStripeEvent(DB, env, { id: 'c1', type: 'checkout.session.completed', data: { object: { client_reference_id: co.order, payment_status: 'paid', subscription: 'sub_9', amount_total: 499 } } });
  let mine = await money.myPasses(DB, player);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].renews, true);
  assert.equal((await money.storeFor(DB, await game(), player)).items[0].renews, true);

  // Someone else can't cancel it.
  const other = await createPlayer(DB, { name: 'eve', email: 'eve@example.com' });
  await assert.rejects(money.cancelPass(DB, env, other, { order: co.order }), e => e.status === 404);

  const periodEnd = Math.floor((Date.now() + 20 * DAY) / 1000);
  answers['POST /v1/subscriptions/sub_9'] = () => ({ id: 'sub_9', cancel_at_period_end: true, cancel_at: periodEnd });
  const r = await money.cancelPass(DB, env, player, { game: 'dodge', sku: 'vip' });
  assert.equal(calls.at(-1).body.get('cancel_at_period_end'), 'true');
  assert.equal(r.renews, false);
  assert.equal(r.endsAt, periodEnd * 1000);
  mine = await money.myPasses(DB, player);
  assert.equal(mine[0].renews, false);
  assert.equal((await money.owned(DB, player, 'dodge')).length, 1, 'still works until the month ends');

  answers['POST /v1/subscriptions/sub_9'] = () => ({ id: 'sub_9', cancel_at_period_end: false, cancel_at: null });
  const back = await money.cancelPass(DB, env, player, { order: co.order }, { resume: true });
  assert.equal(calls.at(-1).body.get('cancel_at_period_end'), 'false');
  assert.equal(back.renews, true);

  // Cancelled in Stripe's dashboard: the webhook keeps the portal in step.
  await money.handleStripeEvent(DB, env, { id: 'c2', type: 'customer.subscription.updated', data: { object: { id: 'sub_9', cancel_at_period_end: true, current_period_end: periodEnd } } });
  assert.equal((await money.myPasses(DB, player))[0].renews, false);
});

test('the site owner\'s own games: sales stay in the site\'s Stripe, nothing is owed or connected', async () => {
  const { DB, devId, player, game } = await setup();
  const own = { ...env, OWNER_PLAYERS: `pnotreal, ${devId}` };
  await money.putProduct(DB, await game(), 'cups', { title: 'Cups', kind: 'consumable', priceCents: 199 });
  answers['POST /v1/checkout/sessions'] = { id: 'cs_o', url: 'https://checkout.stripe.test/o' };
  const co = await money.createCheckout(DB, own, SITE, await game(), player, 'cups');
  assert.ok(!calls.some(c => c.headers['stripe-account'] || [...c.body.keys()].some(k => /transfer|destination|application_fee/.test(k))));
  await money.handleStripeEvent(DB, own, { id: 'o1', type: 'checkout.session.completed', data: { object: { client_reference_id: co.order, payment_status: 'paid', payment_intent: 'pi_o', amount_total: 199 } } });
  const rows = async () => (await DB.prepare('SELECT developer, kind, gross_cents, dev_cents FROM ledger ORDER BY created_at, kind DESC').all()).results.map(r => ({ ...r }));
  assert.deepEqual(await rows(), [{ developer: null, kind: 'store', gross_cents: 199, dev_cents: 0 }]);
  assert.equal((await money.purchases(DB, player, 'dodge')).length, 1);
  assert.equal((await money.portalMoney(DB)).owedToDevelopersCents, 0);
  const refund = n => ({ type: 'charge.refunded', id: 'r' + n, data: { object: { payment_intent: 'pi_o', amount: 199, amount_refunded: n, refunded: n === 199 } } });
  await money.handleStripeEvent(DB, own, refund(100)); await money.handleStripeEvent(DB, own, refund(199));
  const back = (await rows()).filter(r => r.kind === 'refund');
  assert.equal(back.reduce((a, r) => a + r.gross_cents, 0), -199);
  assert.ok(back.every(r => r.dev_cents === 0 && r.developer === null));
  assert.equal((await money.payoutStatus(DB, devId, own)).owner, true);
  await assert.rejects(money.connectLink(DB, own, SITE, devId, { country: 'US' }), /nothing to connect/);
  assert.equal((await money.payoutStatus(DB, player, own)).owner, false);
});
