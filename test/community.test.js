import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, sha256, getGame } from '../src/db.js';
import { apiV1, apiPortal, apiDev } from '../src/api.js';
import { signToken } from '../src/tokens.js';
import { deleteAccount } from '../src/account.js';
import { friendAction } from '../src/friends.js';
import * as cm from '../src/community.js';

register('./md-loader.mjs', import.meta.url);
const { page } = await import('../src/pages.js');

const env = { SITE_URL: 'https://rookiegamers.com', ADMIN_PLAYERS: '' };
const A = 'p' + 'a'.repeat(20), B = 'p' + 'b'.repeat(20), C = 'p' + 'c'.repeat(20), DEV = 'p' + 'd'.repeat(20);
const GAME = 'arena';

let shared;
async function setup() {
  if (!shared) { shared = fakeD1(); await migrate(shared); }
  const DB = shared, t = Date.now();
  for (const tb of ['friends', 'plays', 'reviews', 'comments', 'feedback', 'lfg', 'match_invites', 'sessions', 'developers']) await DB.prepare(`DELETE FROM ${tb}`).run();
  await DB.prepare('DELETE FROM players').run();
  await DB.prepare("DELETE FROM games WHERE slug = ?").bind(GAME).run();
  for (const [id, name] of [[A, 'Ada'], [B, 'Bo'], [C, 'Cy'], [DEV, 'Dev']]) await DB.prepare('INSERT INTO players (id, name, xp, created_at, seen_at) VALUES (?, ?, 0, ?, ?)').bind(id, name, t, t).run();
  await DB.prepare("INSERT INTO games (slug, title, kind, url, origins, developer, multiplayer, owner_id, live, released_at, created_at) VALUES (?, 'Arena', 'linked', 'https://arena.test/', '[\"https://arena.test\"]', 'Dev', 1, ?, 1, ?, ?)").bind(GAME, DEV, t, t).run();
  await DB.prepare('INSERT INTO developers (player_id, name, created_at, approved_at) VALUES (?, ?, ?, ?)').bind(DEV, 'Dev', t, t).run();
  return DB;
}
const play = (DB, pid, ms, last = Date.now()) => DB.prepare('INSERT INTO plays (id, game, player_id, started_at, ms, last_at) VALUES (?, ?, ?, ?, ?, ?)').bind('pl' + Math.random().toString(16).slice(2), GAME, pid, last - ms, ms, last).run();
const game = DB => getGame(DB, GAME);

test('reviews: need 5 minutes of play, one per player, Rookie Meter and award', async () => {
  const DB = await setup();
  const g = await game(DB);
  assert.equal((await cm.saveReview(DB, g, A, { score: 9 })).status, 403, 'not before playing');
  await play(DB, A, 6 * 60000);
  assert.equal((await cm.saveReview(DB, g, A, { score: 11 })).status, 400);
  assert.equal((await cm.saveReview(DB, g, DEV, { score: 10 })).status, 403, 'not your own game');
  let r = await cm.saveReview(DB, g, A, { score: 9, text: 'So good <b>' });
  assert.equal(r.ok, true);
  assert.equal(r.review.text, 'So good b', 'angle brackets dropped');
  r = await cm.saveReview(DB, g, A, { score: 4 });
  assert.equal(r.summary.count, 1, 'rating again changes it');
  assert.equal(r.summary.meter, 0);
  assert.equal(r.summary.verdict, 'Mid');
  // Ten ratings, nine of them 7+: 90% -> gold.
  const t = Date.now();
  for (let i = 0; i < 10; i++) await DB.prepare('INSERT OR REPLACE INTO reviews (game, player_id, score, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(GAME, 'px' + i, i === 0 ? 3 : 8, '', t, t).run();
  await DB.prepare('DELETE FROM reviews WHERE player_id = ?').bind(A).run();
  const s = await cm.reviewSummary(DB, GAME);
  assert.deepEqual([s.count, s.meter, s.verdict, s.award.id], [10, 90, 'GG', 'gold']);
  assert.equal(s.average, 7.5);
  // The developer hides one: it stops counting.
  assert.equal((await cm.hideReview(DB, g, 'px0', A)).status, 403);
  assert.equal((await cm.hideReview(DB, g, 'px0', DEV)).ok, true);
  assert.equal((await cm.reviewSummary(DB, GAME)).count, 9);
  assert.equal((await cm.reviewSummary(DB, GAME)).award, null, 'under 10 ratings, no award');
});

test('comments: replies stay one level, rate limit, delete and hide', async () => {
  const DB = await setup();
  const g = await game(DB);
  assert.equal((await cm.addComment(DB, g, A, { text: ' ' })).status, 400);
  const c1 = (await cm.addComment(DB, g, A, { text: 'First!' })).comment;
  assert.equal((await cm.addComment(DB, g, A, { text: 'Again' })).status, 429, '15 seconds between comments');
  const r1 = (await cm.addComment(DB, g, B, { text: 'Reply', parent: c1.id })).comment;
  const r2 = (await cm.addComment(DB, g, DEV, { text: 'Thanks', parent: r1.id })).comment;
  assert.equal(r2.parent, c1.id, 'a reply to a reply hangs off the top comment');
  assert.equal(r2.developer, true);
  let list = await cm.listComments(DB, GAME);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].replies.map(r => r.text), ['Reply', 'Thanks']);
  assert.equal((await cm.removeComment(DB, r1.id, C)).status, 403);
  assert.equal((await cm.removeComment(DB, r1.id, DEV)).hidden, true, 'the developer hides');
  assert.equal((await cm.removeComment(DB, c1.id, A)).ok, true, 'the author deletes, replies go too');
  list = await cm.listComments(DB, GAME);
  assert.equal(list.length, 0);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 0);
});

