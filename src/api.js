import { now, getGame, playableGame, getPlayer, publicPlayer, gameView, monthKey, sha256, cleanText } from './db.js';
import { sessionPlayer, signOut, emailStart, providers } from './auth.js';
import { signToken, verifyToken, TOKEN_TTL } from './tokens.js';
import { gameEvent, submitScore, topScores, rankOf, fame, playNext, frontPage, sealIfDue } from './play.js';
import * as dev from './dev.js';
import { createShare } from './growth.js';
import { deleteAccount } from './account.js';
import { SHOWN, EARN, iconURI, ownedIcons, claimEarned, buyIcon, equipIcon, pickIcon, canPick } from './icons.js';
import { listSaves, writeSave } from './saves.js';
import { listFriends, friendAction, incomingRequests, getGameXp, addGameXp } from './friends.js';
import * as social from './social.js';
import { FRAMES, FRAME_EARN, ownedFrames, claimFrames, buyFrame, equipFrame } from './frames.js';
import { moneyV1, moneyDev } from './money-api.js';
import * as money from './money.js';
import * as cm from './community.js';

// Admins (ADMIN_PLAYERS) can hide any comment or review. Same check as src/admin.js.
const adminId = (env, pid) => !!pid && String(env.ADMIN_PLAYERS || '').split(',').map(s => s.trim()).filter(Boolean).includes(pid);
const gameArg = (method, url, b) => String(method === 'GET' ? url.searchParams.get('game') || '' : b.game || '');

export const json = (data, status = 200, extra = {}) => {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  if (extra['set-cookie']) { h.delete('set-cookie'); for (const c of [].concat(extra['set-cookie'])) if (c) h.append('set-cookie', c); }
  return new Response(JSON.stringify(data), { status, headers: h });
};
export async function readJSON(req) { try { return await req.json(); } catch { return {}; } }

/* ---------- /api/v1: what the SDK calls, from any game origin ---------- */

// The SDK API authenticates with Bearer tokens, never cookies, so it's safe to open to any origin.
export const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '86400' };
export const cjson = (data, status = 200, extra = {}) => { if (data && 'status' in data) { const { status: _, ...rest } = data; data = rest; } return json(data, status, { ...CORS, ...extra }); };

export async function bearerPlayer(DB, env, req, game) {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get('authorization') || '');
  if (!m || m[1].startsWith('rgs_') || m[1].startsWith('rgk_')) return null;
  const c = await verifyToken(DB, env, m[1], { aud: game });
  // Ad and purchase receipts are signed with the same keys but are never player tokens.
  return c && !c.use ? c.sub : null;
}

// The social accounts a player linked, for games built on them (games.social_accounts):
// { x: { id, handle }, ... }. Ids and handles only: never email, tokens or anything else stored.
const NOT_SOCIAL = new Set(['email', 'review']);
export async function socialFor(DB, pid) {
  const rows = (await DB.prepare('SELECT provider, subject, profile FROM identities WHERE player_id = ? ORDER BY created_at').bind(pid).all()).results;
  const out = {};
  for (const r of rows) {
    if (NOT_SOCIAL.has(r.provider) || out[r.provider]) continue;
    let handle = null;
    try { const h = JSON.parse(r.profile || '{}').handle; if (typeof h === 'string' && h && !h.includes('@')) handle = h.slice(0, 100); } catch { /* bad profile */ }
    out[r.provider] = { id: String(r.subject), handle };
  }
  return out;
}

// Mint a player token for a game. Called from the portal itself (same origin, session cookie).
export async function mintFor(DB, env, pid, slug) {
  const [p, g] = await Promise.all([getPlayer(DB, pid), getGame(DB, slug)]);
  if (!p) return null;
  const user = { ...publicPlayer(p), gems: p.gems };
  const claims = { sub: pid, aud: slug, name: p.name };
  if (g && g.social_accounts) user.social = claims.social = await socialFor(DB, pid);
  const token = await signToken(DB, env, claims);
  return { token, exp: Math.floor(now() / 1000) + TOKEN_TTL, user };
}

