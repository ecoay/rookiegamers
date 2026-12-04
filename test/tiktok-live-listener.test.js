import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { register } from 'node:module';
register('./md-loader.mjs', import.meta.url);
const { fakeD1 } = await import('./d1.js');
const { migrate, createPlayer } = await import('../src/db.js');
const { newSession } = await import('../src/auth.js');
const bots = await import('../src/stream-bots.js');
// The listener's own code (services/tiktok-live-listener), pure modules only so this runs without its dependencies.
const { signBody, SIGNATURE_HEADER } = await import('../services/tiktok-live-listener/src/sign.js');
const { chatEnvelope, giftEnvelope, liveEnvelope, readChat, readGift } = await import('../services/tiktok-live-listener/src/events.js');

const SITE = 'https://rookiegamers.com';
const env = { KICK_CLIENT_ID: 'k', KICK_CLIENT_SECRET: 's', TIKTOK_CLIENT_ID: 't', TIKTOK_CLIENT_SECRET: 'u', SITE_URL: SITE,
  STREAM_TOKEN_KEY: randomBytes(32).toString('base64'), TIKTOK_LIVE_SECRET: 'live-secret' };
const STREAMER_OPEN = 'open-streamer';
const VIEWER_OPEN = 'open-viewer';

// What the connector hands over (protobuf field names), without needing the library here.
const msg = (id, at = 1_700_000_000_000) => ({ common: { msgId: String(id), createTime: String(at) } });
const person = (id, handle, nickname = handle) => ({ id, displayId: handle, nickname });
const chatMsg = (id, who, text) => ({ ...msg(id), user: who, content: text });
const giftMsg = (id, who, o = {}) => ({ ...msg(id), user: who, giftId: '5655', groupId: '9001', repeatCount: 1, repeatEnd: 0, gift: { id: '5655', type: 1, name: 'Rose', diamondCount: 1 }, ...o });

const post = (DB, body, { secret = env.TIKTOK_LIVE_SECRET, header } = {}) => {
  const raw = JSON.stringify(body);
  const url = new URL(SITE + '/api/tiktok-bot/events');
  return bots.streamBotRoute(new Request(url, { method: 'POST', headers: { [SIGNATURE_HEADER]: header ?? signBody(secret, raw) }, body: raw }), env, DB, url);
};

async function world() {
  const DB = fakeD1();
  await migrate(DB);
  const relayed = [];
  let failRelay = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    if (String(target).startsWith('https://buyyourfriends.com/')) {
      if (failRelay) return new Response('boom', { status: 503 });
      relayed.push(JSON.parse(init.body));
      return Response.json({ handled: true, reply: 'welcome', replyTo: 'x' });
    }
    throw new Error('unexpected fetch ' + target);
  };
  await DB.prepare("INSERT INTO stream_bot_channels (platform, id) VALUES ('tiktok', ?)").bind(STREAMER_OPEN).run();
  const viewer = await createPlayer(DB, { name: 'viewer' });
  await DB.prepare("INSERT INTO identities (provider, subject, player_id, created_at) VALUES ('tiktok', ?, ?, 0)").bind(VIEWER_OPEN, viewer).run();
  const streamer = await createPlayer(DB, { name: 'streamer' });
  await DB.prepare("INSERT INTO identities (provider, subject, player_id, created_at) VALUES ('tiktok', ?, ?, 0)").bind(STREAMER_OPEN, streamer).run();
  const cookieFor = async pid => (await newSession(DB, new Request(SITE), pid)).split(';')[0];
  const linkCode = async (pid, init = {}) => {
    const url = new URL(SITE + '/api/tiktok-bot/link-code');
    const headers = { cookie: await cookieFor(pid), ...(init.headers || {}) };
    return bots.streamBotRoute(new Request(url, { method: init.method || 'POST', headers }), env, DB, url);
  };
  return { DB, relayed, viewer, streamer, linkCode, failRelay: v => { failRelay = v; }, restore: () => { globalThis.fetch = realFetch; } };
}

// --- the signature: the listener's output is exactly what the receiver verifies ---------------------------------

