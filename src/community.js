// Community on each game page: the Rookie Score (1-10 player reviews, shown like a review aggregator:
// the share of players who rated it 7 or more is the Rookie Meter), comments with one level of
// replies, bug reports and feedback that land in the developer's inbox on /dev, and Find players
// for multiplayer games (who is looking for a match, who is playing now, regulars to add, friends
// here) with match invites between RookieGamers friends. Games reach all of it through the SDK.

import { now, newId, cleanText, publicPlayer, getPlayer, DAY } from './db.js';
import { edgeCache } from './cache.js';
import { friendState } from './friends.js';

/* ---------- Rookie Score: reviews ---------- */

// A rating of 7 or more counts as GG (positive); 1 to 6 is Mid. The Rookie Meter is the share of GG.
export const GG_AT = 7;
// Playtime in the game before a player can rate it, so ratings come from people who played.
export const REVIEW_PLAY_MS = 5 * 60 * 1000;
// Award tiers on the game page, once enough players rated it. Art: public/img/awards/.
export const AWARD_MIN = 10;
export const AWARDS = [
  { id: 'gold', name: 'Rookie Astronaut Gold', at: 90 },
  { id: 'silver', name: 'Rookie Astronaut Silver', at: 75 },
  { id: 'bronze', name: 'Rookie Astronaut Bronze', at: 60 },
];
const REVIEW_MAX = 1000, COMMENT_MAX = 500, FEEDBACK_MAX = 2000;

export async function reviewSummary(DB, slug) {
  const r = await DB.prepare(`SELECT COUNT(*) AS n, AVG(score) AS avg, SUM(CASE WHEN score >= ${GG_AT} THEN 1 ELSE 0 END) AS gg
    FROM reviews WHERE game = ? AND hidden_at IS NULL`).bind(slug).first();
  const count = r.n || 0;
  const meter = count ? Math.round((r.gg / count) * 100) : null;
  const award = count >= AWARD_MIN ? AWARDS.find(a => meter >= a.at) || null : null;
  return { count, average: count ? Math.round(r.avg * 10) / 10 : null, meter, gg: r.gg || 0, verdict: meter == null ? null : meter >= 60 ? 'GG' : 'Mid', award: award && { id: award.id, name: award.name } };
}

const reviewView = r => ({ player: publicPlayer({ ...r, id: r.player_id }), score: r.score, text: r.text, gg: r.score >= GG_AT, at: r.updated_at, reply: r.reply || null });

export async function listReviews(DB, slug, { limit = 20, offset = 0 } = {}) {
  const rows = (await DB.prepare(`SELECT r.*, p.name, p.hue, p.icon, p.frame, p.xp, p.title, p.adult_at FROM reviews r JOIN players p ON p.id = r.player_id
    WHERE r.game = ? AND r.hidden_at IS NULL ORDER BY (r.text != '') DESC, r.updated_at DESC LIMIT ? OFFSET ?`).bind(slug, Math.min(50, Math.max(1, limit | 0)), Math.max(0, offset | 0)).all()).results;
  return rows.map(reviewView);
}

export async function myReview(DB, slug, pid) {
  const r = pid && await DB.prepare('SELECT score, text, updated_at FROM reviews WHERE game = ? AND player_id = ?').bind(slug, pid).first();
  return r ? { score: r.score, text: r.text, at: r.updated_at } : null;
}

export async function playedMs(DB, slug, pid) {
  return (await DB.prepare('SELECT COALESCE(SUM(ms), 0) AS ms FROM plays WHERE game = ? AND player_id = ?').bind(slug, pid).first()).ms;
}

