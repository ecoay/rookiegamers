import { cookies, redirect, sessionPlayer, setCookie } from './auth.js';
import { isAdmin } from './admin.js';
import { json } from './api.js';
import { sha256 } from './db.js';
import { signToken } from './tokens.js';

const AUTH = 'https://id.twitch.tv/oauth2';
const HELIX = 'https://api.twitch.tv/helix';
const ROOT = '/api/twitch-bot';
const STATE_COOKIE = 'rg_twitch_bot_state';
const VALID_ID = /^\d{1,32}$/;
const encoder = new TextEncoder();
let appToken;

function tokenRequest(env, fields) {
  return fetch(AUTH + '/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.TWITCH_BOT_CLIENT_ID, client_secret: env.TWITCH_BOT_CLIENT_SECRET, ...fields }),
    signal: AbortSignal.timeout(2500),
  });
}

export async function helix(env, path, body) {
  if (!appToken || appToken.client !== env.TWITCH_BOT_CLIENT_ID || appToken.expires < Date.now()) {
    const response = await tokenRequest(env, { grant_type: 'client_credentials' });
    if (!response.ok) throw new Error('Twitch bot authentication failed');
    const result = await response.json();
    appToken = { client: env.TWITCH_BOT_CLIENT_ID, value: result.access_token, expires: Date.now() + (result.expires_in - 60) * 1000 };
  }
  const response = await fetch(HELIX + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'client-id': env.TWITCH_BOT_CLIENT_ID, authorization: 'Bearer ' + appToken.value, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(2500),
  });
  if (response.status === 401) appToken = undefined;
  return response;
}