test('signature: what the listener signs, the receiver\'s verifyTikTok accepts', async () => {
  const raw = JSON.stringify(chatEnvelope('s', null, readChat(chatMsg(1, person('7001', 'a'), '!addme'))));
  const header = signBody(env.TIKTOK_LIVE_SECRET, raw);
  assert.equal(SIGNATURE_HEADER.toLowerCase(), 'tiktok-signature');
  assert.equal(await bots.verifyTikTok(header, raw, env.TIKTOK_LIVE_SECRET), true);
  assert.equal(await bots.verifyTikTok(header, raw + ' ', env.TIKTOK_LIVE_SECRET), false, 'tampered');
  assert.equal(await bots.verifyTikTok(header, raw, 'another-secret'), false, 'wrong secret');
  const old = signBody(env.TIKTOK_LIVE_SECRET, raw, Date.now() - 6 * 60000);
  assert.equal(await bots.verifyTikTok(old, raw, env.TIKTOK_LIVE_SECRET), false, 'older than the 5 minute window');
  assert.equal(await bots.verifyTikTok(signBody(env.TIKTOK_LIVE_SECRET, raw, Date.now() - 4 * 60000), raw, env.TIKTOK_LIVE_SECRET), true);
});

test('a bad signature is refused with 403 before anything else happens', async () => {
  const w = await world();
  try {
    const body = chatEnvelope('s', STREAMER_OPEN, readChat(chatMsg(1, person('7001', 'a'), '!addme')));
    assert.equal((await post(w.DB, body, { secret: 'wrong' })).status, 403);
    assert.equal((await post(w.DB, body, { header: 't=1,s=' + '0'.repeat(64) })).status, 403);
    assert.equal(w.relayed.length, 0);
  } finally { w.restore(); }
});

// --- the receiver understands what the listener sends ----------------------------------------------------------

test('uniqueId mapping end to end: !link, then commands and gifts reach Buy Your Friends under the Login Kit open_id', async () => {
  const w = await world();
  try {
    const streamerHandle = 'streamer_x';
    const v = person('7001', 'Viewer_A', 'Viewer A');
    const room = (build) => build(streamerHandle, null);

    // 1. The streamer links their handle (their own chat), so the room resolves to their connected channel.
    const sCode = (await (await w.linkCode(w.streamer)).json()).code;
    let res = await post(w.DB, room((s, o) => chatEnvelope(s, o, readChat(chatMsg(1, person('9001', streamerHandle), '!link ' + sCode)))));
    assert.match((await res.json()).reply, /Linked @streamer_x/);

    // 2. A viewer who has not linked yet is told how, and nothing is relayed.
    res = await post(w.DB, room((s, o) => chatEnvelope(s, o, readChat(chatMsg(2, v, '!addme')))));
    let json = await res.json();
    assert.equal(json.unlinked, true);
    assert.match(json.reply, /Link your TikTok/);
    res = await post(w.DB, room((s, o) => giftEnvelope(s, o, { ...readGift(giftMsg(3, v)), repeatCount: 2, startedAt: 1 })));
    assert.equal((await res.json()).unlinked, true);
    assert.equal(w.relayed.length, 0);

    // 3. The viewer gets a code from their signed-in profile and types it in LIVE chat.
    const vCode = (await (await w.linkCode(w.viewer)).json()).code;
    assert.match(vCode, /^[A-HJ-NP-Z2-9]{8}$/);
    res = await post(w.DB, room((s, o) => chatEnvelope(s, o, readChat(chatMsg(4, v, '!link ' + vCode.toLowerCase())))));
    assert.match((await res.json()).reply, /Linked @viewer_a/);

    // 4. The code is single use.
    res = await post(w.DB, room((s, o) => chatEnvelope(s, o, readChat(chatMsg(5, person('7777', 'thief'), '!link ' + vCode)))));
    assert.match((await res.json()).reply, /invalid or expired/);

    // 5. Now the viewer's command and gift go to Buy Your Friends keyed by their open_id and the streamer's open_id.
    res = await post(w.DB, room((s, o) => chatEnvelope(s, o, readChat(chatMsg(6, v, '!addme')))));
    assert.equal((await res.json()).reply, 'welcome');
    res = await post(w.DB, room((s, o) => giftEnvelope(s, o, { ...readGift(giftMsg(7, v)), repeatCount: 5, startedAt: 1 })));
    assert.equal(res.status, 200);
    assert.equal(w.relayed.length, 2);
    for (const r of w.relayed) {
      assert.equal(r.type, 'event');
      assert.equal(r.platform, 'tiktok');
      assert.equal(r.body.user_openid, STREAMER_OPEN, 'broadcaster resolved from the room handle');
      const content = typeof r.body.content === 'string' ? JSON.parse(r.body.content) : r.body.content;
      assert.equal(content.user.open_id, VIEWER_OPEN, 'viewer resolved from the linked TikTok id');
    }
    const gift = w.relayed[1].body.content.gift;
    assert.equal(gift.repeat_count, 5);
    assert.equal(gift.repeat_end, true);
  } finally { w.restore(); }
});

