import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
register('./md-loader.mjs', import.meta.url);
const { fakeD1 } = await import('./d1.js');
const { migrate, createPlayer } = await import('../src/db.js');
const { newSession } = await import('../src/auth.js');
const { twitchBotRoute } = await import('../src/twitch-bot.js');

const SITE = 'https://rookiegamers.com';
const env = { SITE_URL: SITE, TWITCH_BOT_CLIENT_ID: 'bot-client', TWITCH_BOT_CLIENT_SECRET: 's', TWITCH_EVENTSUB_SECRET: 'e', TWITCH_BOT_USER_ID: '1612134253' };

async function streamer() {
  const DB = fakeD1();
  await migrate(DB);
  const pid = await createPlayer(DB, { name: 'seven' });
  await DB.prepare("INSERT INTO identities (provider, subject, player_id, created_at) VALUES ('twitch', '752519260', ?, 0)").bind(pid).run();
  const cookie = (await newSession(DB, new Request(SITE), pid)).split(';')[0];
  return { DB, pid, cookie };
}

// Twitch, faked: an app token, and EventSub answering chat with `chat` and everything else 202.
async function withTwitch(chat, run) {
  const subs = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    const u = String(target);
    if (u === 'https://id.twitch.tv/oauth2/token') return Response.json({ access_token: 'app', expires_in: 3600 });
    if (u === 'https://api.twitch.tv/helix/eventsub/subscriptions') {
      const body = JSON.parse(init.body);
      subs.push(body);
      return new Response('{}', { status: body.type === 'channel.chat.message' ? chat : 202 });
    }
    throw new Error('unexpected fetch ' + u);
  };
  try { return await run(subs); } finally { globalThis.fetch = real; }
}

const press = (DB, cookie, query = '') => {
  const url = new URL(SITE + '/api/twitch-bot/authorize?role=channel' + query);
  return twitchBotRoute(new Request(url, { headers: { cookie } }), env, DB, url);
};
const connected = async DB => !!(await DB.prepare("SELECT 1 AS x FROM twitch_bot_channels WHERE id = '752519260'").first());

test('Add the bot: when Twitch already lets the bot in (a moderator there), it connects with no Twitch page', async () => {
  const { DB, pid, cookie } = await streamer();
  await withTwitch(202, async subs => {
    const res = await press(DB, cookie);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `/u/${pid}?bot=on#twitch-bot`);
    assert.deepEqual(subs.map(s => s.type), ['channel.chat.message', 'stream.online', 'stream.offline', 'channel.update']);
    assert.deepEqual(subs[0].condition, { broadcaster_user_id: '752519260', user_id: '1612134253' });
  });
  assert.equal(await connected(DB), true);
});

test('Add the bot: when Twitch refuses the bot, it goes to the approval page and marks nothing connected', async () => {
  const { DB, cookie } = await streamer();
  await withTwitch(403, async subs => {
    const res = await press(DB, cookie);
    assert.equal(res.status, 302);
    const to = new URL(res.headers.get('location'));
    assert.equal(to.origin + to.pathname, 'https://id.twitch.tv/oauth2/authorize');
    assert.equal(to.searchParams.get('scope'), 'channel:bot');
    assert.equal(subs.length, 1, 'stops at the refused chat subscription');
  });
  assert.equal(await connected(DB), false);
});

test('Add the bot: ?approve=1 goes straight to the approval page', async () => {
  const { DB, cookie } = await streamer();
  await withTwitch(202, async subs => {
    const res = await press(DB, cookie, '&approve=1');
    assert.match(res.headers.get('location'), /^https:\/\/id\.twitch\.tv\/oauth2\/authorize\?/);
    assert.equal(subs.length, 0);
  });
});