test('feedback: player sends, developer inbox, status and reply the player sees', async () => {
  const DB = await setup();
  const g = await game(DB);
  assert.equal((await cm.sendFeedback(DB, g, A, { kind: 'bug', text: 'hi' })).status, 400);
  const sent = await cm.sendFeedback(DB, g, A, { kind: 'bug', text: 'Crashes on level 3', context: { level: 3, ua: 'x', nested: { a: 1 } } });
  assert.equal(sent.ok, true);
  await cm.sendFeedback(DB, g, B, { kind: 'idea', text: 'Add a 4 player mode' });
  const box = await cm.inbox(DB, DEV);
  assert.equal(box.new, 2);
  assert.equal(box.items.find(f => f.kind === 'bug').context.level, 3);
  assert.equal(box.items.find(f => f.kind === 'bug').player.name, 'Ada');
  assert.equal((await cm.inbox(DB, A)).items.length, 0, 'only the owner sees it');
  assert.equal((await cm.updateFeedback(DB, A, sent.id, { status: 'fixed' })).status, 403);
  assert.equal((await cm.updateFeedback(DB, DEV, sent.id, { status: 'nope' })).status, 400);
  await cm.updateFeedback(DB, DEV, sent.id, { status: 'fixed', reply: 'Fixed today' });
  const mine = await cm.myFeedback(DB, GAME, A);
  assert.deepEqual([mine[0].status, mine[0].reply], ['fixed', 'Fixed today']);
  assert.equal((await cm.inbox(DB, DEV, { status: 'open' })).items.length, 1);
  assert.equal((await cm.inbox(DB, DEV, { kind: 'idea' })).items.length, 1);
  // Through the developer API with the session.
  const tok = 'tok-dev-0123456789abcdefghij';
  await DB.prepare('INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, ?)').bind(await sha256(tok), DEV, Date.now()).run();
  const url = new URL('https://rookiegamers.com/api/dev/inbox?status=open');
  const res = await apiDev(new Request(url, { headers: { cookie: `rg_sid=${tok}` } }), env, DB, url);
  assert.equal((await res.json()).items.length, 1);
});

test('find players: looking, online, regulars, friends, mutuals and hiding from strangers', async () => {
  const DB = await setup();
  const g = await game(DB);
  await play(DB, B, 20 * 60000);                     // online now, a regular
  await play(DB, C, 15 * 60000, Date.now() - 3600000); // a regular, not online
  await friendAction(DB, A, C, 'add'); await friendAction(DB, C, A, 'accept');
  await friendAction(DB, C, B, 'add'); await friendAction(DB, B, C, 'accept');
  assert.equal((await cm.setLooking(DB, g, B, { note: 'Need 1 for 2v2', room: 'bad room!' })).status, 400);
  await cm.setLooking(DB, g, B, { note: 'Need 1 for 2v2', room: 'r1', minutes: 15 });
  let d = await cm.discover(DB, g, A);
  assert.deepEqual(d.looking.map(p => [p.name, p.room, p.mutual, p.state]), [['Bo', 'r1', 1, 'none']]);
  assert.deepEqual(d.online.map(p => p.name), ['Bo']);
  assert.deepEqual(d.regulars.map(p => p.name), ['Bo'], 'friends (Cy) are not suggested');
  assert.deepEqual(d.friends.map(f => [f.name, f.plays, f.playingNow]), [['Cy', true, false]]);
  // Guests see the lists too, without friend info.
  d = await cm.discover(DB, g, null);
  assert.equal(d.looking.length, 1);
  assert.equal(d.me, null);
  // Bo hides from strangers: gone from online/regulars and the looking list for Ada, still shown to friend Cy.
  await DB.prepare('UPDATE players SET discoverable = 0 WHERE id = ?').bind(B).run();
  d = await cm.discover(DB, g, A);
  assert.deepEqual([d.looking.length, d.online.length, d.regulars.length], [0, 0, 0]);
  assert.equal((await cm.discover(DB, g, C)).looking.length, 1);
  await cm.setLooking(DB, g, B, { off: true });
  assert.equal((await cm.discover(DB, g, C)).looking.length, 0);
});

