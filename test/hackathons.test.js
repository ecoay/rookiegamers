import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate } from '../src/db.js';
import { newSession } from '../src/auth.js';

register('./md-loader.mjs', import.meta.url);
const { hackathonAdmin, castVote, tally, adminHackathonsSection, adminHackathonQueue } = await import('../src/hackathons.js');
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
  assert.match(page, /Your vote<\/span><span class="vst">★★★★★/);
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

test('hackathons: players pitch hackathons and enter their own games; admins approve', async () => {
  const { DB, g, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ADMIN_PLAYERS: A, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const sidOf = async p => String(await newSession(DB, new Request(SITE), p)).match(/rg_sid=([^;]+)/)[1];
  const [sa, sb] = [await sidOf(A), await sidOf(B)];
  const go = (path, sid, body) => worker.fetch(new Request(SITE + path, body ? { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'rg_sid=' + sid }, body: JSON.stringify(body) } : { headers: sid ? { cookie: 'rg_sid=' + sid } : {} }), env, { waitUntil() {} });
  // B pitches one.
  assert.equal((await go('/api/hackathons', null, { title: 'x' })).status, 401, 'needs a session');
  assert.equal((await go('/api/hackathons', sb, { title: 'Tiny Jam', blurb: 'short' })).status, 400);
  const r = await go('/api/hackathons', sb, { title: 'Tiny Jam!', blurb: 'Make a game smaller than a room.', submitClose: t + 3600e3, voteClose: t + 86400e3 });
  assert.equal(r.status, 200);
  const { slug } = await r.json();
  assert.equal(slug, 'tiny-jam');
  assert.doesNotMatch(await (await go('/hackathons')).text(), /Tiny Jam/, 'not listed until approved');
  assert.equal((await go('/hackathon/tiny-jam')).status, 404, 'hidden from others');
  assert.match(await (await go('/hackathon/tiny-jam', sb)).text(), /Waiting for review/, 'the pitcher can see it');
  assert.match(await (await go('/hackathons', sb)).text(), /Your hackathons/);
  assert.match(await adminHackathonQueue(DB), /Hackathon: Tiny Jam!/);
  await admin(DB, 'POST', '/tiny-jam/review', { status: 'approved' });
  assert.match(await (await go('/hackathons')).text(), /Tiny Jam/);

  // B enters a game they own; it waits for approval.
  await DB.prepare('UPDATE games SET owner_id = ? WHERE slug = ?').bind(B, g[0]).run();
  assert.equal((await go('/api/hackathons/tiny-jam/enter', sb, { game: g[1] })).status, 403, 'not their game');
  assert.equal((await go('/api/hackathons/tiny-jam/enter', sb, { game: g[0] })).status, 200);
  assert.equal((await go('/api/hackathons/tiny-jam/enter', sb, { game: g[0] })).status, 409);
  assert.match(await (await go('/hackathon/tiny-jam', sb)).text(), /Waiting for approval/);
  assert.equal((await castVote(DB, A, 'tiny-jam', { game: g[0], stars: 5 })).status, 404, 'pending entries take no votes');
  // Saving the admin form with nothing ticked leaves the request alone.
  await admin(DB, 'POST', '/tiny-jam/entries', { games: [] });
  assert.equal((await DB.prepare("SELECT status FROM hackathon_entries WHERE game = ?").bind(g[0]).first()).status, 'pending');
  await admin(DB, 'POST', '/tiny-jam/entries/' + g[0], { status: 'approved' });
  assert.equal((await DB.prepare("SELECT status FROM hackathon_entries WHERE game = ?").bind(g[0]).first()).status, 'approved');
  // Entries close before voting does.
  await DB.prepare('UPDATE hackathons SET submit_close = ? WHERE slug = ?').bind(t - 1000, 'tiny-jam').run();
  await DB.prepare('UPDATE games SET owner_id = ? WHERE slug = ?').bind(B, g[1]).run();
  assert.equal((await go('/api/hackathons/tiny-jam/enter', sb, { game: g[1] })).status, 403, 'entries closed');
  assert.match(await (await go('/hackathon/tiny-jam')).text(), /Entries closed/);

  // A rejected pitch tells the pitcher why.
  const r2 = await (await go('/api/hackathons', sb, { title: 'Bad Jam', blurb: 'Something we will not run.', submitClose: t + 3600e3, voteClose: t + 86400e3 })).json();
  await admin(DB, 'POST', '/' + r2.slug + '/review', { status: 'rejected', note: 'Too close to Tiny Jam' });
  assert.match(await (await go('/hackathon/' + r2.slug, sb)).text(), /Too close to Tiny Jam/);
});

