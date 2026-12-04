import { redirect, sessionPlayer } from './auth.js';
import { isAdmin } from './admin.js';
import { json } from './api.js';
import { sha256 } from './db.js';
import { signToken } from './tokens.js';
import { packSnipeChat } from './twitch-bot.js';

// Rookie Gamers Bot for Kick and TikTok: the streaming side of Buy Your Friends' Kick Island and
// TikTok Island, like twitch-bot.js is for Twitch Island. Streamers connect their channel here
// (OAuth with the account they linked on Rookie Gamers); their tokens are stored encrypted and
// refreshed here, server-side. Stream events are authenticated here and relayed to Buy Your
// Friends (/api/stream), which owns the game: enrollment, dedup, gift streaks and actions.
//
// Kick (documented: docs.kick.com): OAuth 2.1 with PKCE on id.kick.com, webhooks signed with
// Kick's RSA key (chat.message.sent, kicks.gifted, livestream.status.updated), and chat replies
// and snipe lines posted by the bot account (POST /public/v1/chat).
//
// TikTok: Login Kit OAuth (documented) confirms the streamer's open_id and keeps their tokens.
// TikTok documents no LIVE chat or gift API, so LIVE events come in through /api/tiktok-bot/events
// from an authenticated receiver, signed like TikTok's documented webhooks (TikTok-Signature,
// HMAC-SHA256 of "t.body") with TIKTOK_LIVE_SECRET. See docs/tiktok-integration-handoff.md in
// ecoay/friendsourcing for the contract. TikTok documents no chat-send API either: the bot can't
// post on TikTok; replies go back to the receiver and snipe lines wait at /api/tiktok-bot/outbox.

const BYF = 'https://buyyourfriends.com/api/stream';
const KICK_ID = 'https://id.kick.com';
const KICK_API = 'https://api.kick.com/public/v1';
const TIKTOK_AUTH = 'https://www.tiktok.com/v2/auth/authorize/';
const TIKTOK_TOKEN = 'https://open.tiktokapis.com/v2/oauth/token/';
const KICK_SCOPES = { bot: 'user:read chat:write', channel: 'user:read channel:read events:subscribe' };
export const KICK_EVENTS = ['chat.message.sent', 'kicks.gifted', 'livestream.status.updated'];
const COMMANDS = ['!addme', '!snipeme', '!pumpme'];
const KICK_USER = /^\d{1,20}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const opaque = v => typeof v === 'string' && v.length > 0 && v.length <= 128 && !/[\u0000-\u001f\u007f]/.test(v);


// Tables: stream_bot_* in db.js.

// ---------------------------------------------------------------------------------------------
// Tokens: sealed with AES-GCM under STREAM_TOKEN_KEY (32 random bytes, base64), never stored plain.

async function tokenKey(env) {
  if (!env.STREAM_TOKEN_KEY) throw new Error('STREAM_TOKEN_KEY is not set');
  const raw = fromB64(env.STREAM_TOKEN_KEY);
  if (raw.length !== 32) throw new Error('STREAM_TOKEN_KEY must be 32 bytes');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await tokenKey(env), enc.encode(text));
  return 'v1.' + b64url(iv) + '.' + b64url(out);
}
export async function unseal(env, sealed) {
  const [v, iv, data] = String(sealed || '').split('.');
  if (v !== 'v1' || !iv || !data) throw new Error('Unreadable token');
  const out = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, await tokenKey(env), fromB64(data));
  return new TextDecoder().decode(out);
}

async function saveTokens(env, DB, platform, role, userId, t) {
  const now = Date.now();
  const old = await DB.prepare('SELECT refresh FROM stream_bot_tokens WHERE platform = ? AND role = ? AND user_id = ?').bind(platform, role, userId).first();
  // A refresh that returns no new refresh token keeps the old one (TikTok always rotates; Kick may not).
  const refresh = t.refresh_token ? await seal(env, t.refresh_token) : old?.refresh ?? null;
  await DB.prepare(`INSERT INTO stream_bot_tokens (platform, role, user_id, access, refresh, expires_at, refresh_expires_at, scope, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (platform, role, user_id) DO UPDATE SET access = excluded.access,
    refresh = excluded.refresh, expires_at = excluded.expires_at, refresh_expires_at = COALESCE(excluded.refresh_expires_at, stream_bot_tokens.refresh_expires_at),
    scope = excluded.scope, updated_at = excluded.updated_at`)
    .bind(platform, role, userId, await seal(env, t.access_token), refresh, now + (Number(t.expires_in) || 3600) * 1000,
      t.refresh_expires_in ? now + Number(t.refresh_expires_in) * 1000 : null, t.scope ?? null, now).run();
}