test('match invites: friends only, accept gives the room, presence on rg.friends.list', async () => {
  const DB = await setup();
  const g = await game(DB);
  assert.equal((await cm.sendInvite(DB, g, A, { player: B, room: 'r9' })).status, 403, 'not friends yet');
  await friendAction(DB, A, B, 'add'); await friendAction(DB, B, A, 'accept');
  const inv = (await cm.sendInvite(DB, g, A, { player: B, room: 'r9', text: 'Rematch?' })).invite;
  const again = (await cm.sendInvite(DB, g, A, { player: B, room: 'r10' })).invite;
  const mine = await cm.myInvites(DB, B, GAME);
  assert.deepEqual(mine.map(i => [i.id, i.room, i.from.name]), [[again.id, 'r10', 'Ada']], 'a new invite replaces the open one');
  assert.equal((await cm.answerInvite(DB, B, inv.id, 'accept')).status, 404);
  assert.equal((await cm.answerInvite(DB, A, again.id, 'accept')).status, 404, 'only the invited player answers');
  assert.deepEqual(await cm.answerInvite(DB, B, again.id, 'accept'), { status: 200, ok: true, game: GAME, room: 'r10', from: A, accepted: true });
  assert.equal((await cm.sentInvites(DB, A, GAME))[0].status, 'accepted');
  // The SDK side: a player token for the game.
  await play(DB, B, 60000);
  const tok = await signToken(DB, env, { sub: A, aud: GAME, name: 'Ada' });
  const call = async (method, path, body) => {
    const url = new URL('https://rookiegamers.com/api/v1' + path);
    const r = await apiV1(new Request(url, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: body && JSON.stringify(body) }), env, DB, url);
    return { status: r.status, j: await r.json() };
  };
  const fr = await call('GET', `/friends?game=${GAME}`);
  assert.deepEqual(fr.j.friends.map(f => [f.name, f.online, f.playingNow]), [['Bo', true, true]]);
  assert.equal((await call('POST', '/match', { game: GAME, player: B, room: 'x1' })).j.ok, true);
  assert.equal((await call('GET', `/players?game=${GAME}`)).j.online[0].name, 'Bo');
  assert.equal((await call('POST', '/feedback', { game: GAME, kind: 'bug', text: 'Lag in room x1', context: { data: { room: 'x1' } } })).j.ok, true);
  assert.equal((await call('POST', '/reviews', { game: GAME, score: 8 })).status, 403, 'needs playtime');
  assert.equal((await call('GET', `/reviews?game=${GAME}`)).j.summary.count, 0);
  assert.equal((await call('POST', '/comments', { game: GAME, text: 'gg' })).j.ok, true);
  const url = new URL(`https://rookiegamers.com/api/v1/comments?game=${GAME}`);
  assert.equal((await (await apiV1(new Request(url), env, DB, url)).json()).comments.length, 1, 'anyone can read comments');
  const noTok = new URL('https://rookiegamers.com/api/v1/looking');
  assert.equal((await apiV1(new Request(noTok, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ game: GAME }) }), env, DB, noTok)).status, 401);
});

test('game page shows the score, comments, the report button and Find players; deleting an account cleans up', async () => {
  const DB = await setup();
  const g = await game(DB);
  await play(DB, A, 6 * 60000);
  await cm.saveReview(DB, g, A, { score: 8, text: 'Fun with friends' });
  await cm.addComment(DB, g, B, { text: 'Who wants to play?' });
  const tok = 'tok-a-0123456789abcdefghijk';
  await DB.prepare('INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, ?)').bind(await sha256(tok), A, Date.now()).run();
  const url = new URL(`https://rookiegamers.com/play/${GAME}`);
  const htmlText = await (await page(url.pathname, url, { ...env, ASSETS: { fetch: async () => new Response('', { status: 404 }) } }, DB, new Request(url, { headers: { cookie: `rg_sid=${tok}` } }))).text();
  for (const bit of ['100%', 'Rookie Meter', 'Fun with friends', 'Who wants to play?', 'id="fbBtn"', 'id="findPlayers"', 'id="rateForm"', '/community.js'] ) assert.ok(htmlText.includes(bit), bit);
  assert.ok(!htmlText.includes('aggregateRating'), 'search engines get the rating from 3 ratings up');
  // Portal API: report from the page, then the comment author deletes their account.
  const purl = new URL(`https://rookiegamers.com/api/games/${GAME}/feedback`);
  const r = await apiPortal(new Request(purl, { method: 'POST', headers: { 'content-type': 'application/json', cookie: `rg_sid=${tok}` }, body: JSON.stringify({ kind: 'bug', text: 'Button stuck' }) }), env, DB, purl);
  assert.equal(r.status, 200);
  await deleteAccount(DB, A);
  assert.equal((await cm.reviewSummary(DB, GAME)).count, 0);
  assert.equal((await DB.prepare('SELECT player_id FROM feedback').first()).player_id, null, 'reports stay, without the player');
});
