import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SeenCache } from '../src/dedup.js';
import { Streamer } from '../src/streamer.js';
import { FakeConnection, InvalidUniqueIdError, SignatureRateLimitError, UserOfflineError, chat, gift } from './fixtures.js';

const until = async (check, what = 'condition') => {
  for (let i = 0; i < 2000; i++) { if (check()) return; await new Promise(r => setImmediate(r)); }
  assert.fail('timed out waiting for ' + what);
};

/** A streamer wired to scripted connections, a recording sender and a sleep that never waits. */
function rig({ connections, ...options } = {}) {
  const sent = [];
  const sleeps = [];
  const queue = [...connections];
  const made = [];
  const streamer = new Streamer({
    uniqueId: 'streamer_x', seen: new SeenCache(), random: () => 0.5, giftIdleMs: 5000,
    sender: { enqueue: body => { sent.push(body); return true; } },
    sleep: async ms => { sleeps.push(ms); await new Promise(r => setImmediate(r)); },
    createConnection: async () => { const c = queue.shift() ?? new FakeConnection({ connect: () => new Promise(() => {}) }); made.push(c); return c; },
    ...options,
  });
  return { streamer, sent, sleeps, made, kinds: () => sent.map(b => b.event) };
}
const ok = (roomId = '555') => new FakeConnection({ connect: async () => ({ roomId }) });
const failing = err => new FakeConnection({ connect: async () => { throw err; } });

test('live start, command chat and a finished gift streak are forwarded; ordinary chat is not', async () => {
  const c = ok();
  const r = rig({ connections: [c] });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  c.emit('chat', chat({ msgId: 1, text: 'hello everyone' }));
  c.emit('chat', chat({ msgId: 2, text: '!addme' }));
  c.emit('gift', gift({ msgId: 10, repeatCount: 1 }));
  c.emit('gift', gift({ msgId: 11, repeatCount: 2 }));
  c.emit('gift', gift({ msgId: 12, repeatCount: 2, repeatEnd: 1 }));
  await r.streamer.stop();
  assert.deepEqual(r.kinds(), ['live.status', 'live.comment', 'live.gift']);
  assert.equal(r.sent[0].content.live.is_live, true);
  assert.equal(r.sent[1].content.comment.text, '!addme');
  assert.equal(r.sent[2].content.gift.repeat_count, 2);
  assert.equal(r.streamer.state, 'stopped');
  assert.equal(c.disconnects >= 1, true);
});

test('dedup: a message delivered twice (same msgId) is sent once', async () => {
  const c = ok();
  const r = rig({ connections: [c] });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  const m = chat({ msgId: 5, text: '!addme' });
  c.emit('chat', m);
  c.emit('chat', m);
  c.emit('chat', chat({ msgId: 6, text: '!addme' }));
  await r.streamer.stop();
  assert.equal(r.kinds().filter(k => k === 'live.comment').length, 2);
  assert.equal(r.streamer.counts.duplicates, 1);
});

test('the same message replayed after a reconnect is not sent again', async () => {
  const a = ok();
  const b = ok();
  const r = rig({ connections: [a, b], stableMs: 0 });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  a.emit('chat', chat({ msgId: 5, text: '!addme' }));
  await a.disconnect(); // an unexpected drop
  await until(() => r.made.length === 2 && r.streamer.state === 'live');
  b.emit('chat', chat({ msgId: 5, text: '!addme' }));
  await r.streamer.stop();
  assert.equal(r.kinds().filter(k => k === 'live.comment').length, 1);
});

test('an unexpected drop reconnects with exponential backoff and jitter, and sends no stream-end', async () => {
  const conns = [ok(), failing(new Error('boom')), failing(new Error('boom')), ok()];
  const r = rig({ connections: conns, random: () => 0.999999, backoff: { baseMs: 1000, capMs: 60000 } });
  r.streamer.start();
  await until(() => r.streamer.state === 'live' && r.made.length === 1);
  await conns[0].disconnect();
  await until(() => r.made.length === 4 && r.streamer.state === 'live');
  assert.deepEqual(r.sleeps.map(ms => Math.ceil(ms / 1000)), [1, 2, 4], 'backoff keeps growing (the first drop was not stable)');
  await r.streamer.stop();
  assert.equal(r.kinds().includes('live.status') && r.sent.filter(b => b.content.live.is_live === false).length, 0);
});

test('a stable connection resets the backoff', async () => {
  let t = 0;
  const conns = [failing(new Error('x')), ok(), failing(new Error('x')), ok()];
  const r = rig({ connections: conns, random: () => 0.999999, now: () => t, stableMs: 1000, backoff: { baseMs: 1000, capMs: 60000 } });
  r.streamer.start();
  await until(() => r.made.length === 2 && r.streamer.state === 'live');
  t += 5000; // up for 5 s
  await conns[1].disconnect();
  await until(() => r.made.length === 4 && r.streamer.state === 'live');
  // fail (1 s), then the stable run is dropped: back to the base (1 s, not 2 s), and the next failure doubles (2 s).
  assert.deepEqual(r.sleeps.map(ms => Math.ceil(ms / 1000)), [1, 1, 2]);
  await r.streamer.stop();
});