// One review per player per game; sending again changes it. score null/0 with remove deletes it.
export async function saveReview(DB, game, pid, b = {}) {
  if (b.remove) {
    await DB.prepare('DELETE FROM reviews WHERE game = ? AND player_id = ?').bind(game.slug, pid).run();
    return { status: 200, ok: true, removed: true, summary: await reviewSummary(DB, game.slug) };
  }
  const score = Number(b.score);
  if (!Number.isInteger(score) || score < 1 || score > 10) return { status: 400, error: 'Rate it from 1 to 10.' };
  if (game.owner_id === pid) return { status: 403, error: 'You can\'t rate your own game.' };
  if (await playedMs(DB, game.slug, pid) < REVIEW_PLAY_MS) return { status: 403, error: `Play for ${REVIEW_PLAY_MS / 60000} minutes before rating it.`, needPlay: true };
  const text = cleanLong(b.text, REVIEW_MAX), t = now();
  await DB.prepare(`INSERT INTO reviews (game, player_id, score, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (game, player_id) DO UPDATE SET score = excluded.score, text = excluded.text, updated_at = excluded.updated_at`).bind(game.slug, pid, score, text, t, t).run();
  return { status: 200, ok: true, review: { score, text, gg: score >= GG_AT }, summary: await reviewSummary(DB, game.slug) };
}

// Keeps line breaks (up to two in a row), drops control characters and angle brackets.
const cleanLong = (s, n) => String(s ?? '').replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f<>]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);

/* ---------- comments ---------- */

const COMMENT_GAP = 15 * 1000, COMMENTS_PER_DAY = 40;

export async function listComments(DB, slug, { limit = 30, before = null } = {}) {
  const top = (await DB.prepare(`SELECT c.*, p.name, p.hue, p.icon, p.frame, p.xp, p.title, p.adult_at FROM comments c JOIN players p ON p.id = c.player_id
    WHERE c.game = ? AND c.parent IS NULL AND c.hidden_at IS NULL${before ? ' AND c.created_at < ?' : ''} ORDER BY c.created_at DESC LIMIT ?`)
    .bind(slug, ...(before ? [Number(before)] : []), Math.min(50, Math.max(1, limit | 0))).all()).results;
  if (!top.length) return [];
  const replies = (await DB.prepare(`SELECT c.*, p.name, p.hue, p.icon, p.frame, p.xp, p.title, p.adult_at FROM comments c JOIN players p ON p.id = c.player_id
    WHERE c.parent IN (${top.map(() => '?').join(',')}) AND c.hidden_at IS NULL ORDER BY c.created_at ASC LIMIT 500`).bind(...top.map(c => c.id)).all()).results;
  const view = c => ({ id: c.id, player: publicPlayer({ ...c, id: c.player_id }), text: c.text, at: c.created_at, developer: !!c.by_dev });
  return top.map(c => ({ ...view(c), replies: replies.filter(r => r.parent === c.id).map(view) }));
}

