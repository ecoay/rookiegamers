import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SeenCache, contentKey } from '../src/dedup.js';

test('the second sighting of a key is a duplicate', () => {
  const c = new SeenCache();
  assert.equal(c.seen('a'), false);
  assert.equal(c.seen('a'), true);
  assert.equal(c.seen('b'), false);
});

test('entries expire after the ttl', () => {
  let t = 1000;
  const c = new SeenCache({ ttlMs: 500, now: () => t });
  c.seen('a');
  t += 499;
  assert.equal(c.seen('a'), true);
  t += 501; // 501 since the last sighting (which renewed it)
  assert.equal(c.seen('a'), false, 'expired, so new again');
});

test('bounded: the least recently seen key is evicted first', () => {
  const c = new SeenCache({ max: 3 });
  for (const k of ['a', 'b', 'c']) c.seen(k);
  c.seen('a'); // a is now the freshest
  c.seen('d'); // evicts b
  assert.equal(c.size, 3);
  assert.equal(c.seen('a'), true);
  assert.equal(c.seen('c'), true);
  assert.equal(c.seen('b'), false, 'b was evicted');
});

test('forget lets a key through again', () => {
  const c = new SeenCache();
  c.seen('a');
  c.forget('a');
  assert.equal(c.seen('a'), false);
});

test('contentKey: same type, user, content and time give one key; any change gives another', () => {
  assert.equal(contentKey('chat', '1', 'hi', 5), contentKey('chat', '1', 'hi', 5));
  assert.notEqual(contentKey('chat', '1', 'hi', 5), contentKey('chat', '1', 'hi', 6));
  assert.notEqual(contentKey('chat', '1', 'hi', 5), contentKey('chat', '2', 'hi', 5));
  assert.notEqual(contentKey('ab', 'c'), contentKey('a', 'bc'), 'parts are separated');
});
