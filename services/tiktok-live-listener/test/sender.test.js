import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { Sender } from '../src/sender.js';

const SECRET = 'test-secret';
const body = id => ({ event: 'live.comment', content: { event_id: id } });
const reply = (status, json = {}, headers = {}) => new Response(JSON.stringify(json), { status, headers });
function make(responses, options = {}) {
  const calls = [];
  const sleeps = [];
  const finals = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? reply(200, { ok: true });
  };
  const sender = new Sender({ portal: 'https://portal.test/', secret: SECRET, fetchImpl, sleep: async ms => { sleeps.push(ms); }, random: () => 0.999999,
    baseMs: 100, capMs: 5000, concurrency: 1, onFinal: (b, outcome) => finals.push([b.content.event_id, outcome]), ...options });
  return { sender, calls, sleeps, finals };
}

test('posts to the receiver with a valid TikTok-Signature over the exact body', async () => {
  const { sender, calls } = make([]);
  sender.enqueue(body('e1'));
  await sender.drain();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://portal.test/api/tiktok-bot/events');
  assert.equal(calls[0].init.method, 'POST');
  const [, t, s] = /^t=(\d+),s=([0-9a-f]{64})$/.exec(calls[0].init.headers['TikTok-Signature']);
  assert.equal(createHmac('sha256', SECRET).update(`${t}.${calls[0].init.body}`).digest('hex'), s);
  assert.equal(JSON.parse(calls[0].init.body).content.event_id, 'e1');
  assert.equal(sender.stats.sent, 1);
});

test('5xx, 429 and network errors are retried with backoff, then it succeeds; same body, fresh signature each time', async () => {
  let clock = 1_700_000_000_000;
  const { sender, calls, sleeps, finals } = make([reply(502), new Error('ECONNRESET'), reply(429, {}, { 'retry-after': '3' })], { now: () => (clock += 400_000) });
  sender.enqueue(body('e1'));
  await sender.drain();
  assert.equal(calls.length, 4);
  assert.equal(new Set(calls.map(c => c.init.body)).size, 1, 'the retry sends identical bytes (same event_id)');
  assert.equal(new Set(calls.map(c => c.init.headers['TikTok-Signature'])).size, 4, 'but each attempt is signed again');
  assert.deepEqual(sleeps, [99, 199, 3000], 'doubling ceiling (jitter 0.999999 of 100, 200), and Retry-After as the floor');
  assert.deepEqual(finals, [['e1', 'sent']]);
  assert.equal(sender.stats.retried, 3);
});

test('retries are bounded: after maxAttempts the event is given up on', async () => {
  const { sender, calls, finals } = make(Array.from({ length: 10 }, () => reply(503)), { maxAttempts: 3 });
  sender.enqueue(body('e1'));
  await sender.drain();
  assert.equal(calls.length, 3);
  assert.equal(sender.stats.failed, 1);
  assert.deepEqual(finals, [['e1', 'failed']]);
});

test('a 4xx that retrying cannot fix is dropped at once', async () => {
  for (const status of [403, 404, 413, 400]) {
    const { sender, calls, finals } = make([reply(status, { error: 'no' })]);
    sender.enqueue(body('e1'));
    await sender.drain();
    assert.equal(calls.length, 1, String(status));
    assert.deepEqual(finals, [['e1', 'rejected']]);
    assert.equal(sender.stats.rejected, 1);
  }
});

test('the queue is bounded: the oldest waiting event is dropped', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const calls = [];
  const finals = [];
  const sender = new Sender({ portal: 'https://p.test', secret: SECRET, concurrency: 1, maxQueue: 2, sleep: async () => {},
    fetchImpl: async (u, init) => { calls.push(JSON.parse(init.body).content.event_id); await gate; return reply(200); },
    onFinal: (b, o) => finals.push([b.content.event_id, o]) });
  for (const id of ['a', 'b', 'c', 'd', 'e']) sender.enqueue(body(id)); // a in flight; b, c queued; d drops b; e drops c
  release();
  await sender.drain();
  assert.deepEqual(calls, ['a', 'd', 'e']);
  assert.equal(sender.stats.dropped, 2);
  assert.deepEqual(finals.filter(f => f[1] === 'dropped').map(f => f[0]), ['b', 'c']);
});

test('a receiver reply and an unlinked marker are counted', async () => {
  const { sender } = make([reply(200, { ok: true, reply: 'Linked @x.' }), reply(200, { ok: true, unlinked: true })]);
  sender.enqueue(body('e1'));
  sender.enqueue(body('e2'));
  await sender.drain();
  assert.equal(sender.stats.replies, 1);
  assert.equal(sender.stats.unlinked, 1);
});