export async function addComment(DB, game, pid, b = {}) {
  const text = cleanLong(b.text, COMMENT_MAX);
  if (text.length < 2) return { status: 400, error: 'Write a comment first.' };
  let parent = null;
  if (b.parent) {
    const p = await DB.prepare('SELECT id, parent FROM comments WHERE id = ? AND game = ? AND hidden_at IS NULL').bind(String(b.parent), game.slug).first();
    if (!p) return { status: 404, error: 'That comment is gone.' };
    parent = p.parent || p.id; // replies stay one level deep
  }
  const t = now();
  const last = await DB.prepare('SELECT MAX(created_at) AS at, SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS day FROM comments WHERE player_id = ?').bind(t - DAY, pid).first();
  if (last.at && t - last.at < COMMENT_GAP) return { status: 429, error: 'Slow down a little.' };
  if ((last.day || 0) >= COMMENTS_PER_DAY) return { status: 429, error: 'That\'s a lot of comments for one day. More tomorrow.' };
  const id = newId('c', 16);
  const byDev = game.owner_id === pid ? 1 : 0;
  await DB.prepare('INSERT INTO comments (id, game, player_id, parent, text, by_dev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, game.slug, pid, parent, text, byDev, t).run();
  const p = await getPlayer(DB, pid);
  return { status: 200, ok: true, comment: { id, parent, player: publicPlayer(p), text, at: t, developer: !!byDev, replies: [] } };
}

// The author deletes their own comment. The game's developer and admins hide any comment on the game.
export async function removeComment(DB, id, pid, { admin = false } = {}) {
  const c = await DB.prepare('SELECT c.*, g.owner_id FROM comments c LEFT JOIN games g ON g.slug = c.game WHERE c.id = ?').bind(String(id)).first();
  if (!c) return { status: 404, error: 'That comment is gone.' };
  if (c.player_id === pid) {
    await DB.batch([DB.prepare('DELETE FROM comments WHERE id = ? OR parent = ?').bind(c.id, c.id)]);
    return { status: 200, ok: true };
  }
  if (!admin && c.owner_id !== pid) return { status: 403, error: 'Only the author, the game\'s developer or an admin can remove it.' };
  await DB.prepare('UPDATE comments SET hidden_at = ?, hidden_by = ? WHERE id = ?').bind(now(), pid || 'admin', c.id).run();
  return { status: 200, ok: true, hidden: true };
}

// The developer (or an admin) hides a review that breaks the rules (spam, slurs, not about the game).
export async function hideReview(DB, game, playerId, pid, { admin = false, hidden = true } = {}) {
  if (!admin && game.owner_id !== pid) return { status: 403, error: 'Only the game\'s developer or an admin can do that.' };
  const r = await DB.prepare('UPDATE reviews SET hidden_at = ? WHERE game = ? AND player_id = ?').bind(hidden ? now() : null, game.slug, String(playerId)).run();
  return r.meta.changes ? { status: 200, ok: true } : { status: 404, error: 'No review from that player.' };
}

/* ---------- bug reports and feedback ---------- */

export const FEEDBACK_KINDS = ['bug', 'feedback', 'idea'];
export const FEEDBACK_STATUS = ['new', 'seen', 'fixed', 'closed'];
const FEEDBACK_PER_DAY = 10;

// context: what the page or the game adds (browser, screen, game version, game state), kept small.
function cleanContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return '{}';
  const out = {};
  for (const [k, v] of Object.entries(ctx).slice(0, 20)) {
    const key = cleanText(k, 40);
    if (!key) continue;
    out[key] = typeof v === 'number' || typeof v === 'boolean' ? v : typeof v === 'string' ? v.slice(0, 500) : JSON.stringify(v ?? null).slice(0, 2000);
  }
  return JSON.stringify(out).slice(0, 8000);
}

export async function sendFeedback(DB, game, pid, b = {}) {
  const kind = FEEDBACK_KINDS.includes(b.kind) ? b.kind : 'feedback';
  const text = cleanLong(b.text ?? b.message, FEEDBACK_MAX);
  if (text.length < 5) return { status: 400, error: kind === 'bug' ? 'Say what went wrong.' : 'Write a few words first.' };
  const n = (await DB.prepare('SELECT COUNT(*) AS n FROM feedback WHERE player_id = ? AND game = ? AND created_at > ?').bind(pid, game.slug, now() - DAY).first()).n;
  if (n >= FEEDBACK_PER_DAY) return { status: 429, error: 'You\'ve sent a lot today. The developer will see them; send more tomorrow.' };
  const id = newId('f', 16), t = now();
  await DB.prepare("INSERT INTO feedback (id, game, player_id, kind, text, context, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?)")
    .bind(id, game.slug, pid, kind, text, cleanContext(b.context ?? b.data), t, t).run();
  return { status: 200, ok: true, id, message: 'Sent to the developer. Thanks!' };
}

// A player's own reports for a game, with the developer's status and reply.
export async function myFeedback(DB, slug, pid) {
  return (await DB.prepare('SELECT id, kind, text, status, reply, created_at, updated_at FROM feedback WHERE game = ? AND player_id = ? ORDER BY created_at DESC LIMIT 20').bind(slug, pid).all()).results
    .map(f => ({ id: f.id, kind: f.kind, text: f.text, status: f.status, reply: f.reply || null, at: f.created_at, updatedAt: f.updated_at }));
}

