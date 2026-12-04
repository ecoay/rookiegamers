import { contentKey } from './dedup.js';

// Turns tiktok-live-connector messages into the body the Rookie Gamers receiver takes at
// POST /api/tiktok-bot/events (see "TikTok LIVE receiver contract" in ecoay/friendsourcing docs/tiktok-integration-handoff.md):
//   { event: "live.comment" | "live.gift" | "live.status", create_time, user_openid?, user_unique_id,
//     content: { event_id, user: { tiktok_user_id, unique_id, username, display_name }, comment | gift | live } }
//
// The connector (2.5.0) emits the decoded protobuf messages: chat has `content`, `user.id` (numeric TikTok id) and
// `user.displayId` (the @handle), gifts have `giftId`, `groupId`, `repeatCount`, `repeatEnd` (0/1) and `gift.type`.
// Its README names some of these differently (comment, userId, uniqueId, giftDetails), so both spellings are read.

const str = v => (v === undefined || v === null ? '' : String(v));
export const HANDLE = /^[a-z0-9_.]{1,48}$/;
export const normalizeHandle = v => str(v).trim().replace(/^@/, '').toLowerCase();
const num = (v, fallback = 0) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback; };
const nonZeroId = v => { const s = str(v); return s && s !== '0' ? s : ''; };

export function readUser(u) {
  const userId = nonZeroId(u?.userId ?? u?.id ?? u?.idStr);
  const uniqueId = normalizeHandle(u?.uniqueId ?? u?.displayId ?? u?.username);
  if (!/^\d{1,24}$/.test(userId) || !HANDLE.test(uniqueId)) return null;
  return { userId, uniqueId, nickname: str(u?.nickname).slice(0, 100) };
}

const createMs = (m, now) => {
  const t = num(m?.common?.createTime ?? m?.createTime, 0);
  return t > 0 ? (t < 1e12 ? t * 1000 : t) : now;
};

/** WebcastChatMessage -> { msgId, at, user, text } or null. */
export function readChat(m, now = Date.now()) {
  const user = readUser(m?.user);
  const text = str(m?.content ?? m?.comment).trim();
  if (!user || !text) return null;
  return { type: 'chat', msgId: nonZeroId(m?.common?.msgId ?? m?.msgId), at: createMs(m, now), user, text: text.slice(0, 500) };
}

/** WebcastGiftMessage -> a gift record or null. repeatEnd is a boolean here. */
export function readGift(m, now = Date.now()) {
  const user = readUser(m?.user);
  const giftId = nonZeroId(m?.giftId ?? m?.gift?.id);
  if (!user || !giftId) return null;
  const details = m?.gift ?? m?.giftDetails ?? {};
  const info = m?.extendedGiftInfo ?? {};
  const type = details.type ?? details.giftType;
  return {
    type: 'gift',
    msgId: nonZeroId(m?.common?.msgId ?? m?.msgId),
    at: createMs(m, now),
    user,
    giftId,
    name: str(details.name ?? details.giftName ?? info.name).slice(0, 80),
    diamonds: num(details.diamondCount ?? info.diamond_count ?? info.diamondCount, 0),
    // Only giftType 1 gifts can streak; the connector README says so, and so does its gift handling example.
    streakable: Number(type) === 1,
    groupId: nonZeroId(m?.groupId),
    repeatCount: Math.max(1, num(m?.repeatCount, 1)),
    repeatEnd: Boolean(Number(m?.repeatEnd)),
  };
}

const idPart = (streamer, kind, key) => `ttl.${streamer}.${kind}.${key}`;

/** Ids that stay the same when a message is delivered twice, so the receiver can drop the repeat. */
export function chatEventId(streamer, c) {
  return idPart(streamer, 'c', c.msgId || contentKey('chat', c.user.userId, c.text, Math.floor(c.at / 1000)));
}
export function giftEventId(streamer, g) {
  if (!g.streakable) return idPart(streamer, 'g', g.msgId || contentKey('gift', g.user.userId, g.giftId, g.repeatCount, Math.floor(g.at / 1000)));
  // One id per streak: sender, gift and the platform's group (or, without one, when the streak began).
  return idPart(streamer, 's', `${g.user.userId}.${g.giftId}.${g.groupId || 't' + g.startedAt}`);
}
export const liveEventId = (streamer, roomId, isLive, at) => idPart(streamer, 'l', `${roomId || 'r' + Math.floor(at / 60000)}.${isLive ? 'on' : 'off'}`);

const userBody = u => ({ tiktok_user_id: u.userId, unique_id: u.uniqueId, username: u.uniqueId, display_name: u.nickname || u.uniqueId });

/** The receiver's body. `openId` is optional: without it the receiver finds the streamer by their linked handle. */
function envelope(streamer, openId, event, at, content) {
  return {
    event,
    create_time: Math.floor(at / 1000),
    ...(openId ? { user_openid: openId } : {}),
    user_unique_id: streamer,
    content: { ...content, room: { username: streamer } },
  };
}

export const chatEnvelope = (streamer, openId, c) =>
  envelope(streamer, openId, 'live.comment', c.at, { event_id: chatEventId(streamer, c), user: userBody(c.user), comment: { text: c.text } });

/** A finished gift: `g.repeatCount` is the streak's final total. Streak gifts are sent once, with repeat_end true. */
export const giftEnvelope = (streamer, openId, g) =>
  envelope(streamer, openId, 'live.gift', g.at, {
    event_id: giftEventId(streamer, g),
    user: userBody(g.user),
    gift: {
      gift_id: g.giftId, name: g.name, diamond_count: g.diamonds, repeat_count: g.repeatCount, repeat_end: true,
      streakable: g.streakable, ...(g.groupId ? { group_id: g.groupId } : {}),
    },
  });

export const liveEnvelope = (streamer, openId, { isLive, roomId, at }) =>
  envelope(streamer, openId, 'live.status', at, { event_id: liveEventId(streamer, roomId, isLive, at), live: { is_live: isLive } });

/** Chat worth sending: the receiver only acts on these (and drops all other chat), so the rest is not worth a request. */
export const COMMAND = /^(!addme|!snipeme|!pumpme|!link\s+[a-z0-9]{8})$/i;
export const isCommandChat = text => COMMAND.test(text.trim());