export async function apiV1(req, env, DB, url, ctx = null) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const path = url.pathname.slice('/api/v1'.length), method = req.method;

  // Token for the framed game. Same-origin only: the SDK never calls this, the portal page does.
  if (path === '/token' && method === 'POST') {
    const site = req.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin') return json({ error: 'Not allowed.' }, 403);
    const g = await getGame(DB, String((await readJSON(req)).game || ''));
    if (!g) return json({ error: 'Unknown game.' }, 404);
    const pid = await sessionPlayer(DB, req);
    return json(pid ? await mintFor(DB, env, pid, g.slug) : { token: null, user: null });
  }

  // Every player on the portal, for a game built on players' accounts (Buy Your Friends'
  // Rookie Gamers Island, where every account is a friend you can buy). Server to server, with
  // the game's rgs_ key. Public profile fields only (id, name, avatar, level), never email or
  // linked accounts. Paged by id: ?after=<last id>&limit=<1-1000>; next is null on the last page.
  const pm = path.match(/^\/games\/([a-z0-9-]{1,32})\/players$/);
  if (pm && method === 'GET') {
    const g = await getGame(DB, pm[1]);
    const auth = req.headers.get('authorization') || '';
    if (!g || !/^Bearer rgs_/.test(auth) || !g.key_hash || await sha256(auth.slice(7).trim()) !== g.key_hash) return cjson({ error: 'Send the game\'s server key.' }, 401);
    if (!g.social_accounts) return cjson({ error: 'Only games built on players\' accounts can list players.' }, 403);
    const after = String(url.searchParams.get('after') || '');
    const limit = Math.min(1000, Math.max(1, Math.floor(Number(url.searchParams.get('limit'))) || 500));
    const rows = (await DB.prepare('SELECT * FROM players WHERE id > ? ORDER BY id LIMIT ?').bind(after, limit).all()).results;
    const players = rows.map(p => { const v = publicPlayer(p); return { id: v.id, name: v.name, avatar: v.avatar, level: v.level }; });
    return cjson({ players, next: rows.length === limit ? rows[rows.length - 1].id : null });
  }
  // Twitch profile pictures for a game built on players' accounts (Buy Your Friends' Twitch
  // Island): ?ids=1,2,3 (up to 100). Server to server with the game's rgs_ key; public fields only.
  const tm = path.match(/^\/games\/([a-z0-9-]{1,32})\/twitch-users$/);
  if (tm && method === 'GET') {
    const g = await getGame(DB, tm[1]);
    const auth = req.headers.get('authorization') || '';
    if (!g || !/^Bearer rgs_/.test(auth) || !g.key_hash || await sha256(auth.slice(7).trim()) !== g.key_hash) return cjson({ error: 'Send the game\'s server key.' }, 401);
    if (!g.social_accounts) return cjson({ error: 'Only games built on players\' accounts can look up Twitch users.' }, 403);
    const ids = String(url.searchParams.get('ids') || '').split(',').map(s => s.trim()).filter(Boolean);
    try {
      // Loaded here, not at the top: twitch-bot.js pulls in the admin pages.
      const { twitchProfiles } = await import('./twitch-bot.js');
      return cjson({ users: await twitchProfiles(env, ids) });
    } catch {
      return cjson({ error: 'Twitch didn\'t answer. Try again later.' }, 502);
    }
  }
  if (path.startsWith('/games/') && method === 'GET') {
    const g = await playableGame(DB, path.slice(7));
    return g ? cjson({ game: gameView(g) }) : cjson({ error: 'Unknown game.' }, 404);
  }
  if (path === '/games' && method === 'GET') return cjson({ games: await frontPage(DB, ctx) }, 200, { 'cache-control': 'public, max-age=60' });

  if (path === '/events' && method === 'POST') {
    const b = await readJSON(req);
    const g = await getGame(DB, String(b.game || ''));
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const pid = await bearerPlayer(DB, env, req, g.slug);
    const r = await gameEvent(DB, g, { type: String(b.type || ''), play: b.play, ref: b.ref, playerId: pid });
    return cjson(r, r.error ? 400 : 200);
  }

  if (path === '/scores' && method === 'POST') {
    const b = await readJSON(req);
    const g = await getGame(DB, String(b.game || ''));
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const auth = req.headers.get('authorization') || '';
    // A game's server, with its secret key, reporting for a player.
    if (/^Bearer rgs_/.test(auth)) {
      if (!g.key_hash || await sha256(auth.slice(7).trim()) !== g.key_hash) return cjson({ error: 'Wrong server key.' }, 401);
      const pid = String(b.player || '');
      if (!await getPlayer(DB, pid)) return cjson({ error: 'Unknown player.' }, 404);
      const r = await submitScore(DB, g, pid, b.score, { trusted: true });
      return cjson(r, r.status);
    }
    const pid = await bearerPlayer(DB, env, req, g.slug);
    if (!pid) return cjson({ error: 'Sign in to save scores.', signin: true }, 401);
    const r = await submitScore(DB, g, pid, b.score, { trusted: false });
    return cjson(r, r.status);
  }

  let m;
  if ((m = path.match(/^\/scores\/([a-z0-9-]{1,32})(\/me)?$/)) && method === 'GET') {
    const g = await getGame(DB, m[1]);
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const board = url.searchParams.get('board') === 'alltime' ? 'all' : (/^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : monthKey());
    if (m[2]) {
      const pid = await bearerPlayer(DB, env, req, g.slug);
      if (!pid) return cjson({ error: 'Sign in first.', signin: true }, 401);
      const row = await DB.prepare('SELECT score FROM scores WHERE game = ? AND month = ? AND player_id = ?').bind(g.slug, board, pid).first();
      return cjson({ rank: row ? await rankOf(DB, g, board, pid) : null, score: row ? row.score : null });
    }
    let only = null;
    if (url.searchParams.get('friends') === '1') {
      const pid = await bearerPlayer(DB, env, req, g.slug);
      if (!pid) return cjson({ error: 'Sign in to see your friends\' scores.', signin: true }, 401);
      only = [pid, ...(await listFriends(DB, pid)).map(f => f.id)];
    }
    return cjson({ board: board === 'all' ? 'alltime' : 'monthly', month: board === 'all' ? null : board, label: g.score_label, friends: !!only, rows: await topScores(DB, g, board, Number(url.searchParams.get('limit')) || 10, only, ctx) }, 200, only ? {} : { 'cache-control': 'public, max-age=30' });
  }

  if (path === '/fame' && method === 'GET') {
    await sealIfDue(DB);
    const slug = url.searchParams.get('game');
    return cjson({ rows: await fame(DB, { game: slug && /^[a-z0-9-]{1,32}$/.test(slug) ? slug : null }) });
  }

  if (path === '/promo' && method === 'GET') {
    const slug = String(url.searchParams.get('game') || '');
    const pid = slug ? await bearerPlayer(DB, env, req, slug) : null;
    return cjson({ game: await playNext(DB, slug, pid, Math.random, ctx) });
  }

  // A share link. With a player token it credits the player; without one it's the plain game link.
  if (path === '/shares' && method === 'POST') {
    const b = await readJSON(req);
    const g = await playableGame(DB, String(b.game || ''));
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const pid = await bearerPlayer(DB, env, req, g.slug);
    const r = await createShare(DB, dev.siteURL(env), g, pid, b);
    return cjson(r, r.status || 200);
  }

  // Friends, for the game the token is for: each friend's public profile and whether they play it.
  if (path === '/friends' && (method === 'GET' || method === 'POST')) {
    const b = method === 'POST' ? await readJSON(req) : {};
    const g = await getGame(DB, String(method === 'GET' ? url.searchParams.get('game') || '' : b.game || ''));
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const pid = await bearerPlayer(DB, env, req, g.slug);
    if (!pid) return cjson({ error: 'Sign in to see your friends.', signin: true }, 401);
    if (method === 'GET') {
      const friends = await listFriends(DB, pid, g.slug);
      const live = await cm.presence(DB, friends.map(f => f.id), g.slug);
      const playing = await social.nowPlaying(DB, friends.map(f => f.id));
      return cjson({ friends: friends.map(f => ({ ...f, online: !!live[f.id], playingNow: !!(live[f.id] && live[f.id].playingNow), nowPlaying: playing[f.id] || null })), requests: await incomingRequests(DB, pid) });
    }
    const r = await friendAction(DB, pid, String(b.player || ''), String(b.action || 'add'));
    return cjson(r, r.status);
  }

  // Friend discovery (src/social.js): suggestions, search, players met in matches, hiding a suggestion.
  if (['/friends/suggest', '/friends/search', '/friends/recent', '/friends/met', '/friends/hide'].includes(path) && (method === 'GET' || method === 'POST')) {
    const b = method === 'POST' ? await readJSON(req) : {};
    const g = await getGame(DB, gameArg(method, url, b));
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const pid = await bearerPlayer(DB, env, req, g.slug);
    const limit = Number(url.searchParams.get('limit')) || 12;
    if (path === '/friends/search' && method === 'GET') return cjson({ players: await social.searchPlayers(DB, pid, url.searchParams.get('q'), { limit }) });
    if (!pid) return cjson({ error: 'Sign in first.', signin: true }, 401);
    let r;
    if (path === '/friends/suggest' && method === 'GET') r = { status: 200, suggestions: await social.suggestFriends(DB, pid, { game: g.slug, limit }) };
    else if (path === '/friends/recent' && method === 'GET') r = { status: 200, players: await social.recentlyPlayedWith(DB, pid, { game: url.searchParams.get('all') ? null : g.slug, limit }) };
    else if (path === '/friends/met' && method === 'POST') r = await social.recordEncounters(DB, g.slug, pid, b.players);
    else if (path === '/friends/hide' && method === 'POST') r = await social.hideSuggestion(DB, pid, b.player);
    else r = { status: 404, error: 'Not found' };
    return cjson(r, r.status || 200);
  }

  // The game's own level for this player (rg.level).
  if (path === '/level' && (method === 'GET' || method === 'POST')) {
    const b = method === 'POST' ? await readJSON(req) : {};
    const g = await getGame(DB, String(method === 'GET' ? url.searchParams.get('game') || '' : b.game || ''));
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const pid = await bearerPlayer(DB, env, req, g.slug);
    if (!pid) return cjson({ error: 'Sign in to earn levels.', signin: true }, 401);
    if (method === 'GET') return cjson(await getGameXp(DB, g.slug, pid));
    const r = await addGameXp(DB, g.slug, pid, b.xp);
    return cjson(r, r.status);
  }

  // Cloud saves. The player token is scoped to one game, so a game only ever sees its own saves.
  if (path === '/saves' && (method === 'GET' || method === 'POST')) {
    const b = method === 'POST' ? await readJSON(req) : {};
    const g = await getGame(DB, String(method === 'GET' ? url.searchParams.get('game') || '' : b.game || ''));
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const pid = await bearerPlayer(DB, env, req, g.slug);
    if (!pid) return cjson({ error: 'Sign in to use cloud saves.', signin: true }, 401);
    if (method === 'GET') return cjson({ saves: await listSaves(DB, g.slug, pid) });
    const r = await writeSave(DB, g.slug, pid, { key: b.key, value: b.value, base: b.base });
    return cjson(r, r.status);
  }

  // Community: the Rookie Score, comments, bug reports and feedback, Find players and match invites.
  if (['/reviews', '/comments', '/feedback', '/players', '/looking', '/match', '/match/answer'].includes(path) && (method === 'GET' || method === 'POST')) {
    const b = method === 'POST' ? await readJSON(req) : {};
    const g = await playableGame(DB, gameArg(method, url, b));
    if (!g) return cjson({ error: 'Unknown game.' }, 404);
    const pid = await bearerPlayer(DB, env, req, g.slug);
    if (method === 'GET' && path === '/reviews') return cjson({ summary: await cm.reviewSummary(DB, g.slug), reviews: await cm.listReviews(DB, g.slug, { limit: Number(url.searchParams.get('limit')) || 20, offset: Number(url.searchParams.get('offset')) || 0 }), mine: pid ? await cm.myReview(DB, g.slug, pid) : null });
    if (method === 'GET' && path === '/comments') return cjson({ comments: await cm.listComments(DB, g.slug, { before: url.searchParams.get('before') }) });
    if (method === 'GET' && path === '/players') return cjson(await cm.discover(DB, g, pid, {}, ctx), 200, pid ? {} : { 'cache-control': 'public, max-age=30' });
    if (!pid) return cjson({ error: 'Sign in first.', signin: true }, 401);
    let r;
    if (path === '/reviews') r = await cm.saveReview(DB, g, pid, b);
    else if (path === '/comments') r = await cm.addComment(DB, g, pid, b);
    else if (path === '/feedback') r = method === 'GET' ? { status: 200, reports: await cm.myFeedback(DB, g.slug, pid) } : await cm.sendFeedback(DB, g, pid, b);
    else if (path === '/looking' && method === 'POST') r = await cm.setLooking(DB, g, pid, b);
    else if (path === '/match') r = method === 'GET' ? { status: 200, invites: await cm.myInvites(DB, pid, g.slug), sent: await cm.sentInvites(DB, pid, g.slug) } : await cm.sendInvite(DB, g, pid, b);
    else if (path === '/match/answer' && method === 'POST') r = await cm.answerInvite(DB, pid, b.id, b.action);
    else r = { status: 404, error: 'Not found' };
    return cjson(r, r.status || 200);
  }

  // A player's public profile. ?profile=1 adds Steam-style stats; with ?game= and the player's
  // token, also friend state and mutual friends (rg.friends.profile).
  if ((m = path.match(/^\/players\/(p[a-f0-9]{20})$/)) && method === 'GET') {
    if (url.searchParams.get('profile')) {
      const slug = url.searchParams.get('game') || '';
      const viewer = slug && await getGame(DB, slug) ? await bearerPlayer(DB, env, req, slug) : null;
      const r = await social.profileFor(DB, m[1], viewer);
      return cjson(r, r.status);
    }
    const p = await getPlayer(DB, m[1]);
    return p ? cjson({ player: publicPlayer(p) }) : cjson({ error: 'Unknown player.' }, 404);
  }

  // Ads and the store.
  if (path.startsWith('/ads/') || path.startsWith('/store/')) {
    const r = await moneyV1(req, env, DB, url, path);
    if (r) return r;
  }
  return cjson({ error: 'Not found' }, 404);
}

