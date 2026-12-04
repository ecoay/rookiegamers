import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Backoff, backoffDelay, sleep } from '../src/backoff.js';

test('the ceiling doubles per attempt up to the cap; full jitter picks anywhere below it', () => {
  const opts = { baseMs: 1000, capMs: 8000 };
  const ceiling = attempt => backoffDelay(attempt, { ...opts, random: () => 0.999999 });
  assert.deepEqual([0, 1, 2, 3, 4, 10].map(ceiling).map(ms => Math.ceil(ms / 1000)), [1, 2, 4, 8, 8, 8]);
  assert.equal(backoffDelay(5, { ...opts, random: () => 0 }), 0);
  assert.equal(backoffDelay(2, { ...opts, random: () => 0.5 }), 2000);
});

test('jitter stays inside [0, ceiling] for real random numbers', () => {
  for (let attempt = 0; attempt < 12; attempt++) {
    for (let i = 0; i < 50; i++) {
      const ms = backoffDelay(attempt, { baseMs: 500, capMs: 30000 });
      assert.ok(ms >= 0 && ms <= Math.min(30000, 500 * 2 ** attempt));
    }
  }
});

test('minMs is a floor (Retry-After, rate limits)', () => {
  assert.equal(backoffDelay(0, { baseMs: 100, capMs: 1000, minMs: 5000, random: () => 0.1 }), 5000);
});

test('Backoff counts failures and reset starts over', () => {
  const b = new Backoff({ baseMs: 1000, capMs: 60000, random: () => 0.999999 });
  assert.deepEqual([b.next(), b.next(), b.next()].map(ms => Math.ceil(ms / 1000)), [1, 2, 4]);
  assert.equal(b.attempt, 3);
  b.reset();
  assert.equal(Math.ceil(b.next() / 1000), 1);
});

test('sleep resolves early when aborted', async () => {
  const c = new AbortController();
  const started = Date.now();
  const p = sleep(60000, c.signal);
  c.abort();
  await p;
  assert.ok(Date.now() - started < 1000);
});
