import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, sha256 } from '../src/db.js';
import { apiV1, apiPortal } from '../src/api.js';
import { signToken } from '../src/tokens.js';
import { deleteAccount } from '../src/account.js';
import { friendAction, befriend } from '../src/friends.js';
import * as social from '../src/social.js';

register('./md-loader.mjs', import.meta.url);
const { page } = await import('../src/pages.js');

const env = { SITE_URL: 'https://rookiegamers.com', ADMIN_PLAYERS: '' };
const id = c => 'p' + c.repeat(20);
const [A, B, C, D, E, F] = ['a', 'b', 'c', 'd', 'e', 'f'].map(id);
const GAME = 'duel', OTHER = 'puzzle';

async function setup() {
  const DB = fakeD1(); await migrate(DB);
  const t = Date.now();
  for (const [pid, name] of [[A, 'Ada'], [B, 'Bo'], [C, 'Cy'], [D, 'Di'], [E, 'Ed'], [F, 'Fay']]) await DB.prepare('INSERT INTO players (id, name, xp, created_at, seen_at) VALUES (?, ?, 0, ?, ?)').bind(pid, name, t, t - 30 * 86400000).run();
  for (const [slug, title] of [[GAME, 'Duel'], [OTHER, 'Puzzle']]) await DB.prepare("INSERT INTO games (slug, title, kind, url, origins, developer, multiplayer, live, released_at, created_at) VALUES (?, ?, 'linked', 'https://duel.test/', '[\"https://duel.test\"]', 'Dev', 1, 1, ?, ?)").bind(slug, title, t, t).run();
  return DB;
}
const play = (DB, pid, ms, game = GAME, last = Date.now()) => DB.prepare('INSERT INTO plays (id, game, player_id, started_at, ms, last_at) VALUES (?, ?, ?, ?, ?, ?)').bind('pl' + Math.random().toString(16).slice(2), game, pid, last - ms, ms, last).run();

test('profile stats: hours, most played, last two weeks, now playing', async () => {
  const DB = await setup();
  const old = Date.now() - 40 * 86400000;
  await play(DB, A, 5 * 3600000, OTHER, old);
  await play(DB, A, 90 * 60000);
  const st = await social.profileStats(DB, A);
  assert.equal(st.totalMinutes, 390);
  assert.equal(st.recentMinutes, 90);
  assert.equal(st.gameCount, 2);
  assert.equal(st.mostPlayed.slug, OTHER);
  assert.deepEqual(st.recent.map(g => g.slug), [GAME]);
  assert.deepEqual(st.nowPlaying, { slug: GAME, title: 'Duel' });
  assert.equal(st.online, true);
});

test('encounters: only players who were in the game count; recently played with', async () => {
  const DB = await setup();
  assert.equal((await social.recordEncounters(DB, GAME, A, [B])).status, 403, 'reporter must have played');
  await play(DB, A, 60000); await play(DB, B, 60000);
  const r = await social.recordEncounters(DB, GAME, A, [B, C, A, 'junk']);
  assert.equal(r.recorded, 1, 'C never played, A is self');
  await social.recordEncounters(DB, GAME, B, [A]);
  assert.equal((await DB.prepare('SELECT n FROM encounters').first()).n, 1, 'both sides reporting one match counts once');
  const recent = await social.recentlyPlayedWith(DB, A);
  assert.deepEqual(recent.map(p => [p.name, p.game.slug, p.state]), [['Bo', GAME, 'none']]);
});

