// Fixtures built the way the connector builds them: protobuf bytes -> deserializeMessage (tiktok-live-connector 2.5.0).
// That pins the field names the listener reads (user.id, user.displayId, content, gift.type ...) to the real library.
import { deserializeMessage } from 'tiktok-live-connector';
import * as P from 'tiktok-live-proto/v3';

const blank = T => T.decode(new Uint8Array(0));
const roundTrip = (name, message) => deserializeMessage(name, Buffer.from(P[name].encode(message).finish()));

function user({ id = '7001', handle = 'viewer_a', nick = 'Viewer A' } = {}) {
  const u = blank(P.User);
  Object.assign(u, { id, displayId: handle, nickname: nick });
  return u;
}
function common(msgId, createMs) {
  const c = blank(P.CommonMessageData);
  Object.assign(c, { msgId: String(msgId), createTime: String(createMs) });
  return c;
}

export function chat({ msgId = 1, text = '!addme', at = 1_700_000_000_000, ...who } = {}) {
  const m = blank(P.WebcastChatMessage);
  m.common = common(msgId, at);
  m.user = user(who);
  m.content = text;
  return roundTrip('WebcastChatMessage', m);
}

export function gift({ msgId = 50, giftId = '5655', name = 'Rose', diamonds = 1, type = 1, repeatCount = 1, repeatEnd = 0,
  groupId = '9001', at = 1_700_000_005_000, ...who } = {}) {
  const m = blank(P.WebcastGiftMessage);
  m.common = common(msgId, at);
  m.user = user(who);
  m.giftId = String(giftId);
  m.repeatCount = repeatCount;
  m.repeatEnd = repeatEnd;
  m.groupId = String(groupId);
  const g = blank(P.Gift);
  Object.assign(g, { id: String(giftId), name, diamondCount: diamonds, type });
  m.gift = g;
  return roundTrip('WebcastGiftMessage', m);
}

/** A stand-in for TikTokLiveConnection: an event emitter whose connect() and disconnect() the test controls. */
import { EventEmitter } from 'node:events';
export class FakeConnection extends EventEmitter {
  constructor({ connect, isLive } = {}) {
    super();
    if (isLive !== undefined) this.fetchIsLive = async () => isLive;
    this.connectImpl = connect ?? (async () => ({ roomId: '555' }));
    this.connected = false;
    this.disconnects = 0;
  }
  async connect() { const state = await this.connectImpl(); this.connected = true; return state; }
  async disconnect() { this.disconnects++; if (this.connected) { this.connected = false; this.emit('disconnected', { code: 1000, reason: '' }); } }
}
export class UserOfflineError extends Error {}
export class SignatureRateLimitError extends Error {}
export class InvalidUniqueIdError extends Error {}
