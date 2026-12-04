import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { test } from 'node:test';
import { register } from 'node:module';
register('./md-loader.mjs', import.meta.url);
const { fakeD1 } = await import('./d1.js');
const { migrate } = await import('../src/db.js');
const bots = await import('../src/stream-bots.js');

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const kickSign = (id, at, body) => sign('sha256', Buffer.from(`${id}.${at}.${body}`), privateKey).toString('base64');
const kickRequest = (body, { id = '01JTEST' + randomBytes(4).toString('hex'), at = new Date().toISOString(), type = 'chat.message.sent', signature } = {}) =>
  new Request('https://rookiegamers.com/api/kick-bot/events', {
    method: 'POST',
    headers: { 'kick-event-message-id': id, 'kick-event-message-timestamp': at, 'kick-event-type': type, 'kick-event-version': '1',
      'kick-event-signature': signature ?? kickSign(id, at, body), 'content-type': 'application/json' },
    body,
  });
const env = { KICK_PUBLIC_KEY: pem, KICK_CLIENT_ID: 'k', KICK_CLIENT_SECRET: 's', TIKTOK_CLIENT_ID: 't', TIKTOK_CLIENT_SECRET: 'u',
  STREAM_TOKEN_KEY: randomBytes(32).toString('base64'), TIKTOK_LIVE_SECRET: 'live-secret', SITE_URL: 'https://rookiegamers.com' };

test('Kick webhooks: RSA signature over id.timestamp.body, fresh only', async () => {
  const body = JSON.stringify({ hello: 1 });
  const req = kickRequest(body);
  assert.equal(await bots.verifyKick(req, body, env), true);
  assert.equal(await bots.verifyKick(kickRequest(body), body.replace('1', '2'), env), false, 'tampered body');
  const old = new Date(Date.now() - 3600000).toISOString();
  assert.equal(await bots.verifyKick(kickRequest(body, { at: old }), body, env), false, 'stale');
  assert.equal(await bots.verifyKick(kickRequest(body, { signature: 'bm9wZQ==' }), body, env), false, 'wrong signature');
});

test('Kick public key: the documented { data: { public_key } } envelope or plain PEM', async () => {
  for (const reply of [JSON.stringify({ data: { public_key: pem }, message: 'OK' }), pem]) {
    const key = await bots.kickPublicKey({}, true, async () => new Response(reply));
    assert.equal(key.type, 'public');
  }
});

test('TikTok LIVE receiver signature: TikTok-Signature t=,s= HMAC of "t.body"', async () => {
  const body = '{"event":"live.comment"}';
  const t = Math.floor(Date.now() / 1000);
  const s = createHmac('sha256', env.TIKTOK_LIVE_SECRET).update(`${t}.${body}`).digest('hex');
  assert.equal(await bots.verifyTikTok(`t=${t},s=${s}`, body, env.TIKTOK_LIVE_SECRET), true);
  assert.equal(await bots.verifyTikTok(`t=${t},s=${s}`, body + ' ', env.TIKTOK_LIVE_SECRET), false);
  assert.equal(await bots.verifyTikTok(`t=${t - 900},s=${s}`, body, env.TIKTOK_LIVE_SECRET), false, 'stale');
  assert.equal(await bots.verifyTikTok(`t=${t},s=${s}`, body, ''), false, 'no secret, no events');
});

test('tokens are sealed at rest and only open with the same key', async () => {
  const sealed = await bots.seal(env, 'access-token-value');
  assert.doesNotMatch(sealed, /access-token-value/);
  assert.equal(await bots.unseal(env, sealed), 'access-token-value');
  await assert.rejects(bots.unseal({ STREAM_TOKEN_KEY: randomBytes(32).toString('base64') }, sealed));
});

test('only commands, gifts and live status are relayed; never the bot itself', () => {
  assert.equal(bots.kickRelayable('chat.message.sent', { content: ' !AddMe ', sender: { user_id: 5 } }, '9'), true);
  assert.equal(bots.kickRelayable('chat.message.sent', { content: 'hello', sender: { user_id: 5 } }, '9'), false);
  assert.equal(bots.kickRelayable('chat.message.sent', { content: '!addme', sender: { user_id: 9 } }, '9'), false);
  assert.equal(bots.kickRelayable('kicks.gifted', {}, '9'), true);
  assert.equal(bots.kickRelayable('channel.followed', {}, '9'), false);
});

test('Kick events: unconnected channels are ignored, connected ones relay once', async () => {
  const DB = fakeD1();
  await migrate(DB);
  const url = new URL('https://rookiegamers.com/api/kick-bot/events');
  const relayed = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    if (String(target).startsWith('https://buyyourfriends.com/')) {
      relayed.push(JSON.parse(init.body));
      assert.match(init.headers.authorization, /^RG-Stream /);
      return Response.json({ handled: true, reply: null });
    }
    throw new Error('unexpected fetch ' + target);
  };
  try {
    const body = JSON.stringify({ message_id: 'm1', broadcaster: { user_id: 100 }, sender: { user_id: 200, username: 'v' }, content: '!addme', created_at: new Date().toISOString() });
    assert.equal((await bots.streamBotRoute(kickRequest(body, { id: 'A1' }), env, DB, url)).status, 204);
    assert.equal(relayed.length, 0, 'channel not connected');
    await DB.prepare("INSERT INTO stream_bot_channels (platform, id) VALUES ('kick', '100')").run();
    await bots.streamBotRoute(kickRequest(body, { id: 'A2' }), env, DB, url);
    await bots.streamBotRoute(kickRequest(body, { id: 'A2' }), env, DB, url);
    assert.equal(relayed.length, 1, 'a redelivered message id is relayed once');
    assert.deepEqual(relayed[0].meta, { type: 'chat.message.sent', version: '1', messageId: 'A2', timestamp: relayed[0].meta.timestamp });
    assert.equal((await bots.streamBotRoute(kickRequest(body, { id: 'A3', signature: 'eA==' }), env, DB, url)).status, 403);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the bots stay off until configured', async () => {
  const url = new URL('https://rookiegamers.com/api/tiktok-bot/status');
  assert.equal((await bots.streamBotRoute(new Request(url), {}, {}, url)).status, 503);
});
