// Steam-style player profiles and friend discovery, shared by every RookieGamers game.
//
// - profileStats: hours played, games, most played, the last two weeks, and what they're playing now.
// - recordEncounters / recentlyPlayedWith: games report who a player just played a match with
//   (rg.friends.met). That feeds "Recently played with" and friend suggestions.
// - suggestFriends: the friend recommendation algorithm (see the comment on it).
// - searchPlayers: find a player by name or id, with friend state.
// Games reach all of it through the SDK (rg.friends.*), so there is one friends list everywhere.

import { now, publicPlayer, getPlayer, coverSrc, sizedSrc, DAY } from './db.js';
import { friendState, gameLevel } from './friends.js';

const ONLINE_MS = 3 * 60 * 1000;
const RECENT_DAYS = 14;
const PLAYER_RE = /^p[a-f0-9]{20}$/;
const pair = (x, y) => (x < y ? [x, y] : [y, x]);
const qs = list => list.map(() => '?').join(',');
const minutes = ms => Math.round((ms || 0) / 60000);

async function friendIds(DB, pid) {
  return (await DB.prepare("SELECT CASE WHEN a = ? THEN b ELSE a END AS f FROM friends WHERE (a = ? OR b = ?) AND status = 'accepted'").bind(pid, pid, pid).all()).results.map(r => r.f);
}

/* ---------- profiles ---------- */

// What a profile shows, Steam style. games: every game played, most hours first.
export async function profileStats(DB, pid) {
  const t = now();
  const rows = (await DB.prepare(`SELECT g.slug, g.title, g.kind, g.cover, g.color, g.score_label, SUM(pl.ms) AS ms, MAX(pl.last_at) AS last,
      SUM(CASE WHEN pl.started_at > ? THEN pl.ms ELSE 0 END) AS recent,
      (SELECT score FROM scores s WHERE s.game = g.slug AND s.month = 'all' AND s.player_id = ?) AS best,
      (SELECT xp FROM game_xp x WHERE x.game = g.slug AND x.player_id = ?) AS gxp
    FROM plays pl JOIN games g ON g.slug = pl.game WHERE pl.player_id = ? GROUP BY g.slug ORDER BY ms DESC`)
    .bind(t - RECENT_DAYS * DAY, pid, pid, pid).all()).results;
  const games = rows.map(r => ({
    slug: r.slug, title: r.title, cover: sizedSrc(coverSrc(r), 320), color: r.color || null, scoreLabel: r.score_label || 'Score',
    minutes: minutes(r.ms), recentMinutes: minutes(r.recent), lastPlayed: r.last || null,
    best: r.best ?? null, gameLevel: r.gxp ? gameLevel(r.gxp).level : null,
  }));
  const live = rows.filter(r => r.last && t - r.last < ONLINE_MS).sort((a, b) => b.last - a.last)[0];
  const [fc, hall, p] = await Promise.all([
    DB.prepare("SELECT COUNT(*) AS n FROM friends WHERE (a = ? OR b = ?) AND status = 'accepted'").bind(pid, pid).first(),
    DB.prepare('SELECT COUNT(*) AS n FROM hall WHERE player_id = ?').bind(pid).first(),
    DB.prepare('SELECT seen_at FROM players WHERE id = ?').bind(pid).first(),
  ]);
  const lastSeen = Math.max(p ? p.seen_at || 0 : 0, ...rows.map(r => r.last || 0));
  return {
    totalMinutes: games.reduce((s, g) => s + g.minutes, 0),
    recentMinutes: games.reduce((s, g) => s + g.recentMinutes, 0),
    gameCount: games.length,
    friendCount: fc.n,
    hallCount: hall.n,
    mostPlayed: games[0] || null,
    recent: games.filter(g => g.recentMinutes > 0).sort((a, b) => b.recentMinutes - a.recentMinutes),
    games,
    online: !!live || (lastSeen > 0 && t - lastSeen < ONLINE_MS),
    nowPlaying: live ? { slug: live.slug, title: live.title } : null,
    lastSeen: lastSeen || null,
  };
}