test('a handle alone is never an identity: the link follows the numeric TikTok id', async () => {
  const w = await world();
  try {
    await w.DB.prepare("INSERT INTO stream_bot_tiktok_links (tiktok_user_id, unique_id, open_id, created_at) VALUES ('9001', 'streamer_x', ?, 0)").bind(STREAMER_OPEN).run();
    const code = (await (await w.linkCode(w.viewer)).json()).code;
    const post1 = chatMsg(1, person('7001', 'old_name'), '!link ' + code);
    await post(w.DB, chatEnvelope('streamer_x', null, readChat(post1)));
    // They rename: same TikTok id, new handle: still them.
    let res = await post(w.DB, chatEnvelope('streamer_x', null, readChat(chatMsg(2, person('7001', 'new_name'), '!addme'))));
    assert.equal((await res.json()).reply, 'welcome');
    // Someone else takes over the old handle: a different TikTok id, so not linked.
    res = await post(w.DB, chatEnvelope('streamer_x', null, readChat(chatMsg(3, person('8002', 'old_name'), '!addme'))));
    assert.equal((await res.json()).unlinked, true);
    assert.equal(w.relayed.length, 1);
  } finally { w.restore(); }
});

test('relinking replaces the old row: one handle per player, one player per handle', async () => {
  const w = await world();
  try {
    const link = async (id, handle, msgId) => {
      const code = (await (await w.linkCode(w.viewer)).json()).code;
      await post(w.DB, chatEnvelope('someroom', null, readChat(chatMsg(msgId, person(id, handle), '!link ' + code))));
    };
    await link('7001', 'first_handle', 1);
    await link('7002', 'second_handle', 2);
    const rows = (await w.DB.prepare('SELECT unique_id FROM stream_bot_tiktok_links WHERE open_id = ?').bind(VIEWER_OPEN).all()).results;
    assert.deepEqual(rows.map(r => r.unique_id), ['second_handle']);
  } finally { w.restore(); }
});

test('an explicit streamer open_id (listener started with openId) needs no room link', async () => {
  const w = await world();
  try {
    await w.DB.prepare("INSERT INTO stream_bot_tiktok_links (tiktok_user_id, unique_id, open_id, created_at) VALUES ('7001', 'viewer_a', ?, 0)").bind(VIEWER_OPEN).run();
    const res = await post(w.DB, chatEnvelope('unlinked_room', STREAMER_OPEN, readChat(chatMsg(1, person('7001', 'viewer_a'), '!snipeme'))));
    assert.equal(res.status, 200);
    assert.equal(w.relayed.length, 1);
  } finally { w.restore(); }
});

test('a room whose streamer is not linked or not connected answers 404 (the listener drops it, no retry)', async () => {
  const w = await world();
  try {
    const body = chatEnvelope('nobody', null, readChat(chatMsg(1, person('7001', 'viewer_a'), '!addme')));
    assert.equal((await post(w.DB, body)).status, 404);
    const body2 = chatEnvelope('nobody', 'open-not-connected', readChat(chatMsg(2, person('7001', 'viewer_a'), '!addme')));
    assert.equal((await post(w.DB, body2)).status, 404);
  } finally { w.restore(); }
});