/* ---------- /api: the portal's own pages (same origin, session cookie) ---------- */

export async function apiPortal(req, env, DB, url, ctx = null) {
  const path = url.pathname, method = req.method;
  // Browsers only send JSON cross-site after a CORS preflight we never grant, so this blocks CSRF.
  if (method !== 'GET' && !(req.headers.get('content-type') || '').includes('application/json')) return json({ error: 'Send JSON.' }, 415);
  const pid = await sessionPlayer(DB, req);

  if (path === '/api/me' && method === 'GET') {
    const p = pid && await getPlayer(DB, pid);
    return json({ me: p ? { ...publicPlayer(p), gems: p.gems, email: p.email, developer: await dev.isDeveloper(DB, pid) } : null, providers: providers(env) });
  }
  // The portal's own share button and the share sheet for framed games.
  if (path === '/api/share' && method === 'POST') {
    const b = await readJSON(req);
    const g = await playableGame(DB, String(b.game || ''));
    if (!g) return json({ error: 'Unknown game.' }, 404);
    const r = await createShare(DB, dev.siteURL(env), g, pid, b);
    return json(r, r.status || 200);
  }
  if (path === '/api/auth/email' && method === 'POST') {
    const r = await emailStart(DB, env, req, await readJSON(req));
    return json(r, r.status);
  }
  if (path === '/api/auth/signout' && method === 'POST') return json({ ok: true }, 200, { 'set-cookie': await signOut(DB, req) });

  // Community on the game page. Reading is open to everyone; writing needs a session.
  let cmm;
  if ((cmm = path.match(/^\/api\/games\/([a-z0-9-]{1,32})\/(reviews|comments|players|review|feedback|looking|invites|reviews\/(p[a-f0-9]{20})\/hide)$/))) {
    const g = await playableGame(DB, cmm[1]);
    if (!g) return json({ error: 'Unknown game.' }, 404);
    const what = cmm[2];
    if (method === 'GET' && what === 'reviews') return json({ summary: await cm.reviewSummary(DB, g.slug), reviews: await cm.listReviews(DB, g.slug, { offset: Number(url.searchParams.get('offset')) || 0 }) });
    if (method === 'GET' && what === 'comments') return json({ comments: await cm.listComments(DB, g.slug, { before: url.searchParams.get('before') }) });
    if (method === 'GET' && what === 'players') return json({ ...(await cm.discover(DB, g, pid, {}, ctx)), invites: pid ? await cm.myInvites(DB, pid, g.slug) : [] });
    if (!pid) return json({ error: 'Sign in first.', signin: true }, 401);
    const b = method === 'POST' ? await readJSON(req) : {};
    let r;
    if (what === 'review' && method === 'POST') r = await cm.saveReview(DB, g, pid, b);
    else if (cmm[3] && method === 'POST') r = await cm.hideReview(DB, g, cmm[3], pid, { admin: adminId(env, pid), hidden: b.hidden !== false });
    else if (what === 'comments' && method === 'POST') r = await cm.addComment(DB, g, pid, b);
    else if (what === 'feedback') r = method === 'GET' ? { status: 200, reports: await cm.myFeedback(DB, g.slug, pid) } : await cm.sendFeedback(DB, g, pid, b);
    else if (what === 'looking' && method === 'POST') r = await cm.setLooking(DB, g, pid, b);
    else if (what === 'invites' && method === 'POST') r = await cm.sendInvite(DB, g, pid, b);
    else r = { status: 404, error: 'Not found' };
    return json(r, r.status || 200);
  }
  if (!pid) return json({ error: 'Sign in first.', signin: true }, 401);
  if ((cmm = path.match(/^\/api\/comments\/(c[a-f0-9]{16})\/remove$/)) && method === 'POST') {
    const r = await cm.removeComment(DB, cmm[1], pid, { admin: adminId(env, pid) });
    return json(r, r.status);
  }
  if (path === '/api/invites' && method === 'GET') return json({ invites: await cm.myInvites(DB, pid) });
  if ((cmm = path.match(/^\/api\/invites\/(mi[a-f0-9]{16})$/)) && method === 'POST') {
    const r = await cm.answerInvite(DB, pid, cmm[1], (await readJSON(req)).action);
    return json(r, r.status);
  }

  // The Diamond Shop: platform icons bought with gems, or earned by milestones.
  if (path === '/api/shop' && method === 'GET') {
    const p = await getPlayer(DB, pid);
    await claimEarned(DB, p);
    const owned = await ownedIcons(DB, pid);
    const pickable = canPick(p, owned);
    await claimFrames(DB, p);
    const frames = await ownedFrames(DB, pid);
    return json({ gems: p.gems, equipped: p.icon || null, frame: p.frame || null,
      frames: FRAMES.map(f => ({ id: f.id, name: f.name, price: f.price || null, earn: f.earn ? FRAME_EARN[f.earn] : null, owned: !!frames[f.id] })), icons: SHOWN.map(i => ({ id: i.id, name: i.name, price: i.price || null, earn: i.earn ? EARN[i.earn] : null, owned: !!owned[i.id], pickable: !!(i.pick && pickable[i.pick]), image: iconURI(i) })) });
  }
  if (path === '/api/shop/pick' && method === 'POST') {
    const r = await pickIcon(DB, await getPlayer(DB, pid), String((await readJSON(req)).icon || ''));
    return json(r, r.status);
  }
  if (path === '/api/shop/buy' && method === 'POST') {
    const b = await readJSON(req);
    const r = b.frame !== undefined ? await buyFrame(DB, pid, String(b.frame || '')) : await buyIcon(DB, pid, String(b.icon || ''));
    return json(r, r.status);
  }
  if (path === '/api/shop/equip' && method === 'POST') {
    const b = await readJSON(req);
    const r = b.frame !== undefined ? await equipFrame(DB, pid, String(b.frame || '')) : await equipIcon(DB, pid, String(b.icon || ''));
    return json(r, r.status);
  }
  // Leave a game studio's team (the studio added you on its page).
  if (path === '/api/studios/leave' && method === 'POST') {
    const b = await readJSON(req);
    return json(await dev.removeTeamMember(DB, pid, String(b.studio || ''), pid));
  }
  if (path === '/api/friends/hide' && method === 'POST') {
    const b = await readJSON(req);
    const r = await social.hideSuggestion(DB, pid, b.player);
    return json(r, r.status);
  }
  if (path === '/api/friends/search' && method === 'GET') return json({ players: await social.searchPlayers(DB, pid, url.searchParams.get('q')) });
  if (path === '/api/friends' && method === 'POST') {
    const b = await readJSON(req);
    const r = await friendAction(DB, pid, String(b.player || ''), String(b.action || 'add'));
    return json(r, r.status);
  }
  // Monthly passes on the player's own profile: cancel or undo the cancel.
  const pm = method === 'POST' && path.match(/^\/api\/me\/passes\/(or[a-f0-9]{20})\/(cancel|resume)$/);
  if (pm) {
    try { return json(await money.cancelPass(DB, env, pid, { order: pm[1] }, { resume: pm[2] === 'resume' })); }
    catch (e) { if (e instanceof money.MoneyError) return json({ error: e.message }, e.status); throw e; }
  }
  // Deleting the account is final. The body must say {"confirm":"DELETE"} so it can't happen by accident.
  if (path === '/api/me/delete' && method === 'POST') {
    const b = await readJSON(req);
    if (b.confirm !== 'DELETE') return json({ error: 'Type DELETE to confirm.' }, 400);
    const r = await deleteAccount(DB, pid);
    return json(r, r.status, r.ok ? { 'set-cookie': await signOut(DB, req) } : {});
  }
  if (path === '/api/me' && method === 'POST') {
    const b = await readJSON(req);
    const sets = [], vals = [];
    const name = cleanText(b.name, 18);
    if (name.length >= 2) { sets.push('name = ?'); vals.push(name); }
    if (Number.isFinite(Number(b.hue))) { sets.push('hue = ?'); vals.push(Math.abs(Number(b.hue) | 0) % 360); }
    if (b.title !== undefined) {
      const own = b.title && await DB.prepare('SELECT 1 FROM titles WHERE player_id = ? AND title = ?').bind(pid, String(b.title)).first();
      sets.push('title = ?'); vals.push(own ? String(b.title) : null);
    }
    // 18+ unlocks the optional crypto layer later. It's a self-declaration, recorded with a time.
    if (b.adult === true) { sets.push('adult_at = COALESCE(adult_at, ?)'); vals.push(now()); }
    if (typeof b.discoverable === 'boolean') { sets.push('discoverable = ?'); vals.push(b.discoverable ? 1 : 0); }
    if (sets.length) await DB.prepare(`UPDATE players SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, pid).run();
    return json({ me: publicPlayer(await getPlayer(DB, pid)) });
  }

  if (path === '/api/dev/join' && method === 'POST') {
    return devCall(async () => { const b = await readJSON(req); await dev.becomeDeveloper(DB, env, pid, b.invite, { email: b.email }); return { ok: true, next: '/dev/welcome' }; });
  }
  if (path === '/api/dev/keys' && method === 'GET') return json({ keys: await dev.listKeys(DB, pid) });
  if (path === '/api/dev/keys' && method === 'POST') return devCall(async () => ({ key: await dev.createKey(DB, pid, (await readJSON(req)).label) }));
  if (path === '/api/dev/keys' && method === 'DELETE') { await dev.deleteKey(DB, pid, (await readJSON(req)).prefix); return json({ ok: true }); }

  return json({ error: 'Not found' }, 404);
}
async function devCall(fn) {
  try { return json(await fn()); } catch (e) {
    if (e instanceof dev.DevError) return json({ error: e.message }, e.status);
    throw e;
  }
}

/* ---------- /api/dev: the developer API (Bearer rgk_ key, or the portal session) ---------- */

export async function apiDev(req, env, DB, url, { admin = false } = {}) {
  const path = url.pathname.replace(/^\/api\/(dev|admin)/, ''), method = req.method;
  let pid = null;
  if (!admin) {
    pid = await dev.keyPlayer(DB, req);
    if (!pid) {
      // The /dev page uses the session cookie; it sends JSON or PUTs a file, which browsers only send
      // cross-site after a CORS preflight this API never grants, so cross-site requests can't reach here.
      const s = await sessionPlayer(DB, req);
      if (s && await dev.isDeveloper(DB, s) && (method === 'GET' || method === 'PUT' || (req.headers.get('content-type') || '').includes('application/json'))) pid = s;
    }
    if (!pid) return json({ error: 'Send a developer API key: Authorization: Bearer rgk_... (make one at /dev).' }, 401);
  }
  try {
    let m;
    if (path === '/games' && method === 'GET') return json({ games: admin ? (await DB.prepare('SELECT * FROM games ORDER BY created_at').all()).results.map(dev.devGameView) : await dev.myGames(DB, pid) });
    if (path === '/games' && method === 'POST' && !admin) return json({ game: await dev.createGame(DB, pid, await readJSON(req)) }, 201);
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})$/)) && method === 'DELETE') return json(await dev.deleteGame(DB, env, pid, m[1], (await readJSON(req)).confirm, admin));
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})$/)) && method === 'PATCH') return json({ game: await dev.updateGame(DB, pid, m[1], await readJSON(req), admin) });
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/builds$/)) && method === 'GET') return json({ builds: await dev.listBuilds(DB, pid, m[1], admin) });
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/builds\/([^/]{1,40})\/files\/(.+)$/)) && method === 'PUT') {
      const size = Number(req.headers.get('content-length'));
      const body = Number.isFinite(size) && size > 0 ? req.body : await req.arrayBuffer();
      const len = Number.isFinite(size) && size > 0 ? size : body.byteLength;
      return json(await dev.putFile(DB, env, pid, m[1], m[2], decodeURIComponent(m[3]), body, len, admin));
    }
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/cover$/)) && method === 'PUT') {
      const body = await req.arrayBuffer();
      return json(await dev.putCover(DB, env, pid, m[1], body, req.headers.get('content-type'), body.byteLength, admin));
    }
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/publish$/)) && method === 'POST') {
      const r = await dev.publish(DB, env, pid, m[1], (await readJSON(req)).version, admin);
      return json(r, r.live ? 200 : r.pending ? 202 : 422);
    }
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/unpublish$/)) && method === 'POST') return json(await dev.unpublish(DB, pid, m[1], admin));
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/server-key$/)) && method === 'POST') return json({ key: await dev.rotateServerKey(DB, pid, m[1], admin) });
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/stats$/)) && method === 'GET') return json(await dev.stats(DB, pid, m[1], admin));
    // (Loaded on demand: hackathons.js pulls in the page code.)
    // Hackathons: list the ones taking entries, and enter a game (hackathon only, never the main catalog).
    if (path === '/hackathons' && method === 'GET' && !admin) return json(await (await import('./hackathons.js')).devHackathons(DB, pid, dev.siteURL(env)));
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/hackathon$/)) && method === 'POST' && !admin) {
      const r = await (await import('./hackathons.js')).enterGame(DB, pid, String((await readJSON(req)).hackathon || ''), { game: m[1] });
      return json(r.error ? { error: r.error } : { ok: true, status: 'waiting for approval', message: 'Entered. It shows in the hackathon once RookieGamers approves it. It stays off the main site; to update it, upload a new build (the hackathon plays the newest upload). Do not publish it.' }, r.status);
    }
    if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/hackathon\/withdraw$/)) && method === 'POST' && !admin) {
      const r = await (await import('./hackathons.js')).withdrawEntry(DB, pid, String((await readJSON(req)).hackathon || ''), { game: m[1] });
      return json(r.error ? { error: r.error } : { ok: true }, r.status);
    }
    // Game studios: a name, logo, website and about text that games are credited to.
    if (path === '/studios' && method === 'GET') return json({ studios: await dev.listStudios(DB, pid, admin) });
    // The studio team: find players by name, then add (or re-role) or remove them.
    if (path === '/studios/players' && method === 'GET') return json({ players: await dev.searchPlayers(DB, url.searchParams.get('q')) });
    if ((m = path.match(/^\/studios\/([a-z0-9-]{1,32})\/team$/)) && method === 'GET') return json({ team: await dev.studioTeam(DB, m[1]) });
    if ((m = path.match(/^\/studios\/([a-z0-9-]{1,32})\/team$/)) && method === 'POST') return json(await dev.addTeamMember(DB, pid, m[1], await readJSON(req), admin));
    if ((m = path.match(/^\/studios\/([a-z0-9-]{1,32})\/team\/(p[a-f0-9]{20})$/)) && method === 'DELETE') return json(await dev.removeTeamMember(DB, pid, m[1], m[2], admin));
    if (path === '/studios' && method === 'POST') return json({ studio: await dev.saveStudio(DB, pid, await readJSON(req), admin) });
    if ((m = path.match(/^\/studios\/([a-z0-9-]{1,32})\/moderate$/)) && method === 'POST') {
      if (!admin) return json({ error: 'Only RookieGamers admins can do that.' }, 403);
      return json({ studio: await dev.moderateStudio(DB, m[1], await readJSON(req)) });
    }
    if ((m = path.match(/^\/studios\/([a-z0-9-]{1,32})$/)) && method === 'DELETE') return json(await dev.deleteStudio(DB, pid, m[1], admin));
    if ((m = path.match(/^\/studios\/([a-z0-9-]{1,32})\/logo$/)) && method === 'PUT') {
      const body = await req.arrayBuffer();
      return json(await dev.putStudioLogo(DB, env, pid, m[1], body, req.headers.get('content-type'), body.byteLength, admin));
    }

    if (admin) {
      // The first-game review queue: GET lists what's waiting, POST approves or rejects one.
      if (path === '/review' && method === 'GET') return json({ queue: await dev.reviewQueue(DB, env) });
      if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/review$/)) && method === 'POST') return json(await dev.reviewGame(DB, env, m[1], await readJSON(req)));
      if (path === '/developers/welcome') return json(await dev.welcomeExisting(DB, env, { send: method === 'POST' }));
      if (path === '/invites' && method === 'POST') return json({ invite: await dev.createInvite(DB, (await readJSON(req)).note), url: `${dev.siteURL(env)}/dev?invite=` });
      if ((m = path.match(/^\/games\/([a-z0-9-]{1,32})\/owner$/)) && method === 'POST') {
        const b = await readJSON(req);
        const p = await DB.prepare('SELECT id FROM players WHERE email = ? OR id = ?').bind(String(b.email || '').toLowerCase(), String(b.player || '')).first();
        if (!p) return json({ error: 'No player with that email or id. They need to sign in once first.' }, 404);
        await dev.becomeDeveloper(DB, { OPEN_DEVELOPERS: '1' }, p.id);
        await DB.prepare('UPDATE games SET owner_id = ? WHERE slug = ?').bind(p.id, m[1]).run();
        return json({ ok: true, owner: p.id });
      }
    }
    // Bug reports and feedback from players (admins: every game's).
    if (path === '/inbox' && method === 'GET') {
      const q = url.searchParams;
      return json(await cm.inbox(DB, pid, { game: q.get('game'), status: q.get('status'), kind: q.get('kind'), admin }));
    }
    if ((m = path.match(/^\/inbox\/(f[a-f0-9]{16})$/)) && method === 'POST') {
      const r = await cm.updateFeedback(DB, pid, m[1], await readJSON(req), { admin });
      return json(r, r.status);
    }
    // Products, ad review, revenue and payouts.
    const r = await moneyDev(req, env, DB, url, path, pid, admin);
    if (r) return r;
  } catch (e) {
    if (e instanceof dev.DevError) return json({ error: e.message }, e.status);
    throw e;
  }
  return json({ error: 'Not found' }, 404);
}