// Friends both players have.
export async function mutualFriends(DB, me, them, limit = 12) {
  if (!me || !them || me === them) return { count: 0, players: [] };
  const mine = new Set(await friendIds(DB, me));
  const both = (await friendIds(DB, them)).filter(id => mine.has(id));
  if (!both.length) return { count: 0, players: [] };
  const ids = both.slice(0, Math.min(limit, 50));
  const rows = (await DB.prepare(`SELECT * FROM players WHERE id IN (${qs(ids)}) ORDER BY seen_at DESC`).bind(...ids).all()).results;
  return { count: both.length, players: rows.map(publicPlayer) };
}

// Who each player is playing right now (a heartbeat in the last 3 minutes), across all games.
export async function nowPlaying(DB, ids) {
  const out = {};
  if (!ids.length) return out;
  const t = now();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const rows = (await DB.prepare(`SELECT pl.player_id, pl.game, g.title, MAX(pl.last_at) AS last FROM plays pl JOIN games g ON g.slug = pl.game
      WHERE pl.player_id IN (${qs(chunk)}) AND pl.last_at > ? GROUP BY pl.player_id, pl.game`).bind(...chunk, t - ONLINE_MS).all()).results;
    for (const r of rows) if (!out[r.player_id] || out[r.player_id].last < r.last) out[r.player_id] = { slug: r.game, title: r.title, last: r.last };
  }
  for (const k of Object.keys(out)) delete out[k].last;
  return out;
}

// A player's public profile as games get it (rg.friends.profile). Signed in, also the viewer's
// friend state with them and the friends they share.
export async function profileFor(DB, id, viewer = null) {
  const p = PLAYER_RE.test(String(id || '')) ? await getPlayer(DB, id) : null;
  if (!p) return { status: 404, error: 'Unknown player.' };
  const stats = await profileStats(DB, id);
  const out = { status: 200, player: publicPlayer(p), stats, scenespot: await scenespotOf(DB, id), url: '/u/' + p.id };
  if (viewer && viewer !== id) {
    out.state = await friendState(DB, viewer, id);
    out.mutual = await mutualFriends(DB, viewer, id, 6);
  }
  return out;
}

// Public profiles show no linked social accounts except SceneSpot (user rule, 2026-12-21).
export async function scenespotOf(DB, pid) {
  const r = await DB.prepare("SELECT profile FROM identities WHERE player_id = ? AND provider = 'scenespot'").bind(pid).first();
  if (!r) return null;
  let prof = {};
  try { prof = JSON.parse(r.profile || '{}'); } catch { /* keep empty */ }
  const handle = typeof prof.handle === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(prof.handle) ? prof.handle : null;
  return { linked: true, handle };
}

/* ---------- players met in matches ---------- */

// A game reports that `pid` just played a match with these players (rg.friends.met). Only counts
// players who were in this game in the last 6 hours too, so a game can't invent meetings.
export async function recordEncounters(DB, game, pid, ids) {
  const t = now();
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(x => String(x && x.id || x || '')))].filter(id => PLAYER_RE.test(id) && id !== pid).slice(0, 10);
  if (!list.length) return { status: 200, ok: true, recorded: 0 };
  const since = t - 6 * 3600 * 1000;
  const here = new Set((await DB.prepare(`SELECT DISTINCT player_id FROM plays WHERE game = ? AND last_at > ? AND player_id IN (${qs([pid, ...list])})`)
    .bind(game, since, pid, ...list).all()).results.map(r => r.player_id));
  if (!here.has(pid)) return { status: 403, error: 'Play the game first.' };
  const met = list.filter(id => here.has(id));
  if (met.length) await DB.batch(met.map(id => {
    const [a, b] = pair(pid, id);
    // One meeting per pair, game and 10 minutes, however many players report it.
    return DB.prepare(`INSERT INTO encounters (a, b, game, n, at) VALUES (?, ?, ?, 1, ?)
      ON CONFLICT (a, b, game) DO UPDATE SET n = n + CASE WHEN ? - at > 600000 THEN 1 ELSE 0 END, at = ?`).bind(a, b, game, t, t, t);
  }));
  return { status: 200, ok: true, recorded: met.length };
}