// The developer's inbox: reports on every game they own (admins: every game).
export async function inbox(DB, pid, { game = null, status = null, kind = null, limit = 100, admin = false } = {}) {
  const where = [admin ? '1 = 1' : 'g.owner_id = ?'], args = admin ? [] : [pid];
  if (game) { where.push('f.game = ?'); args.push(String(game)); }
  if (status === 'open') where.push("f.status IN ('new', 'seen')");
  else if (FEEDBACK_STATUS.includes(status)) { where.push('f.status = ?'); args.push(status); }
  if (FEEDBACK_KINDS.includes(kind)) { where.push('f.kind = ?'); args.push(kind); }
  const rows = (await DB.prepare(`SELECT f.*, g.title AS game_title, p.name, p.hue, p.icon, p.frame, p.xp, p.title, p.adult_at
    FROM feedback f JOIN games g ON g.slug = f.game LEFT JOIN players p ON p.id = f.player_id
    WHERE ${where.join(' AND ')} ORDER BY (f.status = 'new') DESC, f.created_at DESC LIMIT ?`).bind(...args, Math.min(200, Math.max(1, limit | 0))).all()).results;
  const counts = await DB.prepare(`SELECT SUM(CASE WHEN f.status = 'new' THEN 1 ELSE 0 END) AS fresh, SUM(CASE WHEN f.status IN ('new', 'seen') THEN 1 ELSE 0 END) AS open
    FROM feedback f JOIN games g ON g.slug = f.game WHERE ${admin ? '1 = 1' : 'g.owner_id = ?'}`).bind(...(admin ? [] : [pid])).first();
  return {
    new: counts.fresh || 0, open: counts.open || 0,
    items: rows.map(f => ({ id: f.id, game: f.game, gameTitle: f.game_title, kind: f.kind, text: f.text, status: f.status, reply: f.reply || null,
      context: safeParse(f.context), player: f.name ? publicPlayer({ ...f, id: f.player_id }) : null, at: f.created_at, updatedAt: f.updated_at })),
  };
}
const safeParse = s => { try { return JSON.parse(s || '{}'); } catch { return {}; } };

