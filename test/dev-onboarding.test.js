import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, createPlayer, sha256, getGame } from '../src/db.js';
import * as dev from '../src/dev.js';

register('./md-loader.mjs', import.meta.url);
const { default: worker } = await import('../src/worker.js');

// Resend stand-in: records every email the worker sends.
function mockResend() {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.resend.com/')) { sent.push(JSON.parse(init.body)); return new Response('{"id":"e1"}', { status: 200 }); }
    return real(url, init);
  };
  return { sent, restore: () => { globalThis.fetch = real; } };
}

async function setup(extra = {}) {
  const DB = fakeD1();
  await migrate(DB);
  const env = { DB, SITE_URL: 'https://rg.test', ...extra };
  const signIn = async (name, email) => {
    const id = await createPlayer(DB, { name, email });
    const tok = 'tok' + 'x'.repeat(30) + name;
    await DB.prepare('INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, 0)').bind(await sha256(tok), id).run();
    return { id, cookie: `rg_sid=${tok}` };
  };
  const get = (path, cookie, init = {}) => worker.fetch(new Request('https://rg.test' + path, { ...init, headers: { cookie, ...(init.headers || {}) } }), env, { waitUntil() {} });
  return { DB, env, signIn, get };
}

test('a new developer gets one welcome email about Stripe payouts, cross-promo ads and tags', async () => {
  const mail = mockResend();
  try {
    const { DB, env } = await setup({ RESEND_API_KEY: 're_test' });
    const id = await createPlayer(DB, { name: 'ana', email: 'ana@example.com' });
    await dev.becomeDeveloper(DB, env, id);
    await dev.becomeDeveloper(DB, env, id);
    assert.equal(mail.sent.length, 1);
    const m = mail.sent[0];
    assert.deepEqual(m.to, ['ana@example.com']);
    assert.match(m.subject, /Welcome/);
    assert.match(m.text, /Stripe/);
    assert.match(m.text, /https:\/\/rg\.test\/dev\/welcome#payouts/);
    assert.match(m.text, /pair your game with the right advertisers/);
    assert.match(m.text, /clips of other games on RookieGamers/);
    assert.match(m.text, /at least one tag/);
    assert.match(m.html, /#c8f53a/);
    assert.ok((await DB.prepare('SELECT welcomed_at FROM developers WHERE player_id = ?').bind(id).first()).welcomed_at);
  } finally { mail.restore(); }
});

test('no mail key: joining still works, and the email goes out once a key is set', async () => {
  const mail = mockResend();
  try {
    const { DB, env } = await setup();
    const id = await createPlayer(DB, { name: 'bo', email: 'bo@example.com' });
    await dev.becomeDeveloper(DB, env, id);
    assert.equal(mail.sent.length, 0);
    assert.equal(await dev.isDeveloper(DB, id), true);
    const r = await dev.welcomeDeveloper(DB, { ...env, RESEND_API_KEY: 're_test' }, id);
    assert.equal(r.sent, true);
    assert.equal(mail.sent.length, 1);
  } finally { mail.restore(); }
});

test('joining without a sign-in email asks for one, and the welcome page offers Stripe setup', async () => {
  const mail = mockResend();
  try {
    const { DB, get, signIn } = await setup({ RESEND_API_KEY: 're_test', STRIPE_SECRET_KEY: 'sk_test' });
    const u = await signIn('cy', null);
    const join = await (await get('/dev', u.cookie)).text();
    assert.match(join, /name="email"/);
    const bad = await get('/api/dev/join', u.cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'nope' }) });
    assert.equal(bad.status, 400);
    const r = await get('/api/dev/join', u.cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'Cy@Example.com' }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).next, '/dev/welcome');
    assert.deepEqual(mail.sent.map(m => m.to[0]), ['cy@example.com']);
    assert.deepEqual(await dev.developerEmail(DB, u.id), { to: 'cy@example.com', welcomed: true });

    const page = await (await get('/dev/welcome', u.cookie)).text();
    assert.match(page, /Set up payouts with Stripe/);
    assert.match(page, /action="\/dev\/payouts\/connect"/);
    assert.match(page, /<select name="country">/);
    assert.match(page, /pair your game with the right advertisers/);
    assert.match(page, /cy@example\.com/);
    // No country yet: the Stripe link sends them to pick one first.
    const c = await get('/dev/payouts/connect', u.cookie, { redirect: 'manual' });
    assert.equal(c.status, 302);
    assert.match(c.headers.get('location'), /\/dev\/welcome#payouts$/);
  } finally { mail.restore(); }
});

test('games need at least one tag to be added, kept or published', async () => {
  const { DB, env } = await setup();
  const id = await createPlayer(DB, { name: 'dee', email: 'dee@example.com' });
  await dev.becomeDeveloper(DB, env, id);
  await assert.rejects(dev.createGame(DB, id, { slug: 'no-tags', title: 'No Tags', kind: 'linked', url: 'https://x.example/' }), /at least one tag.*ad revenue/);
  await assert.rejects(dev.createGame(DB, id, { slug: 'no-tags', title: 'No Tags', kind: 'linked', url: 'https://x.example/', tags: [' '] }), /at least one tag/);
  await dev.createGame(DB, id, { slug: 'tagged', title: 'Tagged', kind: 'linked', url: 'https://x.example/', tags: ['Puzzle'] });
  assert.equal((await getGame(DB, 'tagged')).tags, '["puzzle"]');
  await assert.rejects(dev.updateGame(DB, id, 'tagged', { tags: [] }), /at least one tag/);
  // An older untagged game can't be published until it gets a tag.
  await DB.prepare("UPDATE games SET tags = '[]' WHERE slug = 'tagged'").run();
  await assert.rejects(dev.publish(DB, env, id, 'tagged'), /at least one tag/);
  // Admins can still leave seeded games untagged.
  await dev.updateGame(DB, null, 'tagged', { tags: [] }, true);
});

test('existing developers get the payouts email only when the admin sends it, once each', async () => {
  const mail = mockResend();
  try {
    const { DB, env } = await setup();
    const a = await createPlayer(DB, { name: 'old1', email: 'old1@example.com' });
    const b = await createPlayer(DB, { name: 'old2' });
    await dev.becomeDeveloper(DB, env, a); // no key yet: nothing sent, welcomed_at stays null
    await dev.becomeDeveloper(DB, env, b);
    const on = { ...env, RESEND_API_KEY: 're_test' };
    const pv = await dev.welcomeExisting(DB, on);
    assert.equal(mail.sent.length, 0);
    assert.deepEqual(pv.recipients.map(r => r.to), ['old1@example.com']);
    assert.deepEqual(pv.noEmail.map(r => r.name), ['old2']);
    assert.match(pv.preview.subject, /payouts with Stripe/);
    assert.doesNotMatch(pv.preview.text, /You're a developer now/);
    assert.match(pv.preview.text, /https:\/\/rg\.test\/dev\/welcome#payouts/);
    const r = await dev.welcomeExisting(DB, on, { send: true });
    assert.equal(r.sent.length, 1);
    assert.equal(mail.sent.length, 1);
    assert.match(mail.sent[0].text, /Hi old1/);
    await dev.welcomeExisting(DB, on, { send: true });
    assert.equal(mail.sent.length, 1);
  } finally { mail.restore(); }
});