// The players `pid` played with most recently, newest first, with the game and friend state.
export async function recentlyPlayedWith(DB, pid, { game = null, limit = 12 } = {}) {
  const rows = (await DB.prepare(`SELECT p.*, e.game, e.n, e.at AS met_at, g.title AS game_title FROM encounters e
      JOIN players p ON p.id = CASE WHEN e.a = ? THEN e.b ELSE e.a END JOIN games g ON g.slug = e.game
    WHERE (e.a = ? OR e.b = ?) ${game ? 'AND e.game = ?' : ''} ORDER BY e.at DESC LIMIT ?`)
    .bind(pid, pid, pid, ...(game ? [game] : []), Math.min(50, Math.max(1, limit | 0) * 2)).all()).results;
  const seen = new Set(), out = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ ...publicPlayer(r), game: { slug: r.game, title: r.game_title }, matches: r.n, metAt: r.met_at });
    if (out.length >= limit) break;
  }
  return addStates(DB, pid, out);
}

/* ---------- friend suggestions ---------- */

// The recommendation algorithm. Candidates come from four places, and each adds to a score:
//   1. Friends of friends: +10 per mutual friend (up to 5).
//   2. Played a match together (rg.friends.met) in the last 60 days: +15, +3 per extra match (up to 4).
//   3. Plays the same games: for each of the player's top 6 games, the other regulars there
//      (30-day playtime). +4 to +10 per shared game, more for games the player plays most and for
//      candidates who put real hours in.
//   4. Joined through the same invite link as the player: +6.
// Then: +4 if they play the game asking (rg.friends.suggest from inside a game), +3 online now,
// +2 active this week. Friends, pending requests, players the player hid and the player
// themselves are left out. Players who turned off "Show me in Find players" only show to players
// they have actually played a match with. Each suggestion says why ("3 mutual friends").
export async function suggestFriends(DB, pid, { game = null, limit = 12 } = {}) {
  const t = now(), lim = Math.min(30, Math.max(1, limit | 0));
  const me = await getPlayer(DB, pid);
  if (!me) return [];
  const friends = await friendIds(DB, pid);
  const skip = new Set([pid, ...friends]);
  for (const r of (await DB.prepare("SELECT CASE WHEN a = ? THEN b ELSE a END AS o FROM friends WHERE (a = ? OR b = ?) AND status = 'pending'").bind(pid, pid, pid).all()).results) skip.add(r.o);
  for (const r of (await DB.prepare('SELECT hidden_id FROM friend_hides WHERE player_id = ?').bind(pid).all()).results) skip.add(r.hidden_id);

  const c = new Map();
  const cand = id => { if (!c.has(id)) c.set(id, { mutual: 0, met: null, shared: [], affinity: 0, invite: false }); return c.get(id); };

  // 1. Friends of friends.
  if (friends.length) {
    const fs = friends.slice(0, 200), fset = new Set(fs);
    const edges = (await DB.prepare(`SELECT a, b FROM friends WHERE status = 'accepted' AND (a IN (${qs(fs)}) OR b IN (${qs(fs)})) LIMIT 5000`).bind(...fs, ...fs).all()).results;
    for (const e of edges) {
      for (const [f, o] of [[e.a, e.b], [e.b, e.a]]) if (fset.has(f) && !skip.has(o)) cand(o).mutual++;
    }
  }
  // 2. Played together.
  for (const r of (await DB.prepare(`SELECT CASE WHEN e.a = ? THEN e.b ELSE e.a END AS o, SUM(e.n) AS n, MAX(e.at) AS at,
      (SELECT title FROM games WHERE slug = e.game) AS title FROM encounters e WHERE (e.a = ? OR e.b = ?) AND e.at > ? GROUP BY o ORDER BY at DESC LIMIT 100`)
    .bind(pid, pid, pid, t - 60 * DAY).all()).results) if (!skip.has(r.o)) cand(r.o).met = { n: r.n, title: r.title };
  // 3. Same games.
  const mine = (await DB.prepare(`SELECT pl.game, g.title, SUM(pl.ms) AS ms FROM plays pl JOIN games g ON g.slug = pl.game
    WHERE pl.player_id = ? AND pl.started_at > ? GROUP BY pl.game ORDER BY ms DESC LIMIT 6`).bind(pid, t - 90 * DAY).all()).results;
  const myTotal = mine.reduce((s, g) => s + g.ms, 0) || 1;
  for (const g of mine) {
    const share = g.ms / myTotal;
    const regs = (await DB.prepare(`SELECT pl.player_id AS o, SUM(pl.ms) AS ms FROM plays pl JOIN players p ON p.id = pl.player_id
      WHERE pl.game = ? AND pl.started_at > ? AND pl.player_id IS NOT NULL AND p.discoverable = 1 GROUP BY pl.player_id HAVING SUM(pl.ms) >= 300000 ORDER BY ms DESC LIMIT 40`)
      .bind(g.game, t - 30 * DAY).all()).results;
    for (const r of regs) {
      if (skip.has(r.o)) continue;
      const x = cand(r.o);
      x.shared.push(g.title);
      x.affinity += 4 + Math.round(3 * share) + Math.min(3, Math.floor(Math.log2(1 + r.ms / 1800000)));
    }
  }
  // 4. Same invite link.
  if (me.referred_by) {
    for (const r of (await DB.prepare('SELECT id FROM players WHERE referred_by = ? AND id != ? ORDER BY created_at DESC LIMIT 40').bind(me.referred_by, pid).all()).results) {
      if (!skip.has(r.id)) cand(r.id).invite = true;
    }
    if (!skip.has(me.referred_by)) cand(me.referred_by).invite = true;
  }
  if (!c.size) return [];

  // Profiles, privacy, and live signals for the candidates.
  const ids = [...c.keys()].slice(0, 400);
  const rows = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    rows.push(...(await DB.prepare(`SELECT * FROM players WHERE id IN (${qs(chunk)})`).bind(...chunk).all()).results);
  }
  const live = await nowPlaying(DB, rows.map(r => r.id));
  const inGame = new Set();
  if (game) for (let i = 0; i < rows.length; i += 90) {
    const chunk = rows.slice(i, i + 90).map(r => r.id);
    for (const r of (await DB.prepare(`SELECT DISTINCT player_id FROM plays WHERE game = ? AND player_id IN (${qs(chunk)})`).bind(game, ...chunk).all()).results) inGame.add(r.player_id);
  }

  const scored = [];
  for (const p of rows) {
    const x = c.get(p.id);
    if (p.discoverable === 0 && !x.met) continue;
    let score = Math.min(5, x.mutual) * 10 + x.affinity;
    const reasons = [];
    if (x.met) { score += 15 + Math.min(4, x.met.n - 1) * 3; reasons.push(x.met.n > 1 ? `Played ${x.met.n} matches of ${x.met.title} with you` : `Played ${x.met.title} with you`); }
    if (x.mutual) reasons.push(`${x.mutual} mutual friend${x.mutual === 1 ? '' : 's'}`);
    if (x.shared.length) reasons.push(x.shared.length === 1 ? `Also plays ${x.shared[0]}` : `Plays ${x.shared.slice(0, 2).join(' and ')} like you`);
    if (x.invite) { score += 6; reasons.push(p.id === me.referred_by ? 'Invited you to RookieGamers' : 'Joined through the same invite'); }
    if (inGame.has(p.id)) score += 4;
    if (live[p.id]) { score += 3; reasons.push(`Playing ${live[p.id].title} now`); }
    else if (t - (p.seen_at || 0) < 7 * DAY) score += 2;
    if (score <= 2) continue;
    scored.push({ ...publicPlayer(p), state: 'none', mutual: x.mutual, reasons, online: !!live[p.id], nowPlaying: live[p.id] || null, score });
  }
  scored.sort((a, b) => b.score - a.score || b.level - a.level);
  return scored.slice(0, lim).map(({ score, ...s }) => s);
}

