import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ControlEvent, WebcastEvent } from 'tiktok-live-connector';
import { EV } from '../src/connector.js';
import { chatEnvelope, giftEnvelope, isCommandChat, liveEnvelope, readChat, readGift, readUser } from '../src/events.js';
import { chat, gift } from './fixtures.js';

test('our event names are the connector\'s', () => {
  assert.equal(EV.CHAT, WebcastEvent.CHAT);
  assert.equal(EV.GIFT, WebcastEvent.GIFT);
  assert.equal(EV.STREAM_END, WebcastEvent.STREAM_END);
  assert.equal(EV.CONNECTED, ControlEvent.CONNECTED);
  assert.equal(EV.DISCONNECTED, ControlEvent.DISCONNECTED);
  assert.equal(EV.ERROR, ControlEvent.ERROR);
  assert.equal(EV.DECODED, ControlEvent.DECODED_DATA);
});

test('a decoded chat message maps to the receiver\'s live.comment', () => {
  const c = readChat(chat({ msgId: 77, text: '  !AddMe ', id: '7001', handle: 'Viewer_A', nick: 'Viewer A' }));
  assert.deepEqual(c.user, { userId: '7001', uniqueId: 'viewer_a', nickname: 'Viewer A' });
  assert.equal(c.msgId, '77');
  const body = chatEnvelope('streamer_x', null, c);
  assert.equal(body.event, 'live.comment');
  assert.equal(body.create_time, 1_700_000_000);
  assert.equal(body.user_unique_id, 'streamer_x');
  assert.equal('user_openid' in body, false, 'no open_id unless one was configured');
  assert.deepEqual(body.content.user, { tiktok_user_id: '7001', unique_id: 'viewer_a', username: 'viewer_a', display_name: 'Viewer A' });
  assert.deepEqual(body.content.comment, { text: '!AddMe' });
  assert.equal(body.content.event_id, 'ttl.streamer_x.c.77');
  assert.equal(chatEnvelope('streamer_x', 'OPEN123', c).user_openid, 'OPEN123');
});

test('the connector README\'s field names are read too', () => {
  const c = readChat({ common: { msgId: '5', createTime: '1700000000' }, user: { userId: '42', uniqueId: '@Some.One', nickname: 'S' }, comment: 'hi' });
  assert.equal(c.text, 'hi');
  assert.equal(c.user.uniqueId, 'some.one');
  assert.equal(c.at, 1_700_000_000_000, 'seconds are converted');
  const g = readGift({ user: { userId: '42', uniqueId: 'a' }, giftId: 1, giftDetails: { giftType: 1, giftName: 'Rose', diamondCount: 3 }, repeatCount: 2, repeatEnd: false });
  assert.equal(g.streakable, true);
  assert.equal(g.name, 'Rose');
  assert.equal(g.diamonds, 3);
});

test('anonymous or malformed users are skipped', () => {
  assert.equal(readUser({ id: '0', displayId: 'x' }), null);
  assert.equal(readUser({ id: '12', displayId: '' }), null);
  assert.equal(readUser({ id: 'abc', displayId: 'x' }), null);
  assert.equal(readUser({ id: '12', displayId: 'has space' }), null);
  assert.equal(readChat(chat({ text: '   ' })), null);
});

test('long comments are cut to the 500 characters the game reads', () => {
  assert.equal(readChat(chat({ text: 'x'.repeat(900) })).text.length, 500);
});

test('without a msgId the id is a stable hash of user, text and second', () => {
  const m = chat({ msgId: 0 });
  const a = chatEnvelope('s', null, readChat(m, 1)).content.event_id;
  const b = chatEnvelope('s', null, readChat(m, 2)).content.event_id;
  assert.equal(a, b);
  assert.match(a, /^ttl\.s\.c\.[0-9a-f]{40}$/);
});

test('only the commands the receiver acts on are worth sending', () => {
  for (const ok of ['!addme', ' !SnipeMe ', '!pumpme', '!link ABCD2345']) assert.equal(isCommandChat(ok), true, ok);
  for (const no of ['hello', '!addme please', '!link', '!link short', 'x !addme']) assert.equal(isCommandChat(no), false, no);
});

test('a decoded gift maps to live.gift with repeat_end true and the final count', () => {
  const g = readGift(gift({ repeatCount: 4, repeatEnd: 1, giftId: 5655, name: 'Rose', diamonds: 1, groupId: '9001' }));
  assert.equal(g.streakable, true);
  assert.equal(g.repeatEnd, true);
  const body = giftEnvelope('s', null, { ...g, startedAt: g.at });
  assert.equal(body.event, 'live.gift');
  assert.deepEqual(body.content.gift, { gift_id: '5655', name: 'Rose', diamond_count: 1, repeat_count: 4, repeat_end: true, streakable: true, group_id: '9001' });
  assert.equal(body.content.event_id, `ttl.s.s.7001.5655.9001`);
});

test('a gift that cannot streak is not streakable and uses its message id', () => {
  const g = readGift(gift({ type: 2, msgId: 321, repeatCount: 1 }));
  assert.equal(g.streakable, false);
  const body = giftEnvelope('s', null, { ...g, startedAt: g.at });
  assert.equal(body.content.gift.streakable, false);
  assert.equal(body.content.event_id, 'ttl.s.g.321');
});

test('live status envelope', () => {
  const body = liveEnvelope('s', null, { isLive: true, roomId: '555', at: 1_700_000_000_000 });
  assert.equal(body.event, 'live.status');
  assert.deepEqual(body.content.live, { is_live: true });
  assert.equal(body.content.event_id, 'ttl.s.l.555.on');
  assert.equal(liveEnvelope('s', null, { isLive: false, roomId: '555', at: 1 }).content.event_id, 'ttl.s.l.555.off');
});