test('offline streamer: poll at a steady rate (not backoff) and connect when they go live', async () => {
  const conns = [failing(new UserOfflineError('offline')), failing(new UserOfflineError('offline')), ok()];
  const r = rig({ connections: conns, offlinePollMs: 60000, random: () => 0.5 });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  assert.deepEqual(r.sleeps, [60000, 60000]);
  assert.equal(r.streamer.status().attempts, 0);
  await r.streamer.stop();
});

test('stream ended: sends live=false once, flushes an open streak, then polls for the next stream', async () => {
  const c = ok('777');
  const next = ok('778');
  const r = rig({ connections: [c, next], offlinePollMs: 60000 });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  c.emit('gift', gift({ msgId: 1, repeatCount: 3 })); // streak never gets its end message
  c.emit('streamEnd', { action: 3 });
  await c.disconnect();
  await until(() => r.made.length === 2 && r.streamer.state === 'live');
  const live = r.sent.filter(b => b.event === 'live.status').map(b => [b.content.live.is_live, b.content.event_id]);
  assert.deepEqual(live, [[true, 'ttl.streamer_x.l.777.on'], [false, 'ttl.streamer_x.l.777.off'], [true, 'ttl.streamer_x.l.778.on']]);
  const gifts = r.sent.filter(b => b.event === 'live.gift');
  assert.equal(gifts.length, 1);
  assert.equal(gifts[0].content.gift.repeat_count, 3);
  assert.equal(r.sent.indexOf(gifts[0]) < r.sent.findIndex(b => b.content.live?.is_live === false), true, 'gifts go out before the end');
  await r.streamer.stop();
});

test('ending while disconnected: going offline after being live still reports the end', async () => {
  const c = ok('900');
  const r = rig({ connections: [c, failing(new UserOfflineError('offline'))], stableMs: 0 });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  await c.disconnect();
  await until(() => r.streamer.state === 'offline');
  assert.equal(r.sent.filter(b => b.content.live?.is_live === false).length, 1);
  await r.streamer.stop();
});

test('an invalid uniqueId fails for good; a rate limit waits at least a minute', async () => {
  const a = rig({ connections: [failing(new InvalidUniqueIdError('bad'))] });
  a.streamer.start();
  await until(() => a.streamer.state === 'failed');
  assert.equal(a.made.length, 1);

  const b = rig({ connections: [failing(new SignatureRateLimitError('slow down')), ok()], random: () => 0 });
  b.streamer.start();
  await until(() => b.streamer.state === 'live');
  assert.deepEqual(b.sleeps, [60000]);
  await b.streamer.stop();
});

test('an openId given at start is sent with every event', async () => {
  const c = ok();
  const r = rig({ connections: [c], openId: 'OPEN-1' });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  c.emit('chat', chat({ text: '!pumpme' }));
  await r.streamer.stop();
  assert.ok(r.sent.length >= 2);
  assert.ok(r.sent.every(b => b.user_openid === 'OPEN-1'));
});

test('connector "error" events are handled, not thrown', async () => {
  const c = ok();
  const r = rig({ connections: [c] });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  assert.doesNotThrow(() => c.emit('error', { info: 'x', exception: new Error('y') }));
  assert.equal(c.listenerCount('error'), 1);
  await r.streamer.stop();
});

test('stop during a pending connect still ends the loop', async () => {
  let resolveConnect;
  const c = new FakeConnection({ connect: () => new Promise(r => { resolveConnect = () => r({ roomId: '1' }); }) });
  const r = rig({ connections: [c] });
  r.streamer.start();
  await until(() => r.streamer.state === 'connecting' && resolveConnect);
  const stopping = r.streamer.stop();
  resolveConnect();
  await stopping;
  assert.equal(r.streamer.state, 'stopped');
});

test('a connect error for a streamer who is not live (per fetchIsLive) counts as offline, not as a failure', async () => {
  const notLive = new FakeConnection({ connect: async () => { throw new Error('Failed to retrieve Room ID from all sources.'); }, isLive: false });
  const r = rig({ connections: [notLive, ok()], offlinePollMs: 60000 });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  assert.deepEqual(r.sleeps, [60000], 'a steady poll, no backoff');
  await r.streamer.stop();
});

test('a connect error while fetchIsLive says live (or fails) is a real failure and backs off', async () => {
  const broken = new FakeConnection({ connect: async () => { throw new Error('ws closed'); }, isLive: true });
  const r = rig({ connections: [broken, ok()], random: () => 0.999999, backoff: { baseMs: 1000, capMs: 60000 } });
  r.streamer.start();
  await until(() => r.streamer.state === 'live');
  assert.deepEqual(r.sleeps.map(ms => Math.ceil(ms / 1000)), [1]);
  await r.streamer.stop();
});