// "Not interested": the player stops being suggested.
export async function hideSuggestion(DB, pid, them) {
  them = String(them && them.id || them || '');
  if (!PLAYER_RE.test(them) || them === pid) return { status: 400, error: 'Unknown player.' };
  await DB.prepare('INSERT OR REPLACE INTO friend_hides (player_id, hidden_id, at) VALUES (?, ?, ?)').bind(pid, them, now()).run();
  return { status: 200, ok: true };
}

/* ---------- search ---------- */

// Find players by name (prefix, 2+ letters) or by player id / profile link. Players who turned off
// "Show me in Find players" only show to their friends, or by exact id.
export async function searchPlayers(DB, pid, q, { limit = 20 } = {}) {
  q = String(q || '').trim();
  const ref = (q.match(/p[a-f0-9]{20}/) || [])[0];
  let rows;
  if (ref) rows = (await DB.prepare('SELECT * FROM players WHERE id = ?').bind(ref).all()).results;
  else {
    if (q.length < 2) return [];
    const like = q.slice(0, 18).replace(/[\\%_]/g, ch => '\\' + ch) + '%';
    const fr = pid ? await friendIds(DB, pid) : [];
    rows = (await DB.prepare(`SELECT * FROM players WHERE name LIKE ? ESCAPE '\\' AND (discoverable = 1${fr.length ? ` OR id IN (${qs(fr.slice(0, 90))})` : ''})
      ORDER BY seen_at DESC LIMIT ?`).bind(like, ...fr.slice(0, 90), Math.min(40, limit)).all()).results;
  }
  rows = rows.filter(r => r.id !== pid);
  const live = await nowPlaying(DB, rows.map(r => r.id));
  return addStates(DB, pid, rows.map(r => ({ ...publicPlayer(r), online: !!live[r.id], nowPlaying: live[r.id] || null })));
}