test('hackathons: jam length counts to entries close, voting shown on its own', async () => {
  const { DB, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const go = path => worker.fetch(new Request(SITE + path), env, { waitUntil() {} });
  const d = 86400e3;
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Jam', voteOpen: t - d, submitClose: t + 4 * d, voteClose: t + 11 * d, published: true });
  for (const page of [await (await go('/hackathon/jam')).text(), await (await go('/hackathons')).text()]) {
    assert.match(page, /5-day jam/);
    assert.match(page, /7 days of voting/);
    assert.doesNotMatch(page, /12-day jam/);
  }
});

test('hackathons: approve a review-queue game for a hackathon only; vote-for-my-entry share link', async () => {
  const { DB, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const go = (path, sid) => worker.fetch(new Request(SITE + path, sid ? { headers: { cookie: 'rg_sid=' + sid } } : {}), env, { waitUntil() {} });
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, owner_id, live, review, review_version, released_at, created_at) VALUES ('snack', 'Snack Game', 'hosted', 'dev', ?, 0, 'pending', 'v1', ?, ?)").bind(B, t, t).run();
  await DB.prepare("INSERT INTO builds (game, version, created_at) VALUES ('snack', 'v1', ?)").bind(t).run();
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Snack Jam', voteOpen: t - 1000, submitClose: t + 86400e3, voteClose: t + 7 * 86400e3, published: true });
  const { reviewQueue } = await import('../src/dev.js');
  assert.equal((await reviewQueue(DB, env)).length, 1);
  assert.equal((await admin(DB, 'POST', '/jam/add/snack', {})).status, 200);
  assert.equal((await reviewQueue(DB, env)).length, 0, 'left the main review queue');
  const g = await DB.prepare("SELECT live, review FROM games WHERE slug = 'snack'").first();
  assert.equal(g.live, 0, 'not on the main site');
  assert.equal((await go('/play/snack')).status, 200, 'plays from the hackathon');
  // The share link previews the entry with its vote count.
  const r = await go('/hackathon/jam/e/snack');
  assert.equal(r.status, 200);
  const page = await r.text();
  assert.match(page, /og:title" content="Vote for Snack Game in Snack Jam"/);
  assert.match(page, /0 votes so far\. I need your vote: every vote counts!/);
  assert.equal((await go('/hackathon/jam/e/nope')).status, 404);
  // The developer sees a share button on their own entry.
  const sid = String(await newSession(DB, new Request(SITE), B)).match(/rg_sid=([^;]+)/)[1];
  assert.match(await (await go('/hackathon/jam', sid)).text(), /Get votes: share/);
});

test('hackathons: developers enter with their API key (HTTP and MCP), never publishing', async () => {
  const { DB, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  await DB.prepare('INSERT INTO developers (player_id, name, created_at) VALUES (?, ?, 0)').bind(B, 'Bo').run();
  const { createKey } = await import('../src/dev.js');
  const key = await createKey(DB, B, 'ai');
  const call = (method, path, body) => worker.fetch(new Request(SITE + path, { method, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, owner_id, live, released_at, created_at) VALUES ('raid', 'Raid', 'hosted', 'Bo', ?, 0, ?, ?)").bind(B, t, t).run();
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Snack Jam', voteOpen: t - 1000, submitClose: t + 86400e3, voteClose: t + 7 * 86400e3, published: true });
  const list = await (await call('GET', '/api/dev/hackathons')).json();
  assert.deepEqual(list.open.map(h => h.slug), ['jam']);
  const r = await call('POST', '/api/dev/games/raid/hackathon', { hackathon: 'jam' });
  assert.equal(r.status, 200);
  assert.equal((await DB.prepare("SELECT status FROM hackathon_entries WHERE game = 'raid'").first()).status, 'pending');
  assert.equal((await DB.prepare("SELECT live FROM games WHERE slug = 'raid'").first()).live, 0);
  assert.equal((await call('POST', '/api/dev/games/raid/hackathon', { hackathon: 'jam' })).status, 409);
  // MCP: the same through enter_hackathon.
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, owner_id, live, released_at, created_at) VALUES ('raid2', 'Raid 2', 'hosted', 'Bo', ?, 0, ?, ?)").bind(B, t, t).run();
  const rpc = await (await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'enter_hackathon', arguments: { slug: 'raid2', hackathon: 'jam' } } })).json();
  assert.match(rpc.result.content[0].text, /waiting for approval/);
  const tools = await (await call('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  assert.ok(tools.result.tools.some(x => x.name === 'list_hackathons'));
});

test('hackathons: playtesters earn gems (capped, never for their own game); entry play page shows the hackathon', async () => {
  const { DB, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ASSETS: { fetch: async () => new Response('', { status: 404 }) }, GAMES: { get: async () => null } };
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Snack Jam', voteOpen: t - 1000, submitClose: t + 86400e3, voteClose: t + 7 * 86400e3, published: true });
  const games = [];
  for (let i = 0; i < 7; i++) {
    const s = 'g' + i;
    await DB.prepare("INSERT INTO games (slug, title, kind, url, developer, owner_id, live, released_at, created_at) VALUES (?, ?, 'linked', 'https://example.com/', 'dev', ?, 1, ?, ?)").bind(s, 'Game ' + i, i === 6 ? A : B, t, t).run();
    await DB.prepare('INSERT INTO plays (id, player_id, game, started_at, last_at) VALUES (?, ?, ?, ?, ?)').bind('pl' + i, A, s, t, t).run().catch(async () => DB.prepare('INSERT INTO plays (player_id, game, started_at) VALUES (?, ?, ?)').bind(A, s, t).run());
    games.push(s);
  }
  await admin(DB, 'POST', '/jam/entries', { games });
  const gems = async () => (await DB.prepare('SELECT gems FROM players WHERE id = ?').bind(A).first()).gems;
  const g0 = await gems();
  let r = await castVote(DB, A, 'jam', { game: 'g0', stars: 4, note: 'Loved the river level, jump felt floaty' });
  assert.equal(r.gems, 30);
  r = await castVote(DB, A, 'jam', { game: 'g0', stars: 5, note: 'Loved the river level, jump felt floaty!' });
  assert.equal(r.gems, 0, 'once per entry');
  assert.equal((await castVote(DB, A, 'jam', { game: 'g6', stars: 5 })).gems, 0, 'not for your own game');
  for (const s of ['g1', 'g2', 'g3', 'g4']) await castVote(DB, A, 'jam', { game: s, stars: 3, note: 'Solid little game, needs sound' });
  assert.equal(await gems() - g0, 100, 'capped at 100 a day');
  const page = await (await worker.fetch(new Request(SITE + '/play/g5'), env, { waitUntil() {} })).text();
  assert.match(page, /Hackathon entry in <a href="\/hackathon\/jam">Snack Jam<\/a>/);
  assert.match(page, /Back to the hackathon/);
});

test('hackathons: developers withdraw their own entry; admins remove any entry', async () => {
  const { DB, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const sidOf = async p => String(await newSession(DB, new Request(SITE), p)).match(/rg_sid=([^;]+)/)[1];
  const sb = await sidOf(B), sa = await sidOf(A);
  const go = (path, sid, body) => worker.fetch(new Request(SITE + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'rg_sid=' + sid }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  await DB.prepare("INSERT INTO games (slug, title, kind, url, developer, owner_id, live, released_at, created_at) VALUES ('wrong', 'Wrong', 'linked', 'https://example.com/', 'Bo', ?, 0, ?, ?), ('other', 'Other', 'linked', 'https://example.com/', 'Bo', ?, 0, ?, ?)").bind(B, t, t, B, t, t).run();
  await admin(DB, 'POST', '', { slug: 'jam', title: 'Jam', voteOpen: t - 1000, submitClose: t + 86400e3, voteClose: t + 7 * 86400e3, published: true });
  await admin(DB, 'POST', '/jam/entries', { games: ['wrong', 'other'] });
  await DB.prepare("INSERT INTO hackathon_votes (hackathon, game, player_id, track, stars, note, at) VALUES ('jam', 'wrong', ?, 'audience', 4, '', ?)").bind(A, t).run();
  assert.equal((await go('/api/hackathons/jam/withdraw', sa, { game: 'wrong' })).status, 403, 'not their game');
  assert.equal((await go('/api/hackathons/jam/withdraw', sb, { game: 'wrong' })).status, 200);
  assert.equal(await DB.prepare("SELECT 1 FROM hackathon_entries WHERE game = 'wrong'").first(), null);
  assert.equal(await DB.prepare("SELECT 1 FROM hackathon_votes WHERE game = 'wrong'").first(), null);
  assert.equal((await DB.prepare("SELECT live FROM games WHERE slug = 'wrong'").first()).live, 0, 'game unchanged');
  assert.equal((await admin(DB, 'DELETE', '/jam/entries/other')).status, 200);
  assert.equal(await DB.prepare("SELECT 1 FROM hackathon_entries WHERE game = 'other'").first(), null);
});

test('hackathons: admin picks the winner and runners-up; closed pages show them first, past hackathons on the hub', async () => {
  const { DB, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const go = path => worker.fetch(new Request(SITE + path), env, { waitUntil() {} });
  for (const [s, title] of [['w1', 'Winner Game'], ['w2', 'Silver Game'], ['w3', 'Other Game']]) await DB.prepare("INSERT INTO games (slug, title, kind, url, developer, live, released_at, created_at) VALUES (?, ?, 'linked', 'https://example.com/', 'dev', 0, ?, ?)").bind(s, title, t, t).run();
  await admin(DB, 'POST', '', { slug: 'old', title: 'Old Jam', voteOpen: t - 9 * 86400e3, voteClose: t - 86400e3, published: true });
  await admin(DB, 'POST', '/old/entries', { games: ['w1', 'w2', 'w3'] });
  assert.equal((await admin(DB, 'POST', '/old/place/w1', { place: 9 })).status, 400);
  await admin(DB, 'POST', '/old/place/w2', { place: 1 });
  await admin(DB, 'POST', '/old/place/w1', { place: 1 });
  assert.equal((await DB.prepare("SELECT place FROM hackathon_entries WHERE game = 'w2'").first()).place, null, 'one winner');
  await admin(DB, 'POST', '/old/place/w2', { place: 2 });
  const page = await (await go('/hackathon/old')).text();
  assert.ok(page.indexOf('The winner') < page.indexOf('Runners-up') && page.indexOf('Runners-up') < page.indexOf('Other competitors'));
  assert.match(page, /🏆 Winner/);
  assert.match(page, /Winner Game/);
  assert.equal((await go('/play/w1')).status, 200, 'placed entries stay playable');
  assert.equal((await go('/play/w3')).status, 404, 'others close with the voting');
  const hub = await (await go('/hackathons')).text();
  assert.match(hub, /Past hackathons/);
  assert.match(hub, /<b>Winner Game<\/b> by dev/);
  assert.match(hub, /2nd place: Silver Game/);
});

test('hackathons: the hub playtest list shows only running hackathons', async () => {
  const { DB, t } = await setup();
  const SITE = 'https://rg.test', env = { DB, SITE_URL: SITE, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  for (const [s, title] of [['oldg', 'Old Entry Game'], ['newg', 'New Entry Game']]) await DB.prepare("INSERT INTO games (slug, title, kind, url, developer, live, released_at, created_at) VALUES (?, ?, 'linked', 'https://example.com/', 'dev', 1, ?, ?)").bind(s, title, t, t).run();
  await admin(DB, 'POST', '', { slug: 'old', title: 'Old Jam', voteOpen: t - 9 * 86400e3, voteClose: t - 86400e3, published: true });
  await admin(DB, 'POST', '/old/entries', { games: ['oldg'] });
  let hub = await (await worker.fetch(new Request(SITE + '/hackathons'), env, { waitUntil() {} })).text();
  const pt0 = hub.slice(hub.indexOf('id="playtest"'));
  assert.doesNotMatch(pt0.slice(0, pt0.indexOf('</section>')), /Old Entry Game/);
  await admin(DB, 'POST', '', { slug: 'new', title: 'New Jam', voteOpen: t - 1000, voteClose: t + 86400e3, published: true });
  await admin(DB, 'POST', '/new/entries', { games: ['newg'] });
  hub = await (await worker.fetch(new Request(SITE + '/hackathons'), env, { waitUntil() {} })).text();
  const pt = hub.slice(hub.indexOf('id="playtest"'));
  assert.match(pt.slice(0, pt.indexOf('</section>')), /New Entry Game/);
  assert.doesNotMatch(pt.slice(0, pt.indexOf('</section>')), /Old Entry Game/);
});
