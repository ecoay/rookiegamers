import assert from 'node:assert/strict';
import { test } from 'node:test';
import { giftEnvelope, readGift } from '../src/events.js';
import { GiftStreaks } from '../src/gifts.js';
import { gift } from './fixtures.js';

// A manual clock and timers: nothing here waits.
function harness(options = {}) {
  let t = 1_000_000;
  const timers = new Map();
  let nextTimer = 1;
  const out = [];
  const streaks = new GiftStreaks({
    emit: g => out.push(g), idleMs: 10000, now: () => t, ...options,
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: t + ms }); return id; },
    clearTimer: id => timers.delete(id),
  });
  const advance = ms => { t += ms; for (const [id, timer] of [...timers]) if (timer.at <= t) { timers.delete(id); timer.fn(); } };
  return { streaks, out, advance, timers, push: opts => streaks.push(readGift(gift(opts), t)) };
}

test('a streak is counted once, at repeatEnd, with the final total', () => {
  const h = harness();
  h.push({ msgId: 1, repeatCount: 1 });
  h.push({ msgId: 2, repeatCount: 2 });
  h.push({ msgId: 3, repeatCount: 3 });
  assert.equal(h.out.length, 0, 'nothing while the streak runs');
  h.push({ msgId: 4, repeatCount: 3, repeatEnd: 1 });
  assert.equal(h.out.length, 1);
  assert.equal(h.out[0].repeatCount, 3);
  assert.equal(h.streaks.size, 0);
  assert.equal(h.timers.size, 0, 'the idle timer is cleared');
});

test('the end message may carry a higher count than anything before it', () => {
  const h = harness();
  h.push({ msgId: 1, repeatCount: 2 });
  h.push({ msgId: 2, repeatCount: 7, repeatEnd: 1 });
  assert.equal(h.out[0].repeatCount, 7);
});

test('no end message: the streak is emitted once after the idle time, with the last count', () => {
  const h = harness();
  h.push({ msgId: 1, repeatCount: 1 });
  h.push({ msgId: 2, repeatCount: 5 });
  h.advance(9000);
  assert.equal(h.out.length, 0);
  h.push({ msgId: 3, repeatCount: 6 }); // activity resets the idle timer
  h.advance(9000);
  assert.equal(h.out.length, 0);
  h.advance(1500);
  assert.equal(h.out.length, 1);
  assert.equal(h.out[0].repeatCount, 6);
});

test('a late end marker after the idle flush does not count the streak again', () => {
  const h = harness();
  h.push({ msgId: 1, repeatCount: 4 });
  h.advance(10500);
  assert.equal(h.out.length, 1);
  h.push({ msgId: 2, repeatCount: 4, repeatEnd: 1 });
  assert.equal(h.out.length, 1);
});

test('a gift that cannot streak is emitted at once, whatever its repeatCount', () => {
  const h = harness();
  h.push({ type: 2, msgId: 9, repeatCount: 1 });
  assert.equal(h.out.length, 1);
  assert.equal(h.out[0].streakable, false);
});

test('a single tap of a streakable gift: only the end message arrives, one gift out', () => {
  const h = harness();
  h.push({ msgId: 1, repeatCount: 1, repeatEnd: 1 });
  assert.equal(h.out.length, 1);
  assert.equal(h.out[0].repeatCount, 1);
});

test('streaks of different senders, gifts and groups do not mix', () => {
  const h = harness();
  h.push({ msgId: 1, id: '1', giftId: 10, repeatCount: 2, groupId: '101' });
  h.push({ msgId: 2, id: '2', handle: 'other', giftId: 10, repeatCount: 5, groupId: '102' });
  h.push({ msgId: 3, id: '1', giftId: 11, repeatCount: 9, groupId: '103' });
  assert.equal(h.streaks.size, 3);
  h.push({ msgId: 4, id: '2', handle: 'other', giftId: 10, repeatCount: 5, repeatEnd: 1, groupId: '102' });
  assert.deepEqual(h.out.map(g => [g.user.userId, g.giftId, g.repeatCount]), [['2', '10', 5]]);
  h.streaks.flushAll();
  assert.deepEqual(h.out.slice(1).map(g => [g.user.userId, g.giftId, g.repeatCount]).sort(), [['1', '10', 2], ['1', '11', 9]]);
});

test('flushAll (the connection closed) emits open streaks with their running total', () => {
  const h = harness();
  h.push({ repeatCount: 3 });
  h.streaks.flushAll();
  assert.equal(h.out.length, 1);
  assert.equal(h.out[0].repeatCount, 3);
  assert.equal(h.timers.size, 0);
});

test('open streaks are bounded: the oldest is emitted when too many are open', () => {
  const h = harness({ maxOpen: 2 });
  h.push({ id: '1', groupId: '201', repeatCount: 1 });
  h.push({ id: '2', handle: 'b', groupId: '202', repeatCount: 1 });
  h.push({ id: '3', handle: 'c', groupId: '203', repeatCount: 1 });
  assert.equal(h.streaks.size, 2);
  assert.equal(h.out.length, 1);
  assert.equal(h.out[0].user.userId, '1');
});

test('the receiver body of a finished streak has the final count and repeat_end', () => {
  const h = harness();
  h.push({ msgId: 1, repeatCount: 2 });
  h.push({ msgId: 2, repeatCount: 8, repeatEnd: 1 });
  const body = giftEnvelope('s', null, h.out[0]);
  assert.equal(body.content.gift.repeat_count, 8);
  assert.equal(body.content.gift.repeat_end, true);
  // The id belongs to the streak, so a replay of the end message gets the same id.
  assert.equal(body.content.event_id, giftEnvelope('s', null, { ...h.out[0], repeatCount: 8 }).content.event_id);
});
