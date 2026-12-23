import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, ensureSchema, liveGames, invalidateGamesCache, createPlayer, getGame } from '../src/db.js';
import { edgeCache, invalidateCache, clearLocalCache } from '../src/cache.js';
import { engagement, frontPage, topScores, submitScore } from '../src/play.js';
import { updateGame } from '../src/dev.js';
import { discover } from '../src/community.js';
import { register } from 'node:module';
register('./md-loader.mjs', import.meta.url);
const { page } = await import('../src/pages.js');

function makeMockCache() {
  const store = new Map();
  let matches = 0, puts = 0, deletes = 0;
  return {
    store,
    stats: () => ({ matches, puts, deletes, size: store.size }),
    async match(key) {
      matches++;
      const hit = store.get(String(key));
      return hit ? hit.clone() : undefined;
    },
    async put(key, res) {
      puts++;
      store.set(String(key), res.clone());
    },
    async delete(key) {
      deletes++;
      return store.delete(String(key));
    },
  };
}

async function withMockCaches(cache, fn) {
  const prev = globalThis.caches;
  globalThis.caches = cache ? { default: cache } : undefined;
  try { return await fn(); } finally {
    if (prev === undefined) delete globalThis.caches;
    else globalThis.caches = prev;
  }
}

function counted(DB) {
  let n = 0;
  const queries = [];
  const wrapped = {
    ...DB,
    prepare: q => { n++; queries.push(q); return DB.prepare(q); },
  };
  return { DB: wrapped, count: () => n, queries };
}

test('edgeCache shares hits via caches.default, deduplicates in-flight misses, and supports waitUntil + invalidation', async () => {
  const DB = fakeD1();
  const mock = makeMockCache();
  let calls = 0;
  const waited = [];
  const ctx = { waitUntil: p => waited.push(p) };

  await withMockCaches(mock, async () => {
    const [a, b] = await Promise.all([
      edgeCache(DB, 'test-key', 60, async () => { calls++; return { ok: 1 }; }, ctx),
      edgeCache(DB, 'test-key', 60, async () => { calls++; return { ok: 1 }; }, ctx),
    ]);
    assert.deepEqual(a, { ok: 1 });
    assert.deepEqual(b, { ok: 1 });
    assert.equal(calls, 1);
    assert.equal(waited.length, 1);
    await Promise.all(waited);
    assert.equal(mock.stats().puts, 1);

    // A fresh isolate (clear local memo) still hits caches.default with 0 fn calls.
    clearLocalCache(DB);
    const c = await edgeCache(DB, 'test-key', 60, async () => { calls++; return { ok: 2 }; });
    assert.deepEqual(c, { ok: 1 });
    assert.equal(calls, 1);

    // Invalidation clears both isolate memo and caches.default.
    await invalidateCache(DB, 'test-key');
    const d = await edgeCache(DB, 'test-key', 60, async () => { calls++; return { ok: 3 }; });
    assert.deepEqual(d, { ok: 3 });
    assert.equal(calls, 2);
  });
});

test('edgeCache degrades safely when caches is undefined or throws', async () => {
  const DB = fakeD1();
  await withMockCaches(null, async () => {
    const v = await edgeCache(DB, 'no-cache', 60, async () => ({ v: 42 }));
    assert.deepEqual(v, { v: 42 });
  });
  const broken = {
    match: async () => { throw new Error('cache read failed'); },
    put: async () => { throw new Error('cache write failed'); },
    delete: async () => { throw new Error('cache delete failed'); },
  };
  await withMockCaches(broken, async () => {
    const v = await edgeCache(DB, 'broken-cache', 60, async () => ({ v: 99 }));
    assert.deepEqual(v, { v: 99 });
  });
});

test('engagement() uses covering index range SEARCH on plays_recent_v2 and preserves numeric-looking text slugs', async () => {
  const DB = fakeD1();
  await migrate(DB);
  const plan = DB.raw.prepare(
    'EXPLAIN QUERY PLAN SELECT game, COUNT(*) AS plays, COUNT(DISTINCT COALESCE(player_id, id)) AS players, SUM(ms) AS ms FROM plays WHERE started_at > ? GROUP BY +game'
  ).all().map(r => r.detail).join(' | ');
  assert.match(plan, /SEARCH plays USING COVERING INDEX plays_recent_v2 \(started_at>\?\)/);
  assert.doesNotMatch(plan, /SCAN plays/);

  const t = Date.now();
  DB.raw.prepare(
    "INSERT INTO plays (id, game, player_id, started_at, ms, last_at) VALUES ('pl1','2048','p1',?,60000,?), ('pl2','2048',NULL,?,30000,?), ('pl3','dodge','p1',?,120000,?), ('pl4','dodge','p1',?,10000,?)"
  ).run(t - 1000, t, t - 2000, t, t - 3000, t, t - 40 * 86400000, t - 40 * 86400000);

  const stats = await engagement(DB);
  assert.deepEqual(stats['2048'], { plays: 2, players: 2, ms: 90000, perPlayer: 45000 });
  assert.deepEqual(stats['dodge'], { plays: 1, players: 1, ms: 120000, perPlayer: 120000 });
});