// Adds each player's friend state with `pid` ('none' | 'friends' | 'sent' | 'received').
async function addStates(DB, pid, list) {
  if (!pid || !list.length) return list;
  const ids = list.map(p => p.id).slice(0, 90);
  const st = {};
  for (const r of (await DB.prepare(`SELECT a, b, status, requested_by FROM friends WHERE (a = ? AND b IN (${qs(ids)})) OR (b = ? AND a IN (${qs(ids)}))`).bind(pid, ...ids, pid, ...ids).all()).results) {
    st[r.a === pid ? r.b : r.a] = r.status === 'accepted' ? 'friends' : r.requested_by === pid ? 'sent' : 'received';
  }
  return list.map(p => ({ ...p, state: st[p.id] || 'none' }));
}

/* ---------- the friends hub (/friends) ---------- */

// Requests the player sent that are still waiting.
export async function sentRequests(DB, pid) {
  const rows = (await DB.prepare(`SELECT p.*, f.at AS asked_at FROM friends f JOIN players p ON p.id = CASE WHEN f.a = ? THEN f.b ELSE f.a END
    WHERE (f.a = ? OR f.b = ?) AND f.status = 'pending' AND f.requested_by = ? ORDER BY f.at DESC LIMIT 100`).bind(pid, pid, pid, pid).all()).results;
  return rows.map(r => ({ ...publicPlayer(r), askedAt: r.asked_at }));
}

// Friends with presence, grouped Steam style: in a game now, online on the site, offline (last seen).
export async function friendsPresence(DB, pid) {
  const t = now();
  const rows = (await DB.prepare(`SELECT p.*, f.at AS since, (SELECT MAX(last_at) FROM plays WHERE player_id = p.id) AS last_play
    FROM friends f JOIN players p ON p.id = CASE WHEN f.a = ? THEN f.b ELSE f.a END
    WHERE (f.a = ? OR f.b = ?) AND f.status = 'accepted' ORDER BY p.seen_at DESC LIMIT 500`).bind(pid, pid, pid).all()).results;
  const live = await nowPlaying(DB, rows.map(r => r.id));
  const out = { inGame: [], online: [], offline: [], count: rows.length };
  for (const r of rows) {
    const lastSeen = Math.max(r.seen_at || 0, r.last_play || 0);
    const f = { ...publicPlayer(r), since: r.since, lastSeen, nowPlaying: live[r.id] || null, online: !!live[r.id] || t - lastSeen < ONLINE_MS };
    (f.nowPlaying ? out.inGame : f.online ? out.online : out.offline).push(f);
  }
  out.offline.sort((a, b) => b.lastSeen - a.lastSeen);
  return out;
}