// Public Twitch profiles (id, login, picture) for up to 100 user ids, with the bot's app login.
// For Buy Your Friends' Twitch Island, whose viewers arrive from chat without a picture.
export async function twitchProfiles(env, ids) {
  const wanted = [...new Set(ids.filter(id => VALID_ID.test(id)))].slice(0, 100);
  if (!wanted.length || !env.TWITCH_BOT_CLIENT_ID || !env.TWITCH_BOT_CLIENT_SECRET) return [];
  const response = await helix(env, '/users?' + wanted.map(id => 'id=' + id).join('&'));
  if (!response.ok) throw new Error('Twitch users lookup failed (' + response.status + ')');
  const { data } = await response.json();
  return (Array.isArray(data) ? data : [])
    .filter(u => VALID_ID.test(String(u.id)))
    .map(u => ({ id: String(u.id), login: String(u.login || ''), avatar: /^https:\/\//.test(u.profile_image_url || '') ? u.profile_image_url : null }));
}

export async function getBotId(env, DB) {
  if (VALID_ID.test(env.TWITCH_BOT_USER_ID || '')) return env.TWITCH_BOT_USER_ID;
  return (await DB.prepare('SELECT user_id FROM twitch_bot_identity WHERE singleton = 1').first())?.user_id ?? null;
}

// Subscribe the channel's chat, live status and title to the bot. Chat goes first: it is the one
// Twitch refuses (403) until the bot is a moderator there or the streamer approved channel:bot.
// The channel is only marked connected once every subscription is in place. Returns null when
// connected, else { type, status } for the subscription Twitch refused.
export async function connectChannel(env, DB, channel, botId) {
  for (const [type, version] of [['channel.chat.message', '1'], ['stream.online', '1'], ['stream.offline', '1'], ['channel.update', '2']]) {
    const condition = { broadcaster_user_id: channel };
    if (type === 'channel.chat.message') condition.user_id = botId;
    const response = await helix(env, '/eventsub/subscriptions', { type, version, condition, transport: {
      method: 'webhook', callback: new URL(ROOT + '/events', env.SITE_URL).href, secret: env.TWITCH_EVENTSUB_SECRET,
    } });
    if (!response.ok && response.status !== 409) {
      // Twitch's reason ("subscription missing proper authorization", ...), for the streamer and the logs.
      const reason = await response.text().then(t => { try { return JSON.parse(t).message || t; } catch { return t; } }).catch(() => '');
      console.log('twitch-bot connect refused', JSON.stringify({ channel, type, status: response.status, reason: String(reason).slice(0, 300) }));
      return { type, status: response.status, reason: String(reason).slice(0, 300) };
    }
  }
  await DB.prepare('INSERT INTO twitch_bot_channels (id) VALUES (?) ON CONFLICT DO NOTHING').bind(channel).run();
  return null;
}

function callback(env) {
  return new URL(ROOT + '/authorize/callback', env.SITE_URL).href;
}

async function authorize(req, env, DB, url, returned) {
  const player = await sessionPlayer(DB, req);
  const state = cookies(req)[STATE_COOKIE]?.split('.');
  const role = returned ? state?.[1] : url.searchParams.get('role') === 'bot' ? 'bot' : 'channel';
  if (role !== 'bot' && role !== 'channel') return json({ error: 'Twitch authorization expired.' }, 400);
  const ticket = url.searchParams.get('ticket');
  const pair = role === 'bot' && !returned && url.searchParams.get('pair') === '1';
  const admin = isAdmin(env, player);
  if (pair) {
    if (!admin) return redirect('/signin?next=' + encodeURIComponent(url.pathname + url.search));
    const key = crypto.randomUUID();
    await DB.prepare('DELETE FROM twitch_bot_authorizations WHERE expires_at < ?').bind(Date.now()).run();
    await DB.prepare('INSERT INTO twitch_bot_authorizations (hash, kind, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256(key), 'ticket', Date.now() + 300000).run();
    return json({ url: new URL(ROOT + '/authorize?role=bot&ticket=' + key, env.SITE_URL).href });
  }
  const credential = !returned ? ticket : state?.[3] === 'device' ? state[0] : null;
  if (returned && state?.[3] === 'device' && (!url.searchParams.get('code') || state[0] !== url.searchParams.get('state'))) {
    return json({ error: 'Twitch authorization expired or was cancelled.' }, 400);
  }
  let paired = false;
  if (role === 'bot' && credential && /^[0-9a-f-]{36}$/.test(credential)) {
    const result = await DB.prepare('DELETE FROM twitch_bot_authorizations WHERE hash = ? AND kind = ? AND expires_at > ?')
      .bind(await sha256(credential), returned ? 'state' : 'ticket', Date.now()).run();
    paired = result.meta.changes === 1;
    if (!paired) return json({ error: 'The bot authorization link expired or was already used.' }, 403);
  }
  if (!player && !paired) return redirect('/signin?next=' + encodeURIComponent(url.pathname + url.search));
  const linked = role === 'channel' ? await DB.prepare("SELECT subject FROM identities WHERE player_id = ? AND provider = 'twitch'").bind(player).first() : null;
  const botId = await getBotId(env, DB);
  if (role === 'bot' && !admin && !paired) return json({ error: 'Only a Rookie Gamers admin can authorize the bot account.' }, 403);
  // Not linked yet: link Twitch on Rookie Gamers, then come straight back here.
  if (role === 'channel' && botId && !returned && !linked) {
    return redirect('/auth/twitch?next=' + encodeURIComponent(ROOT + '/authorize?role=channel'));
  }
  if (role === 'channel' && (!botId || !VALID_ID.test(linked?.subject || ''))) {
    return json({ error: botId ? 'Link Twitch on Rookie Gamers first.' : 'The Rookie Gamers bot account is awaiting authorization.' }, 409);
  }
  const expected = role === 'bot' ? botId ?? 'first' : linked.subject;
  const scope = role === 'bot' ? 'user:read:chat user:write:chat user:bot' : 'channel:bot';
  // Twitch lets the bot read and post in a channel where it is a moderator, or where the streamer
  // approved it before, without the streamer's approval page. So try that first: Twitch's approval
  // page fails for some streamers ("Failed to load authorization data") before it ever comes back
  // here. Only when Twitch says the bot isn't allowed in the channel do we send them to that page.
  if (role === 'channel' && !returned && url.searchParams.get('approve') !== '1') {
    const failed = await connectChannel(env, DB, expected, botId);
    if (!failed) return redirect('/u/' + encodeURIComponent(player) + '?bot=on#twitch-bot');
    if (failed.status !== 403) return json({ error: 'Twitch subscription failed.', ...failed }, 502);
  }
  if (!returned) {
    const nonce = crypto.randomUUID();
    if (paired) await DB.prepare('INSERT INTO twitch_bot_authorizations (hash, kind, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256(nonce), 'state', Date.now() + 600000).run();
    const target = new URL(AUTH + '/authorize');
    target.search = new URLSearchParams({ client_id: env.TWITCH_BOT_CLIENT_ID, redirect_uri: callback(env), response_type: 'code', scope, state: nonce, force_verify: 'true' });
    return redirect(target.href, [setCookie(req, STATE_COOKIE, [nonce, role, expected, paired ? 'device' : ''].join('.'), 600)]);
  }
  const code = url.searchParams.get('code');
  if (!code || !state || state[0] !== url.searchParams.get('state') || state[2] !== expected) {
    return json({ error: 'Twitch authorization expired or was cancelled.' }, 400);
  }
  const exchanged = await tokenRequest(env, { grant_type: 'authorization_code', code, redirect_uri: callback(env) });
  if (!exchanged.ok) return json({ error: 'Twitch authorization failed.' }, 502);
  const { access_token } = await exchanged.json();
  const checked = await fetch(AUTH + '/validate', { headers: { authorization: 'OAuth ' + access_token }, signal: AbortSignal.timeout(2500) });
  const grant = checked.ok ? await checked.json() : null;
  if (!VALID_ID.test(grant?.user_id || '') || (expected !== 'first' && grant.user_id !== expected) ||
      !scope.split(' ').every(s => grant.scopes?.includes(s))) {
    console.log('twitch-bot authorize mismatch', JSON.stringify({ role, expected, got: grant?.user_id ?? null, scopes: grant?.scopes ?? null, validate: checked.status }));
    return json({ error: 'Authorize using the Twitch account expected for this connection.' }, 403);
  }
  if (role === 'bot') {
    await DB.prepare('INSERT INTO twitch_bot_identity (singleton, user_id) VALUES (1, ?) ON CONFLICT DO NOTHING')
      .bind(grant.user_id).run();
    if ((await getBotId(env, DB)) !== grant.user_id) return json({ error: 'Another Twitch account is already configured for this bot.' }, 409);
  }
  if (role === 'channel') {
    const failed = await connectChannel(env, DB, expected, botId);
    if (failed) return json({ error: 'Twitch subscription failed.', ...failed }, 502);
  }
  if (role === 'channel' && player) {
    return redirect('/u/' + encodeURIComponent(player) + '#twitch-bot', [setCookie(req, STATE_COOKIE, '', 0)]);
  }
  return new Response(role === 'bot' ? 'Rookie Gamers Bot authorized.' : 'Your channel is connected to Rookie Gamers Bot.', {
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', 'set-cookie': setCookie(req, STATE_COOKIE, '', 0) },
  });
}

async function eventPayload(req, secret) {
  const id = req.headers.get('twitch-eventsub-message-id');
  const at = req.headers.get('twitch-eventsub-message-timestamp');
  const signature = req.headers.get('twitch-eventsub-message-signature');
  const time = Date.parse(at || '');
  if (!id || !Number.isFinite(time) || Math.abs(Date.now() - time) > 600000 || !/^sha256=[a-f0-9]{64}$/.test(signature || '')) return null;
  const raw = new Uint8Array(await req.arrayBuffer());
  const prefix = encoder.encode(id + at);
  const bytes = new Uint8Array(prefix.length + raw.length);
  bytes.set(prefix);
  bytes.set(raw, prefix.length);
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const hash = Uint8Array.from(signature.slice(7).match(/../g), hex => parseInt(hex, 16));
  if (!await crypto.subtle.verify('HMAC', key, hash, bytes)) return null;
  try { return { data: JSON.parse(new TextDecoder().decode(raw)), at, time }; } catch { return null; }
}

async function relay(env, DB, profile) {
  const body = JSON.stringify(profile);
  const token = await signToken(DB, env, { aud: "buyyourfriends:twitch-relay", use: "twitch-relay", bodyHash: await sha256(body) }, 45);
  const response = await fetch('https://buyyourfriends.com/api/twitch', {
    method: 'POST',
    headers: { authorization: 'RG-Twitch ' + token, 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) throw new Error('BYF Twitch market relay failed (' + response.status + ')');
  return response.json();
}

export async function drainTwitchQueue(env, DB) {
  const botId = await getBotId(env, DB);
  if (!botId) return;
  const [queue, chat] = await Promise.allSettled([
    relay(env, DB, { type: 'drain' }),
    relay(env, DB, { type: 'snipe-chat' }),
  ]);
  if (chat.status === 'rejected') throw chat.reason;
  const { messages = [] } = chat.value;
  // A burst of snipes used to go out as one message each, all at once, and Twitch's chat rate
  // limit dropped most of them. Now each burst is merged into a few lines that name everyone,
  // sent one at a time per channel.
  const byChannel = new Map();
  for (const line of packSnipeChat(messages)) {
    if (!byChannel.has(line.channel)) byChannel.set(line.channel, []);
    byChannel.get(line.channel).push(line.message);
  }
  let dropped = 0;
  await Promise.all([...byChannel].map(async ([channel, lines]) => {
    const live = await DB.prepare('SELECT live FROM twitch_bot_channels WHERE id = ?')
      .bind(channel).first();
    if (!live?.live) return;
    for (const [i, message] of lines.entries()) {
      if (i) await new Promise(resolve => setTimeout(resolve, SEND_GAP_MS));
      try {
        const reply = await helix(env, '/chat/messages', {
          broadcaster_id: channel, sender_id: botId, message, for_source_only: true,
        });
        const sent = reply.ok ? (await reply.json()).data?.[0] : null;
        if (!sent?.is_sent) {
          dropped++;
          console.warn('Twitch snipe notification dropped', sent?.drop_reason?.code || reply.status);
        }
      } catch {
        dropped++;
      }
    }
  }));
  if (dropped) console.warn('Twitch snipe notifications dropped: ' + dropped);
  if (queue.status === 'rejected') throw queue.reason;
}

/** Space between chat lines in one channel, under Twitch's bot rate limit. */
const SEND_GAP_MS = 1100;
/** Twitch chat messages are capped at 500 characters. */
const CHAT_MAX = 480;
const SNIPED = /^@(\w+) sniped @(\w+)(?: from @(\w+))?\.$/;
const SNIPED_YOU = /^@(\w+) just sniped @(\w+) from you\.$/;

const names = list => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];

/**
 * Merge a channel's snipe lines into as few chat messages as fit: "@ecoay sniped @a, @b and @c
 * from @seller." for the sniper's channel, "@ecoay just sniped @a and @b from you." for the
 * seller's. Lines in any other shape go out as they are. Order is kept per group.
 */
export function packSnipeChat(messages) {
  const groups = new Map();
  const out = [];
  for (const { channel, message } of messages) {
    let m = SNIPED.exec(message);
    let key; let head; let tail;
    if (m) {
      key = channel + '|s|' + m[1] + '|' + (m[3] || '');
      head = '@' + m[1] + ' sniped ';
      tail = m[3] ? ' from @' + m[3] + '.' : '.';
    } else if ((m = SNIPED_YOU.exec(message))) {
      key = channel + '|y|' + m[1];
      head = '@' + m[1] + ' just sniped ';
      tail = ' from you.';
    } else {
      out.push({ channel, message });
      continue;
    }
    if (!groups.has(key)) groups.set(key, { channel, head, tail, targets: [] });
    groups.get(key).targets.push('@' + m[2]);
  }
  for (const { channel, head, tail, targets } of groups.values()) {
    let batch = [];
    for (const target of targets) {
      const next = [...batch, target];
      if (batch.length && (head + names(next) + tail).length > CHAT_MAX) {
        out.push({ channel, message: head + names(batch) + tail });
        batch = [target];
      } else batch = next;
    }
    if (batch.length) out.push({ channel, message: head + names(batch) + tail });
  }
  return out;
}

async function processEvent(env, DB, signed) {
  const { data, at, time } = signed;
  const { event, subscription } = data;
  const channel = event?.broadcaster_user_id;
  if (!VALID_ID.test(channel || '') || subscription?.condition?.broadcaster_user_id !== channel) return;
  const registered = await DB.prepare('SELECT live FROM twitch_bot_channels WHERE id = ?').bind(channel).first();
  if (!registered) return;
  if (subscription.type === 'channel.chat.message') {
    const botId = await getBotId(env, DB);
    const command = typeof event.message?.text === 'string' ? event.message.text.trim().toLowerCase() : '';
    if (!botId || subscription.condition.user_id !== botId ||
        event.chatter_user_id === botId ||
        (event.source_broadcaster_user_id && event.source_broadcaster_user_id !== channel) ||
        !['!addme', '!snipeme', '!pumpme'].includes(command) ||
        !VALID_ID.test(event.chatter_user_id || '') || !event.message_id) return;
    const action = command === '!snipeme' ? 'snipe' : command === '!pumpme' ? 'pump' : undefined;
    const { requestId } = await relay(env, DB, { id: event.chatter_user_id, login: event.chatter_user_login,
      name: event.chatter_user_name, at, action, broadcaster: channel, messageId: event.message_id });
    const message = !action
      ? "You're in the Buy Your Friends Twitch market. Sign in through Rookie Gamers with this Twitch account to claim your listing."
      : requestId
        ? 'BYF request ' + requestId + '. Include this code with the streamer’s configured tip or event.'
        : 'This channel has not enabled that BYF command.';
    const inserted = await DB.prepare('INSERT INTO twitch_bot_receipts (channel, message, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .bind(channel, event.message_id, time).run();
    if (!inserted.meta.changes) return;
    await DB.prepare('DELETE FROM twitch_bot_receipts WHERE at < ?').bind(Date.now() - 86400000).run();
    const reply = await helix(env, '/chat/messages', { broadcaster_id: channel, sender_id: botId,
      reply_parent_message_id: event.message_id, for_source_only: true,
      message });
    if (!reply.ok || !(await reply.json()).data?.[0]?.is_sent) console.warn('Twitch chat confirmation dropped', reply.status);
    return;
  }
  if (!['stream.online', 'stream.offline', 'channel.update'].includes(subscription.type)) return;
  const active = subscription.type !== 'stream.offline';
  const liveLookup = active ? await helix(env, '/streams?user_id=' + channel) : null;
  if (liveLookup && !liveLookup.ok) throw new Error('Twitch stream lookup failed');
  const live = liveLookup ? (await liveLookup.json()).data?.[0] : null;
  const game = live ? [live.game_name, live.title, ...(live.tags || [])].join(' ') : '';
  const wanted = /\[rg:([a-z0-9-]{1,32})\]/i.exec(live?.title || '')?.[1].toLowerCase();
  const listed = wanted ? await DB.prepare('SELECT slug FROM games WHERE slug = ? AND live = 1').bind(wanted).first() : null;
  const slug = listed?.slug || (/buy[\s_-]*your[\s_-]*friends/i.test(game) ? 'buyyourfriends' : null);
  const isLive = subscription.type === 'stream.online' || Boolean(live);
  await DB.prepare(`UPDATE twitch_bot_channels SET login = ?, display_name = ?, stream_title = ?, game_slug = ?, live = ?,
    updated_at = ?, last_live_at = CASE WHEN live = 1 AND ? = 0 THEN ? ELSE last_live_at END WHERE id = ? AND updated_at < ?`)
    .bind(event.broadcaster_user_login, event.broadcaster_user_name, live?.title ?? '', slug,
      isLive ? 1 : 0, time, isLive ? 1 : 0, time, channel, time).run();
  await relay(env, DB, { id: channel, login: event.broadcaster_user_login, name: event.broadcaster_user_name, at, live: isLive });
}

export async function twitchBotRoute(req, env, DB, url) {
  const path = url.pathname.slice(ROOT.length);
  if (path === '/streams' && req.method === 'GET') {
    const { results } = await DB.prepare(`SELECT id, login, display_name, stream_title, game_slug FROM twitch_bot_channels
       WHERE live = 1 AND game_slug IS NOT NULL ORDER BY updated_at DESC LIMIT 100`).all();
    return json({ streams: results }, 200, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=30' });
  }
  if (!env.TWITCH_BOT_CLIENT_ID || !env.TWITCH_BOT_CLIENT_SECRET || !env.TWITCH_EVENTSUB_SECRET) return json({ error: 'Twitch bot is not configured.' }, 503);
  if (path === '/status' && req.method === 'GET') return json({ ready: Boolean(await getBotId(env, DB)) });
  if ((path === '/authorize' || path === '/authorize/callback') && req.method === 'GET') {
    return authorize(req, env, DB, url, path.endsWith('/callback'));
  }
  if (path !== '/events' || req.method !== 'POST') return json({ error: 'Not found' }, 404);
  const signed = await eventPayload(req, env.TWITCH_EVENTSUB_SECRET);
  if (!signed) return json({ error: 'Invalid Twitch signature' }, 403);
  const type = req.headers.get('twitch-eventsub-message-type');
  if (type === 'webhook_callback_verification' && typeof signed.data.challenge === 'string') return new Response(signed.data.challenge);
  if (type === 'notification') await processEvent(env, DB, signed);
  if (type === 'revocation' && signed.data.subscription?.type === 'channel.chat.message') {
    await DB.prepare("UPDATE twitch_bot_channels SET live = 0, game_slug = NULL WHERE id = ?")
      .bind(signed.data.subscription.condition.broadcaster_user_id).run();
  }
  return new Response(null, { status: 204 });
}
