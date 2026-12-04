import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { Manager } from '../src/manager.js';
import { createControlServer, tokenMatches } from '../src/server.js';
import { FakeConnection } from './fixtures.js';

const ADMIN = 'a-long-admin-token-for-tests';
const baseEnv = { TIKTOK_LIVE_SECRET: 'live-secret', LISTENER_ADMIN_TOKEN: ADMIN };

async function boot(env = {}) {
  const connections = [];
  const config = loadConfig({ ...baseEnv, ...env });
  const manager = new Manager({
    config, sleep: async () => { await new Promise(r => setImmediate(r)); },
    createConnection: async () => { const c = new FakeConnection({ connect: () => new Promise(() => {}) }); connections.push(c); return c; },
    fetchImpl: async () => new Response('{}'),
  });
  const server = createControlServer({ manager, adminToken: ADMIN });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', token = ADMIN, body } = {}) => fetch(base + path, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return { call, manager, connections, close: async () => { await manager.stopAll(); await new Promise(r => server.close(r)); } };
}

test('/healthz is open; everything else needs the bearer token', async () => {
  const s = await boot();
  try {
    assert.equal((await s.call('/healthz', { token: null })).status, 200);
    for (const [path, method] of [['/status', 'GET'], ['/streamers', 'GET'], ['/streamers/a/start', 'POST'], ['/streamers/a/stop', 'POST']]) {
      assert.equal((await s.call(path, { method, token: null })).status, 401, path);
      assert.equal((await s.call(path, { method, token: 'wrong-token-wrong-token' })).status, 401, path);
    }
    assert.equal(s.manager.list().length, 0, 'nothing started without auth');
  } finally { await s.close(); }
});

test('start, status and stop a streamer; start twice is idempotent', async () => {
  const s = await boot();
  try {
    const started = await s.call('/streamers/@Some_Streamer/start', { method: 'POST' });
    assert.equal(started.status, 202);
    assert.equal((await started.json()).uniqueId, 'some_streamer');
    assert.equal((await s.call('/streamers/some_streamer/start', { method: 'POST' })).status, 200);
    assert.equal(s.manager.list().length, 1);
    const status = await (await s.call('/status')).json();
    assert.equal(status.streamers[0].uniqueId, 'some_streamer');
    assert.equal(status.portal, 'https://rookiegamers.com');
    assert.ok('sender' in status && 'dedup' in status);
    assert.equal(JSON.stringify(status).includes('live-secret'), false);
    assert.equal(JSON.stringify(status).includes(ADMIN), false);
    const stopped = await s.call('/streamers/some_streamer/stop', { method: 'POST' });
    assert.equal(stopped.status, 200);
    assert.equal((await stopped.json()).state, 'stopped');
    assert.equal((await s.call('/streamers/some_streamer/stop', { method: 'POST' })).status, 404);
    assert.equal(s.manager.list().length, 0);
  } finally { await s.close(); }
});

test('bad ids and bodies are refused', async () => {
  const s = await boot({ MAX_STREAMERS: '1' });
  try {
    assert.equal((await s.call('/streamers/bad%20id/start', { method: 'POST' })).status, 400);
    assert.equal((await s.call('/streamers/ok_one/start', { method: 'POST' })).status, 202);
    assert.equal((await s.call('/streamers/ok_two/start', { method: 'POST' })).status, 429, 'capped');
    assert.equal((await s.call('/nope')).status, 404);
  } finally { await s.close(); }
});

test('an openId in the start body is kept for that streamer', async () => {
  const s = await boot();
  try {
    const r = await s.call('/streamers/ok_one/start', { method: 'POST', body: { openId: 'OPEN-9' } });
    assert.equal((await r.json()).hasOpenId, true);
  } finally { await s.close(); }
});

test('tokenMatches is exact', () => {
  assert.equal(tokenMatches('abc', 'abc'), true);
  assert.equal(tokenMatches('abc', 'abd'), false);
  assert.equal(tokenMatches('', 'abc'), false);
});

test('config: required secrets, https portal, bounds; errors never include the values', () => {
  assert.throws(() => loadConfig({}), /TIKTOK_LIVE_SECRET/);
  assert.throws(() => loadConfig({ TIKTOK_LIVE_SECRET: 'x' }), /LISTENER_ADMIN_TOKEN/);
  assert.throws(() => loadConfig({ ...baseEnv, LISTENER_ADMIN_TOKEN: 'short' }), /at least 16/);
  assert.throws(() => loadConfig({ ...baseEnv, RG_PORTAL: 'http://rookiegamers.com' }), /https/);
  assert.equal(loadConfig({ ...baseEnv, RG_PORTAL: 'http://localhost:8787/' }).portal, 'http://localhost:8787');
  assert.throws(() => loadConfig({ ...baseEnv, OFFLINE_POLL_MS: '5' }), /OFFLINE_POLL_MS/);
  assert.throws(() => loadConfig({ ...baseEnv, FORWARD_CHAT: 'some' }), /FORWARD_CHAT/);
  const c = loadConfig({ ...baseEnv, STREAMERS: 'a, b ,,c' });
  assert.deepEqual(c.streamers, ['a', 'b', 'c']);
  assert.equal(c.portal, 'https://rookiegamers.com');
  assert.equal(c.forwardChat, 'commands');
  try { loadConfig({ TIKTOK_LIVE_SECRET: 'super-secret-value-123', LISTENER_ADMIN_TOKEN: 'short' }); } catch (e) { assert.equal(e.message.includes('super-secret-value-123'), false); }
});
