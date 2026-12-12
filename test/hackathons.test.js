import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate } from '../src/db.js';
import { newSession } from '../src/auth.js';

register('./md-loader.mjs', import.meta.url);
const { hackathonAdmin, castVote, tally, adminHackathonsSection } = await import('../src/hackathons.js');
const { hackathonsPage, hackathonPage } = await import('../src/hackathon-pages.js');
const { default: worker } = await import('../src/worker.js');

const A = 'p' + 'a'.repeat(20), B = 'p' + 'b'.repeat(20);
const admin = async (DB, method, path, body) => {
  const url = new URL('https://rookiegamers.test/api/admin/hackathons' + path);
  const r = await hackathonAdmin(new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), DB, url);
  return { status: r.status, j: await r.json() };
};

async function setup() {
  const DB = fakeD1(); await migrate(DB);
  const t = Date.now();
  await DB.prepare('INSERT INTO players (id, name, xp, created_at, seen_at) VALUES (?, ?, 0, ?, ?), (?, ?, 0, ?, ?)').bind(A, 'Ada', t, t, B, 'Bo', t, t).run();
  const g = (await DB.prepare('SELECT slug FROM games LIMIT 2').all()).results.map(r => r.slug);
  return { DB, g, t };
}

test('hackathons: admin setup, judge and audience votes tallied apart', async () => {
  const { DB, g, t } = await setup();
  assert.equal(g.length, 2);
  assert.equal((await admin(DB, 'POST', '', { slug: 'Bad Slug', title: 'x' })).status, 400);
  assert.equal((await admin(DB, 'POST', '', { slug: 'jam', title: 'Jam', voteOpen: t + 5000, voteClose: t })).status, 400, 'close before open');
  assert.equal((await admin(DB, 'POST', '', { slug: 'jam', title: 'Winter Jam', voteOpen: t - 1000, voteClose: t + 3600e3, published: true })).status, 200);
  const e = await admin(DB, 'POST', '/jam/entries', { games: [...g, 'nope'] });
  assert.deepEqual(e.j.entries.sort(), [...g].sort());
  assert.equal((await admin(DB, 'POST', '/jam/judges', { player: A })).status, 200);

  assert.equal((await castVote(DB, B, 'jam', { game: g[0], stars: 4 })).error, 'Play it first, then vote.');
  for (const p of [A, B]) await DB.prepare('INSERT INTO plays (id, game, player_id, started_at, last_at) VALUES (?, ?, ?, ?, ?)').bind('pl' + p, g[0], p, t, t).run();
  assert.equal((await castVote(DB, B, 'jam', { game: g[0], stars: 9 })).status, 400);
  assert.equal((await castVote(DB, B, 'jam', { game: 'nope', stars: 3 })).status, 404);
  assert.equal((await castVote(DB, B, 'jam', { game: g[0], stars: 4 })).track, 'audience');
  assert.equal((await castVote(DB, B, 'jam', { game: g[0], stars: 2 })).stars, 2, 'a vote can change');
  const j = await castVote(DB, A, 'jam', { game: g[0], stars: 5, note: 'Fun, but the jump is floaty' });
  assert.equal(j.track, 'judge');
  const tl = await tally(DB, 'jam');
  assert.deepEqual(tl.judge, [{ game: g[0], votes: 1, avg: 5 }]);
  assert.deepEqual(tl.audience, [{ game: g[0], votes: 1, avg: 2 }]);

  // Removing a judge moves their votes to the audience.
  await admin(DB, 'DELETE', '/jam/judges/' + A);
  assert.equal((await tally(DB, 'jam')).audience[0].votes, 2);

  // Closed: no more votes.
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Winter Jam', voteOpen: t - 7200e3, voteClose: t - 1000, published: true });
  assert.equal((await castVote(DB, B, 'jam', { game: g[0], stars: 3 })).error, 'Voting has closed.');

  const req = new Request('https://rookiegamers.test/hackathons');
  assert.match(await (await hackathonsPage(DB, req)).text(), /Winter Jam/);
  const page = await (await hackathonPage(DB, req, 'jam', () => false)).text();
  assert.match(page, /Results/);
  assert.match(page, /Audience pick/);
  assert.equal(await hackathonPage(DB, req, 'missing', () => false), null);
  const games = (await DB.prepare('SELECT * FROM games').all()).results;
  assert.match(await adminHackathonsSection(DB, games), /New hackathon/);

  assert.equal((await admin(DB, 'DELETE', '/jam')).status, 200);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM hackathon_votes').first()).n, 0);
});