// What friends did lately (default 7 days), newest first: games played (with time), Hall of Fame
// titles, ratings, and new friendships. Each item: { at, kind, player, game?, text }.
export async function friendActivity(DB, pid, { days = 7, limit = 40 } = {}) {
  const fs = (await friendIds(DB, pid)).slice(0, 200);
  if (!fs.length) return [];
  const since = now() - days * DAY, ph = qs(fs);
  const [plays, titles, reviews, newFriends, people] = await Promise.all([
    DB.prepare(`SELECT pl.player_id, pl.game, g.title, SUM(pl.ms) AS ms, MAX(pl.last_at) AS at FROM plays pl JOIN games g ON g.slug = pl.game
      WHERE pl.player_id IN (${ph}) AND pl.last_at > ? GROUP BY pl.player_id, pl.game HAVING SUM(pl.ms) >= 120000 ORDER BY at DESC LIMIT 80`).bind(...fs, since).all(),
    DB.prepare(`SELECT player_id, title, game, at FROM titles WHERE player_id IN (${ph}) AND at > ? ORDER BY at DESC LIMIT 30`).bind(...fs, since).all(),
    DB.prepare(`SELECT r.player_id, r.game, r.score, r.updated_at AS at, g.title FROM reviews r JOIN games g ON g.slug = r.game
      WHERE r.player_id IN (${ph}) AND r.hidden_at IS NULL AND r.updated_at > ? ORDER BY r.updated_at DESC LIMIT 30`).bind(...fs, since).all(),
    DB.prepare(`SELECT a, b, at FROM friends WHERE status = 'accepted' AND at > ? AND (a IN (${ph}) OR b IN (${ph})) ORDER BY at DESC LIMIT 30`).bind(since, ...fs, ...fs).all(),
    DB.prepare(`SELECT * FROM players WHERE id IN (${ph})`).bind(...fs).all(),
  ]);
  const who = Object.fromEntries(people.results.map(p => [p.id, publicPlayer(p)]));
  const items = [];
  for (const r of plays.results) items.push({ at: r.at, kind: 'played', player: who[r.player_id], game: { slug: r.game, title: r.title }, minutes: minutes(r.ms) });
  for (const r of titles.results) items.push({ at: r.at, kind: 'title', player: who[r.player_id], title: r.title, game: r.game ? { slug: r.game } : null });
  for (const r of reviews.results) items.push({ at: r.at, kind: 'rated', player: who[r.player_id], game: { slug: r.game, title: r.title }, score: r.score });
  // A friendship between two of my friends shows once; with a stranger, it introduces them.
  const fset = new Set(fs), seen = new Set();
  const others = new Set(newFriends.results.flatMap(r => [r.a, r.b]).filter(id => !fset.has(id) && id !== pid));
  if (others.size) {
    const ids = [...others].slice(0, 90);
    for (const p of (await DB.prepare(`SELECT * FROM players WHERE id IN (${qs(ids)})`).bind(...ids).all()).results) who[p.id] = publicPlayer(p);
  }
  for (const r of newFriends.results) {
    if (r.a === pid || r.b === pid) continue;
    const [x, y] = fset.has(r.a) ? [r.a, r.b] : [r.b, r.a];
    const key = [x, y].sort().join();
    if (seen.has(key) || !who[x] || !who[y]) continue;
    seen.add(key);
    items.push({ at: r.at, kind: 'friended', player: who[x], other: who[y] });
  }
  return items.filter(i => i.player).sort((a, b) => b.at - a.at).slice(0, limit);
}

// Pending friend requests waiting on the player (the nav badge).
export async function requestCount(DB, pid) {
  return (await DB.prepare("SELECT COUNT(*) AS n FROM friends WHERE (a = ? OR b = ?) AND status = 'pending' AND requested_by != ?").bind(pid, pid, pid).first()).n;
}
