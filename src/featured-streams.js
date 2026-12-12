import { helix } from './twitch-bot.js';

// Featured streamers on the home hero: people live on Twitch playing Buy Your Friends right now.
// Two sources, merged: channels that added Rookie Gamers Bot and are marked live on Buy Your
// Friends (twitch_bot_channels, kept current by EventSub), and anyone live in a Twitch category
// named Buy Your Friends, when Twitch has one. One lookup a minute at most, shared through the
// edge cache, so the home page never waits on Twitch.

const GAME = 'buyyourfriends';
const NAME = 'Buy Your Friends';
const MATCH = /buy[\s_-]*your[\s_-]*friends/i;
const TTL = 60;
const CACHE_KEY = 'https://rookiegamers.internal/featured-streams/v1';
let memo = null;
let categoryId;

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n);

export function streamView(s) {
  const login = String(s.user_login || '').toLowerCase();
  if (!/^[a-z0-9_]{1,25}$/.test(login)) return null;
  const thumb = /^https:\/\/static-cdn\.jtvnw\.net\//.test(s.thumbnail_url || '')
    ? s.thumbnail_url.replace('{width}', '640').replace('{height}', '360') : null;
  return { platform: 'twitch', login, name: clean(s.user_name || login, 40), title: clean(s.title, 140),
    viewers: Math.max(0, Number(s.viewer_count) || 0), thumb, url: 'https://www.twitch.tv/' + login };
}

/** Is this Twitch stream Buy Your Friends? By category, title, tags or the [rg:buyyourfriends] title tag. */
export function isBYF(s) {
  const text = [s.game_name, s.title, ...(Array.isArray(s.tags) ? s.tags : [])].join(' ');
  return MATCH.test(text) || new RegExp('\\[rg:' + GAME + '\\]', 'i').test(s.title || '');
}

async function category(env) {
  if (categoryId !== undefined) return categoryId;
  const r = await helix(env, '/games?name=' + encodeURIComponent(NAME));
  if (!r.ok) return null;
  return (categoryId = (await r.json()).data?.[0]?.id || null);
}

async function lookup(env, DB) {
  if (!env.TWITCH_BOT_CLIENT_ID || !env.TWITCH_BOT_CLIENT_SECRET) return [];
  const { results } = await DB.prepare(`SELECT id FROM twitch_bot_channels WHERE live = 1 AND game_slug = ?
    ORDER BY updated_at DESC LIMIT 100`).bind(GAME).all();
  const found = [];
  if (results.length) {
    const r = await helix(env, '/streams?first=100&' + results.map(x => 'user_id=' + encodeURIComponent(x.id)).join('&'));
    if (r.ok) found.push(...((await r.json()).data || []).filter(isBYF));
  }
  const cat = await category(env).catch(() => null);
  if (cat) {
    const r = await helix(env, '/streams?first=40&game_id=' + encodeURIComponent(cat));
    if (r.ok) found.push(...((await r.json()).data || []));
  }
  const seen = new Set();
  return found.map(streamView).filter(s => s && !seen.has(s.login) && seen.add(s.login))
    .sort((a, b) => b.viewers - a.viewers).slice(0, 12);
}

export async function featuredStreams(env, DB, ctx) {
  if (memo && memo.until > Date.now()) return memo.streams;
  const cache = globalThis.caches?.default;
  const hit = cache && await cache.match(CACHE_KEY).catch(() => null);
  if (hit) {
    const streams = await hit.json();
    memo = { streams, until: Date.now() + 15000 };
    return streams;
  }
  let streams;
  try { streams = await lookup(env, DB); } catch (e) { console.warn('Featured streams lookup failed', e.message); streams = memo?.streams || []; }
  memo = { streams, until: Date.now() + TTL * 1000 };
  if (cache) {
    const put = cache.put(CACHE_KEY, new Response(JSON.stringify(streams), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=' + TTL } })).catch(() => {});
    ctx?.waitUntil ? ctx.waitUntil(put) : await put;
  }
  return streams;
}

export async function featuredStreamsRoute(env, DB, ctx) {
  const streams = await featuredStreams(env, DB, ctx);
  return new Response(JSON.stringify({ game: GAME, streams }), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=30' },
  });
}

export function _reset() { memo = null; categoryId = undefined; }