test('hackathons: unpublished and upcoming', async () => {
  const { DB, g, t } = await setup();
  await admin(DB, 'POST', '', { slug: 'soon', title: 'Soon Jam', voteOpen: t + 3600e3, published: false });
  await admin(DB, 'POST', '/soon/entries', { games: [g[0]] });
  assert.equal((await castVote(DB, B, 'soon', { game: g[0], stars: 3 })).status, 404, 'unpublished');
  await admin(DB, 'POST', '', { slug: 'soon', title: 'Soon Jam', voteOpen: t + 3600e3, published: true });
  assert.equal((await castVote(DB, B, 'soon', { game: g[0], stars: 3 })).error, 'Voting hasn\'t opened yet.');
  const req = new Request('https://rookiegamers.test/hackathon/soon');
  assert.match(await (await hackathonPage(DB, req, 'soon', () => false)).text(), /Voting opens/);
});

test('hackathons: worker routes, admin-only API, voting needs a session', async () => {
  const { DB, g, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ADMIN_TOKEN: 'tok-' + 'x'.repeat(30), ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const go = (path, init = {}) => worker.fetch(new Request(SITE + path, init), env, { waitUntil() {} });
  const json = (method, body, h = {}) => ({ method, headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
  assert.equal((await go('/api/admin/hackathons', json('POST', { slug: 'jam', title: 'Jam' }))).status, 401);
  const auth = { authorization: 'Bearer ' + env.ADMIN_TOKEN };
  assert.equal((await go('/api/admin/hackathons', json('POST', { slug: 'jam', title: 'Jam', voteOpen: t - 1000, published: true }, auth))).status, 200);
  assert.equal((await go('/api/admin/hackathons/jam/entries', json('POST', { games: [g[0]] }, auth))).status, 200);
  assert.equal((await go('/hackathons')).status, 200);
  assert.equal((await go('/hackathon/jam')).status, 200);
  assert.equal((await go('/hackathon/nope')).status, 404);
  assert.equal((await go('/api/hackathons/jam/vote', json('POST', { game: g[0], stars: 5 }))).status, 401);
  const cookie = await newSession(DB, new Request(SITE), B);
  const sid = String(cookie).match(/rg_sid=([^;]+)/)[1];
  await DB.prepare('INSERT INTO plays (id, game, player_id, started_at, last_at) VALUES (?, ?, ?, ?, ?)').bind('plw', g[0], B, t, t).run();
  const r = await go('/api/hackathons/jam/vote', json('POST', { game: g[0], stars: 5 }, { cookie: 'rg_sid=' + sid }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).track, 'audience');
  const page = await (await go('/hackathon/jam', { headers: { cookie: 'rg_sid=' + sid } })).text();
  assert.match(page, /You voted 5 of 5/);
});

test('hackathons: unpublished entries play from /play but stay off the catalog', async () => {
  const { DB, t } = await setup();
  const SITE = 'https://rg.test', files = { 'draft/v1/index.html': '<h1>draft</h1>' };
  const env = { DB, SITE_URL: SITE, ASSETS: { fetch: async () => new Response('', { status: 404 }) },
    GAMES: { get: async k => files[k] ? { body: files[k], httpMetadata: { contentType: 'text/html' }, httpEtag: 'x' } : null } };
  const go = path => worker.fetch(new Request(SITE + path), env, { waitUntil() {} });
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, live, released_at, created_at) VALUES ('draft', 'Draft Game', 'hosted', 'dev', 0, ?, ?)").bind(t, t).run();
  await DB.prepare("INSERT INTO builds (game, version, created_at) VALUES ('draft', 'v1', ?)").bind(t).run();
  assert.equal((await go('/play/draft')).status, 404, 'not published, not entered');
  assert.equal((await go('/hosted/draft/')).status, 404);
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Jam', published: true });
  await admin(DB, 'POST', '/jam/entries', { games: ['draft'] });
  const r = await go('/play/draft');
  assert.equal(r.status, 200);
  const page = await r.text();
  assert.match(page, /Hackathon entry/);
  assert.match(page, /noindex/);
  assert.equal(await (await go('/hosted/draft/')).text(), '<h1>draft</h1>');
  assert.doesNotMatch(await (await go('/sitemap.xml')).text(), /draft/);
  // When voting closes, unpublished entries close too, unless the hackathon keeps them open.
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Jam', voteOpen: t - 7200e3, voteClose: t - 1000, published: true });
  assert.equal((await go('/play/draft')).status, 404);
  assert.match(await (await go('/hackathon/jam')).text(), /Closed/);
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Jam', voteOpen: t - 7200e3, voteClose: t - 1000, published: true, keepOpen: true });
  assert.equal((await go('/play/draft')).status, 200);
  // Unpublishing the hackathon hides the entry again.
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Jam', published: false });
  assert.equal((await go('/play/draft')).status, 404);
});