test('suggestions: mutual friends, played together, same games, with reasons; hide and privacy', async () => {
  const DB = await setup();
  // A's friends B and C are both friends with D: 2 mutual. E played a match with A. F plays the same game a lot.
  await befriend(DB, A, B); await befriend(DB, A, C); await befriend(DB, B, D); await befriend(DB, C, D);
  await play(DB, A, 3600000); await play(DB, E, 600000); await play(DB, F, 4 * 3600000);
  await social.recordEncounters(DB, GAME, A, [E]);
  let s = await social.suggestFriends(DB, A, { game: GAME });
  const by = Object.fromEntries(s.map(x => [x.name, x]));
  assert.ok(!by.Bo && !by.Cy && !by.Ada, 'no friends or self');
  assert.ok(by.Di.reasons.includes('2 mutual friends'));
  assert.ok(by.Ed.reasons.some(r => r.startsWith('Played Duel with you')));
  assert.ok(by.Fay.reasons.includes('Also plays Duel'));
  assert.equal(s[0].name, 'Ed', 'a real match ranks first');
  // Hidden players go; pending requests go; players hidden from Find players only show if met.
  await social.hideSuggestion(DB, A, D);
  await friendAction(DB, A, F, 'add');
  await DB.prepare('UPDATE players SET discoverable = 0 WHERE id = ?').bind(E).run();
  s = await social.suggestFriends(DB, A, { game: GAME });
  assert.deepEqual(s.map(x => x.name), ['Ed']);
  await DB.prepare('DELETE FROM encounters').run();
  assert.deepEqual(await social.suggestFriends(DB, A), []);
});

test('search: by name and profile link, respects Find players setting except for friends', async () => {
  const DB = await setup();
  await DB.prepare("UPDATE players SET name = 'Bob', discoverable = 0 WHERE id = ?").bind(B).run();
  await DB.prepare("UPDATE players SET name = 'Bobby' WHERE id = ?").bind(C).run();
  assert.deepEqual((await social.searchPlayers(DB, A, 'bo')).map(p => p.name), ['Bobby']);
  await befriend(DB, A, B);
  assert.deepEqual((await social.searchPlayers(DB, A, 'bo')).map(p => [p.name, p.state]).sort(), [['Bob', 'friends'], ['Bobby', 'none']]);
  assert.equal((await social.searchPlayers(DB, D, `https://rookiegamers.com/u/${B}`))[0].name, 'Bob', 'exact link always works');
  assert.deepEqual(await social.searchPlayers(DB, A, 'b'), []);
});

test('SDK endpoints, profile page, and account deletion', async () => {
  const DB = await setup();
  await befriend(DB, A, B); await befriend(DB, B, C);
  await play(DB, A, 3600000); await play(DB, C, 600000); await play(DB, B, 600000, OTHER);
  const tok = await signToken(DB, env, { sub: A, aud: GAME, name: 'Ada' });
  const call = async (method, path, body, auth = true) => {
    const url = new URL('https://rookiegamers.com/api/v1' + path);
    const r = await apiV1(new Request(url, { method, headers: { 'content-type': 'application/json', ...(auth ? { authorization: 'Bearer ' + tok } : {}) }, body: body && JSON.stringify(body) }), env, DB, url);
    return { status: r.status, j: await r.json() };
  };
  assert.equal((await call('GET', `/friends/suggest?game=${GAME}`, null, false)).status, 401);
  const sg = await call('GET', `/friends/suggest?game=${GAME}`);
  assert.equal(sg.j.suggestions[0].name, 'Cy');
  assert.equal((await call('POST', '/friends/met', { game: GAME, players: [C] })).j.recorded, 1);
  assert.equal((await call('GET', `/friends/recent?game=${GAME}`)).j.players[0].name, 'Cy');
  assert.equal((await call('GET', `/friends/search?game=${GAME}&q=Cy`, null, false)).j.players.length, 1, 'guests can search');
  assert.equal((await call('POST', '/friends/hide', { game: GAME, player: C })).j.ok, true);
  assert.equal((await call('GET', `/friends?game=${GAME}`)).j.friends[0].nowPlaying.slug, OTHER, 'friends list says what they are playing');
  const pr = await call('GET', `/players/${C}?profile=1&game=${GAME}`);
  assert.deepEqual([pr.j.state, pr.j.mutual.count, pr.j.stats.gameCount], ['none', 1, 1]);
  // The web profile.
  const sid = 'tok-a-0123456789abcdefghijk';
  await DB.prepare('INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, ?)').bind(await sha256(sid), A, Date.now()).run();
  const get = async path => { const url = new URL('https://rookiegamers.com' + path); return (await page(url.pathname, url, { ...env, ASSETS: { fetch: async () => new Response('', { status: 404 }) } }, DB, new Request(url, { headers: { cookie: `rg_sid=${sid}` } }))).text(); };
  const own = await get('/u/' + A);
  for (const bit of ['Hours played', 'Most played', 'Recent activity', 'Recently played with', 'id="findQ"']) assert.ok(own.includes(bit), bit);
  const theirs = await get('/u/' + C);
  assert.ok(theirs.includes('1 mutual friend'));
  const purl = new URL('https://rookiegamers.com/api/friends/search?q=Bo');
  assert.equal((await (await apiPortal(new Request(purl, { headers: { cookie: `rg_sid=${sid}` } }), env, DB, purl)).json()).players[0].name, 'Bo');
  await deleteAccount(DB, C);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM encounters').first()).n, 0);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM friend_hides').first()).n, 0);
});