test('frontPage() and liveGames() share edge cache via caches.default and invalidate on updateGame()', async () => {
  const DB = fakeD1();
  await migrate(DB);
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, live, released_at, created_at) VALUES ('dodge','Dodge','hosted','me',1,0,0), ('race','Race','hosted','me',1,0,0)").run();
  await DB.prepare("UPDATE games SET live = 0 WHERE slug NOT IN ('dodge','race')").run();
  const mock = makeMockCache();

  await withMockCaches(mock, async () => {
    const c1 = counted(DB);
    const first = await frontPage(c1.DB);
    assert.deepEqual(first.map(g => g.slug), ['dodge', 'race']);
    assert.equal(c1.count(), 2); // liveGames + engagement

    // Second call on a brand-new DB wrapper (simulating another isolate) hits caches.default with 0 D1 reads.
    const c2 = counted(DB);
    const second = await frontPage(c2.DB);
    assert.deepEqual(second.map(g => g.slug), ['dodge', 'race']);
    assert.equal(c2.count(), 0);

    // Featuring a game invalidates live-games cache immediately.
    await updateGame(DB, null, 'race', { featured: true }, true);
    const c3 = counted(DB);
    const third = await frontPage(c3.DB);
    assert.deepEqual(third.map(g => g.slug), ['race', 'dodge']);
    assert.equal(c3.count(), 1); // only liveGames refetched; engagement stayed cached!
  });
});

test('topScores() caches public boards in caches.default, never caches friends boards, and invalidates on submitScore()', async () => {
  const DB = fakeD1();
  await migrate(DB);
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, live, released_at, created_at) VALUES ('dodge','Dodge','hosted','me',1,0,0)").run();
  const g = await getGame(DB, 'dodge');
  const p1 = await createPlayer(DB, { name: 'ada' });
  const p2 = await createPlayer(DB, { name: 'bo' });
  await submitScore(DB, g, p1, 100, { trusted: true });
  const mock = makeMockCache();

  await withMockCaches(mock, async () => {
    const c1 = counted(DB);
    const r1 = await topScores(c1.DB, g, 'all', 10, null);
    assert.equal(r1.length, 1);
    assert.equal(r1[0].score, 100);
    assert.equal(c1.count(), 1);

    // Edge cache hit on another isolate
    const c2 = counted(DB);
    const r2 = await topScores(c2.DB, g, 'all', 10, null);
    assert.equal(r2[0].score, 100);
    assert.equal(c2.count(), 0);

    // Friends board is private and never hits or writes caches.default
    const putsBefore = mock.stats().puts;
    const c3 = counted(DB);
    const rf = await topScores(c3.DB, g, 'all', 10, [p1, p2]);
    assert.equal(rf.length, 1);
    assert.equal(c3.count(), 1);
    assert.equal(mock.stats().puts, putsBefore);

    // Submitting a higher score invalidates the cached public board
    await submitScore(DB, g, p2, 250, { trusted: true });
    const c4 = counted(DB);
    const r3 = await topScores(c4.DB, g, 'all', 10, null);
    assert.equal(r3[0].score, 250);
    assert.equal(c4.count(), 1);
  });
});

test('discover() caches anonymous responses in caches.default and never caches signed-in responses', async () => {
  const DB = fakeD1();
  await migrate(DB);
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, multiplayer, live, released_at, created_at) VALUES ('arena','Arena','hosted','me',1,1,0,0)").run();
  const g = await getGame(DB, 'arena');
  const p1 = await createPlayer(DB, { name: 'ada' });
  const mock = makeMockCache();

  await withMockCaches(mock, async () => {
    const c1 = counted(DB);
    await discover(c1.DB, g, null);
    assert.ok(c1.count() > 0);

    const c2 = counted(DB);
    await discover(c2.DB, g, null);
    assert.equal(c2.count(), 0);

    const putsBefore = mock.stats().puts;
    const c3 = counted(DB);
    await discover(c3.DB, g, p1);
    assert.ok(c3.count() > 0);
    assert.equal(mock.stats().puts, putsBefore);
  });
});

test('ensureSchema does NOT run migrate() on transient D1 read errors', async () => {
  let batchCalls = 0;
  const throttled = {
    prepare: () => ({
      bind() { return this; },
      first: async () => { throw new Error('D1_ERROR: Too many requests (overloaded)'); },
      run: async () => { throw new Error('should not run DDL on transient read error'); },
      all: async () => ({ results: [] }),
    }),
    batch: async () => { batchCalls++; return []; },
  };
  await assert.rejects(ensureSchema(throttled, 'v99'), /overloaded/i);
  assert.equal(batchCalls, 0);
});

test('profilePage runs plays JOIN games only once (no duplicate query)', async () => {
  const DB = fakeD1();
  await migrate(DB);
  const pid = await createPlayer(DB, { name: 'ada' });
  const c = counted(DB);
  const res = await page('/u/' + pid, new URL('https://rg.test/u/' + pid), { SITE_URL: 'https://rg.test' }, c.DB, new Request('https://rg.test/u/' + pid));
  assert.equal(res.status, 200);
  const playsJoinQueries = c.queries.filter(q => /FROM plays pl JOIN games g/i.test(q));
  assert.equal(playsJoinQueries.length, 1);
  const distinctGameQueries = c.queries.filter(q => /COUNT(DISTINCT game) AS n FROM plays/i.test(q));
  assert.equal(distinctGameQueries.length, 0);
});