function form(url, fields) {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields), signal: AbortSignal.timeout(4000) });
}

function refreshRequest(env, platform, refreshToken) {
  return platform === 'kick'
    ? form(KICK_ID + '/oauth/token', { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: env.KICK_CLIENT_ID, client_secret: env.KICK_CLIENT_SECRET })
    : form(TIKTOK_TOKEN, { grant_type: 'refresh_token', refresh_token: refreshToken, client_key: env.TIKTOK_CLIENT_ID, client_secret: env.TIKTOK_CLIENT_SECRET });
}

/** A current access token for a stored account, refreshed first when it ends within a minute. */
export async function accessToken(env, DB, platform, role, userId, force = false) {
  const row = await DB.prepare('SELECT * FROM stream_bot_tokens WHERE platform = ? AND role = ? AND user_id = ?').bind(platform, role, userId).first();
  if (!row) return null;
  if (!force && row.expires_at > Date.now() + 60000) return unseal(env, row.access);
  if (!row.refresh) return null;
  const response = await refreshRequest(env, platform, await unseal(env, row.refresh));
  const t = response.ok ? await response.json() : null;
  if (!t?.access_token) {
    console.warn(platform + ' token refresh failed', response.status);
    return null;
  }
  await saveTokens(env, DB, platform, role, userId, t);
  return t.access_token;
}

/** Cron: refresh every token that ends within 10 minutes, so refresh tokens never lapse. */
export async function refreshStreamTokens(env, DB) {
  if (!env.STREAM_TOKEN_KEY) return;
  const { results } = await DB.prepare('SELECT platform, role, user_id FROM stream_bot_tokens WHERE expires_at < ? LIMIT 50').bind(Date.now() + 600000).all();
  for (const row of results || []) {
    if (!credentials(env, row.platform)) continue;
    await accessToken(env, DB, row.platform, row.role, row.user_id, true).catch(err => console.warn('token refresh', err.message));
  }
}

const credentials = (env, platform) => platform === 'kick' ? env.KICK_CLIENT_ID && env.KICK_CLIENT_SECRET : env.TIKTOK_CLIENT_ID && env.TIKTOK_CLIENT_SECRET;

// ---------------------------------------------------------------------------------------------
// Relay to Buy Your Friends: a 45-second ES256 assertion bound to the body's hash.