test('friends hub: presence groups, sent requests, activity feed, nav badge, browsing counts as online', async () => {
  const DB = await setup();
  const t = Date.now();
  await befriend(DB, A, B); await befriend(DB, A, C); await befriend(DB, B, D);
  await play(DB, B, 30 * 60000);                                  // B in a game now
  await DB.prepare('UPDATE players SET seen_at = ? WHERE id = ?').bind(t, C).run(); // C browsing
  await friendAction(DB, A, E, 'add');                             // A asked E
  await friendAction(DB, F, A, 'add');                             // F asked A
  await DB.prepare("INSERT INTO reviews (game, player_id, score, text, created_at, updated_at) VALUES (?, ?, 9, '', ?, ?)").bind(GAME, C, t, t).run();
  const g = await social.friendsPresence(DB, A);
  assert.deepEqual([g.inGame.map(f => f.name), g.online.map(f => f.name), g.offline.length], [['Bo'], ['Cy'], 0]);
  assert.deepEqual((await social.sentRequests(DB, A)).map(f => f.name), ['Ed']);
  assert.equal(await social.requestCount(DB, A), 1);
  const feed = await social.friendActivity(DB, A);
  const kinds = feed.map(i => `${i.player.name}:${i.kind}`);
  for (const k of ['Bo:played', 'Cy:rated', 'Bo:friended']) assert.ok(kinds.includes(k), k);
  assert.equal(feed.find(i => i.kind === 'friended').other.name, 'Di');
  // The page and the nav.
  const sid = 'tok-a-0123456789abcdefghijk';
  await DB.prepare('INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, ?)').bind(await sha256(sid), A, t).run();
  const url = new URL('https://rookiegamers.com/friends');
  const res = await page(url.pathname, url, { ...env, ASSETS: { fetch: async () => new Response('', { status: 404 }) } }, DB, new Request(url, { headers: { cookie: `rg_sid=${sid}` } }));
  const h = await res.text();
  for (const bit of ['Friend requests', 'In game', 'Playing Duel', 'Online', 'Sent requests (1)', 'Friend activity', 'rated', 'is now friends with', 'href="/friends" aria-current="page">Friends <span class="badge"']) assert.ok(h.includes(bit), bit);
  assert.ok((await DB.prepare('SELECT seen_at FROM players WHERE id = ?').bind(A).first()).seen_at > t - 1000, 'viewing a page marks the player online');
  const out = await page(url.pathname, url, env, DB, new Request(url));
  assert.equal(out.status, 302);
});

test('public profiles show SceneSpot but no other linked social accounts', async () => {
  const DB = await setup();
  const t = Date.now();
  await DB.prepare("INSERT INTO identities (provider, subject, player_id, profile, created_at) VALUES ('scenespot', 's1', ?, ?, ?), ('x', 'x1', ?, ?, ?)").bind(B, JSON.stringify({ handle: 'bo_spot' }), t, B, JSON.stringify({ handle: 'bo_on_x' }), t).run();
  const url = new URL('https://rookiegamers.com/u/' + B);
  const h = await (await page(url.pathname, url, { ...env, ASSETS: { fetch: async () => new Response('', { status: 404 }) } }, DB, new Request(url))).text();
  assert.ok(h.includes('SceneSpot · @bo_spot'));
  assert.ok(!h.includes('bo_on_x'));
  const pr = await social.profileFor(DB, B);
  assert.deepEqual(pr.scenespot, { linked: true, handle: 'bo_spot' });
  assert.ok(!JSON.stringify(pr).includes('bo_on_x'));
});
