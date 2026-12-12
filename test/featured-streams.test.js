import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
register('./md-loader.mjs', import.meta.url);
const { featuredStreams, isBYF, streamView, _reset } = await import('../src/featured-streams.js');
const { fakeD1 } = await import('./d1.js');

const env = { TWITCH_BOT_CLIENT_ID: 'unit-test', TWITCH_BOT_CLIENT_SECRET: 'unit-test-secret' };
const stream = (login, extra) => ({ user_login: login, user_name: login.toUpperCase(), title: 'chill', game_name: 'Just Chatting', viewer_count: 5,
  thumbnail_url: `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login}-{width}x{height}.jpg`, tags: [], ...extra });

test('Buy Your Friends streams are spotted by category, title, tag or rg tag', () => {
  assert.ok(isBYF(stream('a', { game_name: 'Buy Your Friends' })));
  assert.ok(isBYF(stream('a', { title: 'buying friends on buyyourfriends!' })));
  assert.ok(isBYF(stream('a', { tags: ['BuyYourFriends'] })));
  assert.ok(isBYF(stream('a', { title: 'market day [rg:buyyourfriends]' })));
  assert.ok(!isBYF(stream('a')));
  assert.equal(streamView(stream('bad login!')), null);
  assert.equal(streamView(stream('x', { thumbnail_url: 'https://evil.example/a.jpg' })).thumb, null);
  assert.match(streamView(stream('x')).thumb, /-640x360\.jpg$/);
});

test('connected live channels and the category merge, deduped, most watched first', async () => {
  _reset();
  const DB = fakeD1();
  DB.raw.exec(`CREATE TABLE twitch_bot_channels (id TEXT PRIMARY KEY, login TEXT, display_name TEXT, stream_title TEXT, game_slug TEXT, live INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, last_live_at INTEGER)`);
  DB.raw.exec(`INSERT INTO twitch_bot_channels (id, game_slug, live) VALUES ('1','buyyourfriends',1), ('2','buyyourfriends',1), ('3',NULL,1)`);
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    url = String(url); calls.push(url);
    if (url.includes('/oauth2/token')) return Response.json({ access_token: 't', expires_in: 3600 });
    if (url.includes('/games?')) return Response.json({ data: [{ id: '99' }] });
    if (url.includes('game_id=99')) return Response.json({ data: [stream('big', { game_name: 'Buy Your Friends', viewer_count: 50 }), stream('one', { game_name: 'Buy Your Friends', viewer_count: 9 })] });
    if (url.includes('user_id=1')) return Response.json({ data: [stream('one', { title: 'Buy Your Friends grind', viewer_count: 9 }), stream('two', { viewer_count: 1 })] });
    return new Response('nope', { status: 404 });
  };
  try {
    const out = await featuredStreams(env, DB);
    assert.deepEqual(out.map(s => s.login), ['big', 'one']);
    assert.ok(calls.some(u => u.includes('user_id=1&user_id=2')) && !calls.some(u => u.includes('user_id=3')));
    const n = calls.length;
    await featuredStreams(env, DB);
    assert.equal(calls.length, n, 'second call is served from memory');
  } finally { globalThis.fetch = real; _reset(); }
});

test('no Twitch keys: no streams, no calls', async () => {
  _reset();
  assert.deepEqual(await featuredStreams({}, fakeD1()), []);
});