export async function relayToByf(env, DB, payload, fetcher = fetch) {
  const body = JSON.stringify(payload);
  const token = await signToken(DB, env, { aud: 'buyyourfriends:stream-relay', use: 'stream-relay', bodyHash: await sha256(body) }, 45);
  const response = await fetcher(BYF, { method: 'POST', headers: { authorization: 'RG-Stream ' + token, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(4000) });
  if (response.status === 404) return null; // the island is switched off on Buy Your Friends
  if (!response.ok) throw new Error('BYF stream relay failed (' + response.status + ')');
  return response.json();
}

// ---------------------------------------------------------------------------------------------
// Connecting: /api/<platform>-bot/authorize?role=channel (any streamer) or role=bot (Kick, admin).

const callbackUrl = (env, platform) => new URL(`/api/${platform}-bot/authorize/callback`, env.SITE_URL).href;

async function linkedSubject(DB, player, platform) {
  return (await DB.prepare('SELECT subject FROM identities WHERE player_id = ? AND provider = ?').bind(player, platform).first())?.subject ?? null;
}

async function startAuthorize(req, env, DB, url, platform) {
  const player = await sessionPlayer(DB, req);
  const role = platform === 'kick' && url.searchParams.get('role') === 'bot' ? 'bot' : 'channel';
  if (!player) return redirect('/signin?next=' + encodeURIComponent(url.pathname + url.search));
  let expected = 'bot';
  if (role === 'bot') {
    if (!isAdmin(env, player)) return json({ error: 'Only a Rookie Gamers admin can authorize the bot account.' }, 403);
  } else {
    expected = await linkedSubject(DB, player, platform);
    // Not linked yet: link it on Rookie Gamers, then come straight back here.
    if (!expected) return redirect(`/auth/${platform}?next=` + encodeURIComponent(url.pathname + url.search));
  }
  const state = crypto.randomUUID();
  const verifier = platform === 'kick' ? b64url(crypto.getRandomValues(new Uint8Array(48))) : null;
  await DB.prepare('DELETE FROM stream_bot_auth WHERE expires_at < ?').bind(Date.now()).run();
  await DB.prepare('INSERT INTO stream_bot_auth (hash, platform, role, verifier, player, expected, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(await sha256(state), platform, role, verifier, player, expected, Date.now() + 600000).run();
  if (platform === 'kick') {
    const challenge = b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
    const target = new URL(KICK_ID + '/oauth/authorize');
    target.search = new URLSearchParams({ client_id: env.KICK_CLIENT_ID, response_type: 'code', redirect_uri: callbackUrl(env, 'kick'),
      state, scope: KICK_SCOPES[role], code_challenge: challenge, code_challenge_method: 'S256' });
    return redirect(target.href);
  }
  const target = new URL(TIKTOK_AUTH);
  target.search = new URLSearchParams({ client_key: env.TIKTOK_CLIENT_ID, response_type: 'code', scope: 'user.info.basic', redirect_uri: callbackUrl(env, 'tiktok'), state });
  return redirect(target.href);
}

async function finishAuthorize(req, env, DB, url, platform) {
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code');
  const player = await sessionPlayer(DB, req);
  const row = state ? await DB.prepare('DELETE FROM stream_bot_auth WHERE hash = ? AND platform = ? AND expires_at > ? RETURNING *')
    .bind(await sha256(state), platform, Date.now()).first() : null;
  // The same signed-in player who started it, or nothing.
  if (!row || !code || !player || row.player !== player) return json({ error: 'Authorization expired or was cancelled.' }, 400);
  let tokens, userId;
  if (platform === 'kick') {
    const exchanged = await form(KICK_ID + '/oauth/token', { grant_type: 'authorization_code', code, client_id: env.KICK_CLIENT_ID,
      client_secret: env.KICK_CLIENT_SECRET, redirect_uri: callbackUrl(env, 'kick'), code_verifier: row.verifier });
    tokens = exchanged.ok ? await exchanged.json() : null;
    if (!tokens?.access_token) return json({ error: 'Kick authorization failed.' }, 502);
    const me = await fetch(KICK_API + '/users', { headers: { authorization: 'Bearer ' + tokens.access_token }, signal: AbortSignal.timeout(4000) });
    const id = me.ok ? (await me.json()).data?.[0]?.user_id : null;
    userId = id != null ? String(id) : null;
    const granted = String(tokens.scope || '').split(/[\s,]+/);
    if (!KICK_USER.test(userId || '') || !KICK_SCOPES[row.role].split(' ').every(s => granted.includes(s))) {
      return json({ error: 'Authorize every permission with the Kick account expected for this connection.' }, 403);
    }
  } else {
    const exchanged = await form(TIKTOK_TOKEN, { grant_type: 'authorization_code', code, client_key: env.TIKTOK_CLIENT_ID,
      client_secret: env.TIKTOK_CLIENT_SECRET, redirect_uri: callbackUrl(env, 'tiktok') });
    tokens = exchanged.ok ? await exchanged.json() : null;
    userId = tokens?.open_id;
    if (!tokens?.access_token || !opaque(userId)) return json({ error: 'TikTok authorization failed.' }, 502);
  }
  if (row.role === 'channel' && userId !== row.expected) {
    return json({ error: `Authorize with the ${platform === 'kick' ? 'Kick' : 'TikTok'} account linked to your Rookie Gamers profile.` }, 403);
  }
  if (row.role === 'bot') {
    const other = await DB.prepare("SELECT user_id FROM stream_bot_tokens WHERE platform = ? AND role = 'bot' AND user_id != ?").bind(platform, userId).first();
    if (other) return json({ error: 'Another Kick account is already the bot. Remove it first.' }, 409);
  }
  await saveTokens(env, DB, platform, row.role, userId, tokens);
  if (row.role === 'bot') return new Response('Rookie Gamers Bot authorized on Kick.', { headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
  await DB.prepare(`INSERT INTO stream_bot_channels (platform, id, player_id) VALUES (?, ?, ?)
    ON CONFLICT (platform, id) DO UPDATE SET player_id = excluded.player_id`).bind(platform, userId, player).run();
  if (platform === 'kick') {
    // Subscribed with the streamer's own token: Kick takes the broadcaster from it.
    const response = await fetch(KICK_API + '/events/subscriptions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + tokens.access_token, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'webhook', events: KICK_EVENTS.map(name => ({ name, version: 1 })) }),
      signal: AbortSignal.timeout(4000),
    });
    const result = response.ok ? await response.json() : null;
    const failed = (result?.data || []).filter(s => s.error);
    if (!response.ok || failed.length) return json({ error: 'Kick event subscription failed.', status: response.status, failed }, 502);
  }
  return redirect('/u/' + encodeURIComponent(player) + '#' + platform + '-bot');
}

// ---------------------------------------------------------------------------------------------
// Kick webhooks: RSA PKCS#1 v1.5 SHA-256 over "<message id>.<timestamp>.<raw body>".

let kickKey;
function pemToDer(text) {
  const body = String(text).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return fromB64(body);
}
/** Kick's public key: GET /public/v1/public-key, documented as { data: { public_key } } (PEM), or plain PEM. */
export async function kickPublicKey(env, refresh = false, fetcher = fetch) {
  if (env.KICK_PUBLIC_KEY && !refresh) return importKickKey(env.KICK_PUBLIC_KEY);
  if (kickKey && !refresh) return kickKey;
  const response = await fetcher(KICK_API + '/public-key', { signal: AbortSignal.timeout(4000) });
  if (!response.ok) throw new Error('Kick public key unavailable (' + response.status + ')');
  const text = await response.text();
  let pem = text;
  try { pem = JSON.parse(text)?.data?.public_key || text; } catch { /* plain PEM */ }
  kickKey = await importKickKey(pem);
  return kickKey;
}
export function importKickKey(pem) {
  return crypto.subtle.importKey('spki', pemToDer(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
}

export async function verifyKick(req, raw, env, fetcher = fetch) {
  const id = req.headers.get('kick-event-message-id');
  const at = req.headers.get('kick-event-message-timestamp');
  const signature = req.headers.get('kick-event-signature');
  const time = Date.parse(at || '');
  // Kick documents no replay window; ten minutes, like Twitch, plus the message-id receipts.
  if (!opaque(id) || !Number.isFinite(time) || Math.abs(Date.now() - time) > 600000 || !signature) return false;
  let sig;
  try { sig = fromB64(signature); } catch { return false; }
  const data = enc.encode(id + '.' + at + '.' + raw);
  if (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', await kickPublicKey(env, false, fetcher), sig, data)) return true;
  // The key can rotate: one fresh fetch before giving up.
  if (env.KICK_PUBLIC_KEY) return false;
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', await kickPublicKey(env, true, fetcher), sig, data);
}

/** First time we see this platform event? (Kick-Event-Message-Id / TikTok event_id). */
async function firstReceipt(DB, platform, id) {
  const inserted = await DB.prepare('INSERT INTO stream_bot_receipts (platform, id, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(platform, id, Date.now()).run();
  if (Math.random() < 0.05) await DB.prepare('DELETE FROM stream_bot_receipts WHERE at < ?').bind(Date.now() - 86400000).run();
  return inserted.meta.changes === 1;
}

/** Is this Kick webhook worth relaying (commands, gifts, live status; never other chat)? */
export function kickRelayable(type, body, botId) {
  if (type === 'chat.message.sent') {
    const sender = String(body?.sender?.user_id ?? '');
    return typeof body?.content === 'string' && COMMANDS.includes(body.content.trim().toLowerCase()) && sender !== botId;
  }
  return type === 'kicks.gifted' || type === 'livestream.status.updated';
}

async function kickBotId(DB) {
  return (await DB.prepare("SELECT user_id FROM stream_bot_tokens WHERE platform = 'kick' AND role = 'bot' LIMIT 1").first())?.user_id ?? null;
}

async function kickSay(env, DB, channel, content, replyTo) {
  const botId = await kickBotId(DB);
  const token = botId && await accessToken(env, DB, 'kick', 'bot', botId);
  if (!token) return false;
  const response = await fetch(KICK_API + '/chat', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'user', broadcaster_user_id: Number(channel), content: content.slice(0, 480), ...(UUID.test(replyTo || '') ? { reply_to_message_id: replyTo } : {}) }),
    signal: AbortSignal.timeout(4000),
  });
  const sent = response.ok ? (await response.json()).data?.is_sent : false;
  if (!sent) console.warn('Kick chat line dropped', response.status);
  return Boolean(sent);
}

async function kickEvents(req, env, DB) {
  const raw = await req.text();
  if (raw.length > 32768) return json({ error: 'Too large' }, 413);
  if (!await verifyKick(req, raw, env)) return json({ error: 'Invalid Kick signature' }, 403);
  const type = req.headers.get('kick-event-type') || '';
  const version = req.headers.get('kick-event-version') || '';
  const messageId = req.headers.get('kick-event-message-id');
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const channel = String(body?.broadcaster?.user_id ?? '');
  if (!KICK_USER.test(channel)) return new Response(null, { status: 204 });
  const registered = await DB.prepare("SELECT live FROM stream_bot_channels WHERE platform = 'kick' AND id = ?").bind(channel).first();
  if (!registered || !kickRelayable(type, body, await kickBotId(DB))) return new Response(null, { status: 204 });
  if (!await firstReceipt(DB, 'kick', messageId)) return new Response(null, { status: 204 });
  const at = req.headers.get('kick-event-message-timestamp');
  if (type === 'livestream.status.updated' && typeof body.is_live === 'boolean') {
    await DB.prepare("UPDATE stream_bot_channels SET live = ?, updated_at = ? WHERE platform = 'kick' AND id = ? AND updated_at < ?")
      .bind(body.is_live ? 1 : 0, Date.parse(at), channel, Date.parse(at)).run();
  }
  const result = await relayToByf(env, DB, { type: 'event', platform: 'kick', meta: { type, version, messageId, timestamp: at }, body });
  if (result?.reply) await kickSay(env, DB, channel, result.reply, result.replyTo);
  return new Response(null, { status: 204 });
}

// ---------------------------------------------------------------------------------------------
// TikTok LIVE events from the authenticated receiver (contract in the handoff doc).

/** TikTok-Signature: t=<seconds>,s=<hex HMAC-SHA256("t.body", TIKTOK_LIVE_SECRET)>, five minutes. */
export async function verifyTikTok(header, raw, secret, now = Date.now()) {
  if (!secret) return false;
  const parts = Object.fromEntries(String(header || '').split(',').map(p => p.split('=').map(s => s.trim())));
  const t = Number(parts.t);
  if (!Number.isSafeInteger(t) || Math.abs(now / 1000 - t) > 300 || !/^[0-9a-f]{64}$/.test(parts.s || '')) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sig = Uint8Array.from(parts.s.match(/../g), h => parseInt(h, 16));
  return crypto.subtle.verify('HMAC', key, sig, enc.encode(parts.t + '.' + raw));
}

// TikTok LIVE feeds (unofficial) name people by handle and numeric TikTok id, not by the Login Kit open_id that
// Buy Your Friends keys players on. A viewer links the two by typing a one-time code in LIVE chat: the code is made
// on their signed-in profile (POST /api/tiktok-bot/link-code), so it is bound to their linked TikTok open_id, and the
// chat line arrives through the signed receiver. A client-supplied open_id is never needed (and, from a receiver that
// does send one, it is taken as is).
const LINK_CMD = /^!link\s+([a-z0-9]{8})$/i;
const LINK_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LINK_MINUTES = 15;
const handleOf = v => { const h = String(v ?? '').trim().replace(/^@/, '').toLowerCase(); return /^[a-z0-9_.]{1,48}$/.test(h) ? h : null; };
const numericId = v => { const id = String(v ?? ''); return /^\d{1,24}$/.test(id) ? id : null; };
const LINK_HELP = 'Link your TikTok to play: sign in at rookiegamers.com, open your profile, press "Get my link code", then type !link and the code here.';

async function linkedOpenId(DB, user) {
  const id = numericId(user?.tiktok_user_id);
  if (id) return (await DB.prepare('SELECT open_id FROM stream_bot_tiktok_links WHERE tiktok_user_id = ?').bind(id).first())?.open_id ?? null;
  return null; // a handle alone is not an identity: handles change hands
}

/** POST /api/tiktok-bot/link-code: a one-time code for the signed-in player who linked TikTok. */
async function linkCode(req, env, DB, url) {
  const origin = req.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'Forbidden' }, 403);
  const player = await sessionPlayer(DB, req);
  if (!player) return json({ error: 'Sign in first.' }, 401);
  const open = await linkedSubject(DB, player, 'tiktok');
  if (!open) return json({ error: 'Link TikTok to your Rookie Gamers profile first.' }, 409);
  const current = await DB.prepare('SELECT unique_id FROM stream_bot_tiktok_links WHERE open_id = ?').bind(open).first();
  const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => LINK_ALPHABET[b % LINK_ALPHABET.length]).join('');
  await DB.prepare('DELETE FROM stream_bot_link_codes WHERE player_id = ? OR expires_at < ?').bind(player, Date.now()).run();
  const expiresAt = Date.now() + LINK_MINUTES * 60000;
  await DB.prepare('INSERT INTO stream_bot_link_codes (hash, player_id, open_id, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(code), player, open, expiresAt).run();
  return json({ code, command: '!link ' + code, expiresAt, linked: current?.unique_id ?? null });
}

/** "!link CODE" in LIVE chat: bind the sender's TikTok id and handle to the code owner's open_id. */
async function tiktokLink(DB, code, user) {
  const id = numericId(user?.tiktok_user_id);
  const handle = handleOf(user?.unique_id);
  if (!id || !handle) return 'Could not read your TikTok id, so the link failed.';
  const row = await DB.prepare('DELETE FROM stream_bot_link_codes WHERE hash = ? AND expires_at > ? RETURNING player_id, open_id')
    .bind(await sha256(code.toUpperCase()), Date.now()).first();
  if (!row) return 'That link code is invalid or expired. Get a new one on your Rookie Gamers profile.';
  // One handle per open_id, one open_id per handle and TikTok id: a rename or a new account replaces the old row.
  await DB.prepare('DELETE FROM stream_bot_tiktok_links WHERE open_id = ? OR unique_id = ? OR tiktok_user_id = ?').bind(row.open_id, handle, id).run();
  await DB.prepare('INSERT INTO stream_bot_tiktok_links (tiktok_user_id, unique_id, open_id, player_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, handle, row.open_id, row.player_id, Date.now()).run();
  return `Linked @${handle} to your Rookie Gamers profile.`;
}

async function tiktokEvents(req, env, DB) {
  const raw = await req.text();
  if (raw.length > 32768) return json({ error: 'Too large' }, 413);
  if (!await verifyTikTok(req.headers.get('tiktok-signature'), raw, env.TIKTOK_LIVE_SECRET)) return json({ error: 'Invalid signature' }, 403);
  let body, content;
  try {
    body = JSON.parse(raw);
    content = typeof body.content === 'string' ? JSON.parse(body.content) : body.content;
  } catch { return json({ error: 'Invalid JSON' }, 400); }
  const eventId = content?.event_id;
  if (!opaque(eventId) || !['live.comment', 'live.gift', 'live.status'].includes(body.event)) return json({ ok: true, reply: null });
  const text = body.event === 'live.comment' ? String(content?.comment?.text ?? '').trim() : '';
  // !link works in any room the receiver listens to, before the room's streamer is known.
  const link = LINK_CMD.exec(text);
  if (link) {
    if (!await firstReceipt(DB, 'tiktok', eventId)) return json({ ok: true, duplicate: true, reply: null });
    return json({ ok: true, reply: await tiktokLink(DB, link[1], content.user), replyTo: eventId });
  }
  // The room's streamer: the Login Kit open_id the receiver names, or the room's handle linked with !link.
  let channel = body?.user_openid;
  if (!opaque(channel)) {
    const host = handleOf(body?.user_unique_id);
    channel = host ? (await DB.prepare('SELECT open_id FROM stream_bot_tiktok_links WHERE unique_id = ?').bind(host).first())?.open_id : null;
  }
  if (!opaque(channel)) return json({ ok: false, error: 'Channel is not linked on Rookie Gamers' }, 404);
  const registered = await DB.prepare("SELECT 1 AS x FROM stream_bot_channels WHERE platform = 'tiktok' AND id = ?").bind(channel).first();
  if (!registered) return json({ ok: false, error: 'Channel is not connected on Rookie Gamers' }, 404);
  if (body.event === 'live.comment' && !COMMANDS.includes(text.toLowerCase())) return json({ ok: true, reply: null });
  // Viewers: a receiver that knows the open_id sends it; a LIVE feed sends the TikTok id, mapped by !link.
  if (body.event !== 'live.status' && !opaque(content?.user?.open_id)) {
    const open = await linkedOpenId(DB, content?.user);
    if (!open) return json({ ok: true, reply: body.event === 'live.comment' ? LINK_HELP : null, replyTo: eventId, unlinked: true });
    content = { ...content, user: { ...content.user, open_id: open } };
  }
  body = { ...body, user_openid: channel, content };
  if (!await firstReceipt(DB, 'tiktok', eventId)) return json({ ok: true, duplicate: true, reply: null });
  if (body.event === 'live.status' && typeof content?.live?.is_live === 'boolean') {
    await DB.prepare("UPDATE stream_bot_channels SET live = ?, updated_at = ? WHERE platform = 'tiktok' AND id = ?").bind(content.live.is_live ? 1 : 0, Date.now(), channel).run();
  }
  let result;
  try {
    result = await relayToByf(env, DB, { type: 'event', platform: 'tiktok', body });
  } catch (err) {
    // The receipt is only a record of events that got through: forget it so the receiver's retry is not dropped as a duplicate.
    await DB.prepare("DELETE FROM stream_bot_receipts WHERE platform = 'tiktok' AND id = ?").bind(eventId).run();
    console.warn('tiktok relay', err.message);
    return json({ ok: false, error: 'Relay failed, retry' }, 502);
  }
  return json({ ok: true, reply: result?.reply ?? null, replyTo: result?.replyTo ?? null });
}

async function tiktokOutbox(req, env, DB) {
  if (!await verifyTikTok(req.headers.get('tiktok-signature'), '', env.TIKTOK_LIVE_SECRET)) return json({ error: 'Invalid signature' }, 403);
  const result = await relayToByf(env, DB, { type: 'snipe-chat', platform: 'tiktok' });
  return json({ messages: packSnipeChat(result?.messages || []) });
}

// ---------------------------------------------------------------------------------------------

/** Cron, every minute: refresh tokens, play queued actions, post Kick snipe lines in live channels. */
export async function drainStreamBots(env, DB) {
  await refreshStreamTokens(env, DB).catch(err => console.warn('stream token refresh', err.message));
  const { results } = await DB.prepare('SELECT 1 AS x FROM stream_bot_channels LIMIT 1').all();
  if (!results?.length) return;
  await relayToByf(env, DB, { type: 'drain' });
  if (!credentials(env, 'kick')) return;
  const chat = await relayToByf(env, DB, { type: 'snipe-chat', platform: 'kick' });
  const byChannel = new Map();
  for (const line of packSnipeChat(chat?.messages || [])) {
    if (!byChannel.has(line.channel)) byChannel.set(line.channel, []);
    byChannel.get(line.channel).push(line.message);
  }
  await Promise.all([...byChannel].map(async ([channel, lines]) => {
    const live = await DB.prepare("SELECT live FROM stream_bot_channels WHERE platform = 'kick' AND id = ?").bind(channel).first();
    if (!live?.live) return;
    for (const [i, message] of lines.entries()) {
      if (i) await new Promise(resolve => setTimeout(resolve, 1100));
      await kickSay(env, DB, channel, message).catch(() => false);
    }
  }));
}

export async function streamBotRoute(req, env, DB, url) {
  const m = /^\/api\/(kick|tiktok)-bot(\/.*)$/.exec(url.pathname);
  if (!m) return json({ error: 'Not found' }, 404);
  const [, platform, path] = m;
  if (!credentials(env, platform) || !env.STREAM_TOKEN_KEY) return json({ error: `${platform === 'kick' ? 'Kick' : 'TikTok'} bot is not configured.` }, 503);
  if (platform === 'tiktok' && path === '/link-code' && req.method === 'POST') return linkCode(req, env, DB, url);
  if (path === '/status' && req.method === 'GET') {
    return json({ ready: platform === 'tiktok' ? Boolean(env.TIKTOK_LIVE_SECRET) : Boolean(await kickBotId(DB)) });
  }
  if (path === '/authorize' && req.method === 'GET') return startAuthorize(req, env, DB, url, platform);
  if (path === '/authorize/callback' && req.method === 'GET') return finishAuthorize(req, env, DB, url, platform);
  if (path === '/events' && req.method === 'POST') return platform === 'kick' ? kickEvents(req, env, DB) : tiktokEvents(req, env, DB);
  if (platform === 'tiktok' && path === '/outbox' && req.method === 'GET') return tiktokOutbox(req, env, DB);
  return json({ error: 'Not found' }, 404);
}