test('other chat is dropped by the receiver, and a receiver that sends open_id itself is taken as is', async () => {
  const w = await world();
  try {
    let res = await post(w.DB, chatEnvelope('x', STREAMER_OPEN, readChat(chatMsg(1, person('7001', 'a'), 'just chatting'))));
    assert.deepEqual(await res.json(), { ok: true, reply: null });
    const body = chatEnvelope('x', STREAMER_OPEN, readChat(chatMsg(2, person('7001', 'a'), '!addme')));
    body.content.user.open_id = 'open-from-receiver';
    res = await post(w.DB, body);
    assert.equal(res.status, 200);
    assert.equal(w.relayed[0].body.content.user.open_id, 'open-from-receiver');
  } finally { w.restore(); }
});

test('live status: sets the channel live flag and relays', async () => {
  const w = await world();
  try {
    const res = await post(w.DB, liveEnvelope('x', STREAMER_OPEN, { isLive: true, roomId: '55', at: Date.now() }));
    assert.equal(res.status, 200);
    assert.equal((await w.DB.prepare("SELECT live FROM stream_bot_channels WHERE id = ?").bind(STREAMER_OPEN).first()).live, 1);
    assert.equal(w.relayed[0].body.user_openid, STREAMER_OPEN);
    await post(w.DB, liveEnvelope('x', STREAMER_OPEN, { isLive: false, roomId: '55', at: Date.now() }));
    assert.equal((await w.DB.prepare("SELECT live FROM stream_bot_channels WHERE id = ?").bind(STREAMER_OPEN).first()).live, 0);
  } finally { w.restore(); }
});

// --- the lost-event bug on the TikTok path (SETUP.md M3): a failed relay must not eat the retry ---------------------

test('a failed relay returns 502 and forgets the receipt, so the listener\'s retry (same event_id) goes through once', async () => {
  const w = await world();
  try {
    await w.DB.prepare("INSERT INTO stream_bot_tiktok_links (tiktok_user_id, unique_id, open_id, created_at) VALUES ('7001', 'viewer_a', ?, 0)").bind(VIEWER_OPEN).run();
    const body = chatEnvelope('x', STREAMER_OPEN, readChat(chatMsg(1, person('7001', 'viewer_a'), '!addme')));
    w.failRelay(true);
    assert.equal((await post(w.DB, body)).status, 502);
    w.failRelay(false);
    const retry = await post(w.DB, body);
    assert.equal(retry.status, 200);
    assert.equal(w.relayed.length, 1, 'relayed on the retry');
    const again = await (await post(w.DB, body)).json();
    assert.equal(again.duplicate, true, 'and a redelivery after success is still dropped');
    assert.equal(w.relayed.length, 1);
  } finally { w.restore(); }
});

// --- the link-code endpoint ----------------------------------------------------------------------------------

test('link-code: needs a session and a linked TikTok, same-origin only, one live code per player', async () => {
  const w = await world();
  try {
    const url = new URL(SITE + '/api/tiktok-bot/link-code');
    assert.equal((await bots.streamBotRoute(new Request(url, { method: 'POST' }), env, w.DB, url)).status, 401, 'no session');
    const nobody = await createPlayer(w.DB, { name: 'no tiktok' });
    assert.equal((await w.linkCode(nobody)).status, 409, 'TikTok not linked');
    assert.equal((await w.linkCode(w.viewer, { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await w.linkCode(w.viewer, { method: 'GET' })).status, 404);
    const first = (await (await w.linkCode(w.viewer)).json()).code;
    const second = (await (await w.linkCode(w.viewer)).json()).code;
    assert.notEqual(first, second);
    assert.equal((await w.DB.prepare('SELECT COUNT(*) AS n FROM stream_bot_link_codes WHERE player_id = ?').bind(w.viewer).first()).n, 1);
    // The code is stored hashed.
    assert.equal((await w.DB.prepare('SELECT COUNT(*) AS n FROM stream_bot_link_codes WHERE hash = ?').bind(second).first()).n, 0);
    // An expired code does not link.
    await w.DB.prepare('UPDATE stream_bot_link_codes SET expires_at = 1').run();
    const res = await post(w.DB, chatEnvelope('x', null, readChat(chatMsg(1, person('7001', 'a'), '!link ' + second))));
    assert.match((await res.json()).reply, /invalid or expired/);
  } finally { w.restore(); }
});