export async function updateFeedback(DB, pid, id, b = {}, { admin = false } = {}) {
  const f = await DB.prepare('SELECT f.id, g.owner_id FROM feedback f JOIN games g ON g.slug = f.game WHERE f.id = ?').bind(String(id)).first();
  if (!f) return { status: 404, error: 'No report with that id.' };
  if (!admin && f.owner_id !== pid) return { status: 403, error: 'That report is for another developer\'s game.' };
  const sets = ['updated_at = ?'], vals = [now()];
  if (b.status !== undefined) {
    if (!FEEDBACK_STATUS.includes(b.status)) return { status: 400, error: `Status is one of ${FEEDBACK_STATUS.join(', ')}.` };
    sets.push('status = ?'); vals.push(b.status);
  }
  if (b.reply !== undefined) { sets.push('reply = ?'); vals.push(cleanLong(b.reply, FEEDBACK_MAX) || null); }
  await DB.prepare(`UPDATE feedback SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, f.id).run();
  return { status: 200, ok: true };
}

/* ---------- Find players and match invites ---------- */

// Online: the player's game sent a heartbeat (every minute while playing) in the last 3 minutes.
export const ONLINE_MS = 3 * 60 * 1000;
export const LFG_MINUTES = [15, 30, 60, 120];
export const INVITE_TTL = 30 * 60 * 1000;
const ROOM_RE = /^[A-Za-z0-9_-]{1,40}$/;
const PLAYER_COLS = 'p.id, p.name, p.hue, p.icon, p.frame, p.xp, p.title, p.adult_at, p.discoverable';

// Shown to everyone who opens Find players on a multiplayer game: players looking for a match now,
// players in the game right now, and regulars (most playtime in 30 days). Signed in, also friends
// here, and each stranger's friend state and mutual friends. Players who turned off
// "Show me in Find players" only appear to their friends, and only if they post that they're looking.
const DISCOVER_ANON_TTL = 30;
export async function discover(DB, game, pid = null, { limit = 12 } = {}, ctx = null) {
  const lim = Math.min(30, Math.max(1, limit | 0));
  if (!pid) return edgeCache(DB, `discover:${game.slug}:${lim}`, DISCOVER_ANON_TTL, () => discoverFresh(DB, game, null, lim), ctx);
  return discoverFresh(DB, game, pid, lim);
}
async function discoverFresh(DB, game, pid, lim) {
  const t = now();
  const me = pid || '';
  const [looking, online, regulars] = await Promise.all([
    DB.prepare(`SELECT ${PLAYER_COLS}, l.note, l.room, l.until, l.at FROM lfg l JOIN players p ON p.id = l.player_id
      WHERE l.game = ? AND l.until > ? ORDER BY l.at DESC LIMIT ?`).bind(game.slug, t, lim).all(),
    DB.prepare(`SELECT ${PLAYER_COLS}, MAX(pl.last_at) AS last FROM plays pl JOIN players p ON p.id = pl.player_id
      WHERE pl.game = ? AND pl.last_at > ? AND p.discoverable = 1 AND p.id != ? GROUP BY p.id ORDER BY last DESC LIMIT ?`).bind(game.slug, t - ONLINE_MS, me, lim).all(),
    DB.prepare(`SELECT ${PLAYER_COLS}, SUM(pl.ms) AS ms, MAX(pl.last_at) AS last FROM plays pl JOIN players p ON p.id = pl.player_id
      WHERE pl.game = ? AND pl.started_at > ? AND p.discoverable = 1 AND p.id != ? GROUP BY p.id HAVING SUM(pl.ms) >= 600000 ORDER BY ms DESC LIMIT ?`).bind(game.slug, t - 30 * DAY, me, lim * 2).all(),
  ]);
  const friendIds = new Set(pid ? (await DB.prepare("SELECT CASE WHEN a = ? THEN b ELSE a END AS f FROM friends WHERE (a = ? OR b = ?) AND status = 'accepted'").bind(pid, pid, pid).all()).results.map(r => r.f) : []);
  const view = r => ({ ...publicPlayer(r), friend: friendIds.has(r.id), online: !!r.last && t - r.last < ONLINE_MS, me: r.id === pid });
  const lookingRows = looking.results.filter(r => r.id === pid || friendIds.has(r.id) || r.discoverable !== 0);
  const out = {
    game: game.slug, multiplayer: !!game.multiplayer,
    looking: lookingRows.map(r => ({ ...view(r), note: r.note || '', room: r.room || null, until: r.until, since: r.at })),
    online: online.results.map(view),
    regulars: regulars.results.filter(r => !friendIds.has(r.id)).slice(0, lim).map(r => ({ ...view(r), minutes: Math.round(r.ms / 60000) })),
    friends: [], me: null,
  };
  if (pid) {
    out.friends = (await DB.prepare(`SELECT ${PLAYER_COLS}, (SELECT MAX(last_at) FROM plays WHERE player_id = p.id) AS last,
        (SELECT MAX(last_at) FROM plays WHERE player_id = p.id AND game = ?) AS here
      FROM friends f JOIN players p ON p.id = CASE WHEN f.a = ? THEN f.b ELSE f.a END
      WHERE (f.a = ? OR f.b = ?) AND f.status = 'accepted' ORDER BY here DESC, last DESC LIMIT 100`).bind(game.slug, pid, pid, pid).all()).results
      .map(r => ({ ...view(r), friend: true, plays: !!r.here, playingNow: !!r.here && t - r.here < ONLINE_MS }));
    // Friend state and mutual friends for the strangers on the lists.
    const strangers = [...new Set([...out.looking, ...out.online, ...out.regulars].filter(p => !p.friend && !p.me).map(p => p.id))].slice(0, 60);
    const state = {}, mutual = {};
    if (strangers.length) {
      const q = strangers.map(() => '?').join(',');
      for (const r of (await DB.prepare(`SELECT a, b, requested_by FROM friends WHERE status = 'pending' AND ((a = ? AND b IN (${q})) OR (b = ? AND a IN (${q})))`).bind(pid, ...strangers, pid, ...strangers).all()).results) {
        const other = r.a === pid ? r.b : r.a;
        state[other] = r.requested_by === pid ? 'sent' : 'received';
      }
      if (friendIds.size) {
        const fq = [...friendIds].slice(0, 500);
        for (const r of (await DB.prepare(`SELECT CASE WHEN a IN (${q}) THEN a ELSE b END AS s, COUNT(*) AS n FROM friends WHERE status = 'accepted'
            AND ((a IN (${q}) AND b IN (${fq.map(() => '?').join(',')})) OR (b IN (${q}) AND a IN (${fq.map(() => '?').join(',')}))) GROUP BY s`)
          .bind(...strangers, ...strangers, ...fq, ...strangers, ...fq).all()).results) mutual[r.s] = r.n;
      }
    }
    for (const list of [out.looking, out.online, out.regulars]) for (const p of list) if (!p.friend && !p.me) { p.state = state[p.id] || 'none'; p.mutual = mutual[p.id] || 0; }
    const mine = await DB.prepare('SELECT note, room, until FROM lfg WHERE game = ? AND player_id = ? AND until > ?').bind(game.slug, pid, t).first();
    const dp = await DB.prepare('SELECT discoverable FROM players WHERE id = ?').bind(pid).first();
    out.me = { looking: mine ? { note: mine.note || '', room: mine.room || null, until: mine.until } : null, discoverable: !dp || dp.discoverable !== 0 };
  }
  return out;
}

// "Looking for players": shows on the game's Find players list until it runs out or is cleared.
export async function setLooking(DB, game, pid, b = {}) {
  if (b.off || b.looking === false) {
    await DB.prepare('DELETE FROM lfg WHERE game = ? AND player_id = ?').bind(game.slug, pid).run();
    return { status: 200, ok: true, looking: null };
  }
  const minutes = LFG_MINUTES.includes(Number(b.minutes)) ? Number(b.minutes) : 30;
  const room = b.room == null || b.room === '' ? null : String(b.room);
  if (room && !ROOM_RE.test(room)) return { status: 400, error: 'A room is 1 to 40 letters, numbers, - or _.' };
  const t = now(), note = cleanText(b.note, 80), until = t + minutes * 60000;
  await DB.prepare(`INSERT INTO lfg (game, player_id, note, room, until, at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (game, player_id) DO UPDATE SET note = excluded.note, room = excluded.room, until = excluded.until, at = excluded.at`).bind(game.slug, pid, note, room, until, t).run();
  return { status: 200, ok: true, looking: { note, room, until } };
}

// A match invite from one RookieGamers friend to another, for a game and (optionally) a room the
// game made. It shows in the game (rg.match.invites / onInvite) and on the game page for 30 minutes.
export async function sendInvite(DB, game, pid, b = {}) {
  const to = String(b.player && b.player.id || b.player || b.to || '');
  if (!to || to === pid || !await getPlayer(DB, to)) return { status: 404, error: 'No player here.' };
  if (await friendState(DB, pid, to) !== 'friends') return { status: 403, error: 'You can only invite friends to a match. Add them as a friend first.' };
  const room = b.room == null || b.room === '' ? null : String(b.room);
  if (room && !ROOM_RE.test(room)) return { status: 400, error: 'A room is 1 to 40 letters, numbers, - or _.' };
  const t = now();
  const recent = (await DB.prepare('SELECT COUNT(*) AS n FROM match_invites WHERE from_id = ? AND created_at > ?').bind(pid, t - 10 * 60000).first()).n;
  if (recent >= 30) return { status: 429, error: 'Slow down a little.' };
  const id = newId('mi', 16);
  // One open invite per pair and game: a new one replaces the old.
  await DB.batch([
    DB.prepare("DELETE FROM match_invites WHERE game = ? AND from_id = ? AND to_id = ? AND status = 'open'").bind(game.slug, pid, to),
    DB.prepare("INSERT INTO match_invites (id, game, from_id, to_id, room, text, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)")
      .bind(id, game.slug, pid, to, room, cleanText(b.text, 120), t, t + INVITE_TTL),
  ]);
  return { status: 200, ok: true, invite: { id, to, room, expiresAt: t + INVITE_TTL } };
}

// Open invites to this player. game: only for that game; null: every game (the portal page).
export async function myInvites(DB, pid, game = null) {
  const rows = (await DB.prepare(`SELECT i.id AS invite_id, i.game, i.room, i.text, i.created_at, i.expires_at, ${PLAYER_COLS}, g.title AS game_title FROM match_invites i JOIN players p ON p.id = i.from_id JOIN games g ON g.slug = i.game
    WHERE i.to_id = ? AND i.status = 'open' AND i.expires_at > ?${game ? ' AND i.game = ?' : ''} ORDER BY i.created_at DESC LIMIT 30`).bind(pid, now(), ...(game ? [game] : [])).all()).results;
  return rows.map(r => ({ id: r.invite_id, game: r.game, gameTitle: r.game_title, from: publicPlayer(r), room: r.room || null, text: r.text || '', at: r.created_at, expiresAt: r.expires_at }));
}

// accept or decline. Accepting answers the room to join.
export async function answerInvite(DB, pid, id, action) {
  if (action !== 'accept' && action !== 'decline') return { status: 400, error: 'Answer accept or decline.' };
  const i = await DB.prepare("SELECT * FROM match_invites WHERE id = ? AND to_id = ?").bind(String(id), pid).first();
  if (!i || i.status !== 'open' || i.expires_at < now()) return { status: 404, error: 'That invite ran out.' };
  await DB.prepare('UPDATE match_invites SET status = ? WHERE id = ?').bind(action === 'accept' ? 'accepted' : 'declined', i.id).run();
  return { status: 200, ok: true, game: i.game, room: i.room || null, from: i.from_id, accepted: action === 'accept' };
}

// Invites this player sent, so the game can show "waiting for Bo" and when Bo accepts.
export async function sentInvites(DB, pid, game) {
  return (await DB.prepare(`SELECT i.id, i.to_id, i.room, i.status, i.created_at, i.expires_at, p.name FROM match_invites i JOIN players p ON p.id = i.to_id
    WHERE i.from_id = ? AND i.game = ? AND i.created_at > ? ORDER BY i.created_at DESC LIMIT 30`).bind(pid, game, now() - INVITE_TTL).all()).results
    .map(r => ({ id: r.id, to: { id: r.to_id, name: r.name }, room: r.room || null, status: r.status === 'open' && r.expires_at < now() ? 'expired' : r.status, at: r.created_at }));
}

// Friends with whether each is online and playing this game now (rg.friends.list adds these).
export async function presence(DB, ids, game) {
  if (!ids.length) return {};
  const t = now(), q = ids.map(() => '?').join(',');
  const rows = (await DB.prepare(`SELECT player_id, MAX(last_at) AS last, MAX(CASE WHEN game = ? THEN last_at END) AS here FROM plays WHERE player_id IN (${q}) AND last_at > ? GROUP BY player_id`)
    .bind(game || '', ...ids, t - ONLINE_MS).all()).results;
  return Object.fromEntries(rows.map(r => [r.player_id, { online: true, playingNow: !!r.here && t - r.here < ONLINE_MS }]));
}
