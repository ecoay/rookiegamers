import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, dayKey, DAY, createPlayer, getGame } from '../src/db.js';
import { gameEvent, engagement, frontPage } from '../src/play.js';
import { deleteAccount } from '../src/account.js';

function makeMockCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const k = typeof req === 'string' ? req : req.url;
      const v = store.get(k);
      return v ? v.clone() : undefined;
    },
    async put(req, res) {
      const k = typeof req === 'string' ? req : req.url;
      store.set(k, res.clone());
    },
    async delete(req) {
      const k = typeof req === 'string' ? req : req.url;
      return store.delete(k);
    },
  };
}

async function withMockCaches(mock, fn) {
  const had = 'caches' in globalThis;
  const prev = globalThis.caches;
  Object.defineProperty(globalThis, 'caches', { value: { default: mock }, configurable: true, writable: true });
  try { return await fn(); }
  finally {
    if (had) Object.defineProperty(globalThis, 'caches', { value: prev, configurable: true, writable: true });
    else delete globalThis.caches;
  }
}

test('play_daily uses PRIMARY KEY range SEARCH, plays_last_at covers last_at DESC, and plays_recent_v2 is dropped', async () => {
  const DB = fakeD1();
  await migrate(DB);

  const engPlan = DB.raw.prepare(
    'EXPLAIN QUERY PLAN SELECT game, SUM(plays) AS plays, SUM(players) AS players, SUM(ms) AS ms FROM play_daily WHERE day >= ? GROUP BY game'
  ).all().map(r => r.detail).join(' | ');
  assert.match(engPlan, /SEARCH play_daily USING PRIMARY KEY \(day>\?\)/);
  assert.doesNotMatch(engPlan, /SCAN play_daily/);

  const lastAtPlan = DB.raw.prepare(
    'EXPLAIN QUERY PLAN SELECT game, player_id, started_at, ms, last_at FROM plays WHERE last_at > ? ORDER BY last_at DESC LIMIT ?'
  ).all().map(r => r.detail).join(' | ');
  assert.match(lastAtPlan, /SEARCH plays USING COVERING INDEX plays_last_at \(last_at>\?\)/);
  assert.doesNotMatch(lastAtPlan, /SCAN plays/);
  assert.doesNotMatch(lastAtPlan, /TEMP B-TREE/);

  const idx = DB.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'plays'").all().map(r => r.name);
  assert.ok(idx.includes('plays_last_at'), 'plays_last_at index exists');
  assert.ok(!idx.includes('plays_recent_v2'), 'superseded plays_recent_v2 index is dropped');
});

test('migrate() atomically backfills play_daily from pre-existing plays and is idempotent on re-run', async () => {
  const DB = fakeD1();
  // Simulate an existing pre-rollup database with plays rows across multiple days (signed-in, anonymous, >30d old).
  DB.raw.exec(`
    CREATE TABLE plays (id TEXT PRIMARY KEY, game TEXT NOT NULL, player_id TEXT, ref TEXT, started_at INTEGER NOT NULL,
      ms INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL);
    CREATE INDEX plays_recent_v2 ON plays(started_at, game, player_id, id, ms);
  `);
  const t = Date.now();
  const d0 = t - 1000;            // today
  const d2 = t - 2 * DAY;         // 2 days ago
  const d40 = t - 40 * DAY;       // 40 days ago (outside 30d window)

  DB.raw.prepare(`INSERT INTO plays (id, game, player_id, started_at, ms, last_at) VALUES
    ('pl1', 'dodge', 'p1', ?, 60000, ?),
    ('pl2', 'dodge', 'p1', ?, 30000, ?),
    ('pl3', 'dodge', NULL, ?, 15000, ?),
    ('pl4', 'dodge', 'p1', ?, 45000, ?),
    ('pl5', 'dodge', 'p2', ?, 99999, ?),
    ('pl6', 'race',  'p2', ?, 20000, ?)
  `).run(d0, d0, d0, d0, d0, d0, d2, d2, d40, d40, d0, d0);

  await migrate(DB);

  // Backfill marker recorded and old plays_recent_v2 dropped.
  const marker = await DB.prepare("SELECT value FROM meta WHERE key = 'play_daily_backfill'").first();
  assert.equal(marker?.value, '1');

  // Verify daily rows directly.
  const todayRow = await DB.prepare('SELECT plays, players, ms FROM play_daily WHERE day = ? AND game = ?').bind(dayKey(d0), 'dodge').first();
  assert.deepEqual({ ...todayRow }, { plays: 3, players: 2, ms: 105000 }); // p1 counted once + 1 anon
  const d2Row = await DB.prepare('SELECT plays, players, ms FROM play_daily WHERE day = ? AND game = ?').bind(dayKey(d2), 'dodge').first();
  assert.deepEqual({ ...d2Row }, { plays: 1, players: 1, ms: 45000 });

  // engagement() sums the last 30 days and excludes the 40-day-old row.
  // p1 played dodge on two different days -> 2 player-days + 1 anon = 3 daily active players.
  const stats = await engagement(DB);
  assert.deepEqual(stats.dodge, { plays: 4, players: 3, ms: 150000, perPlayer: 50000 });
  assert.deepEqual(stats.race, { plays: 1, players: 1, ms: 20000, perPlayer: 20000 });

  // New play after migration, then re-running migrate() must NOT double-count or wipe new increments.
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, live, released_at, created_at) VALUES ('dodge','Dodge','hosted','me',1,0,0)").run();
  const g = await getGame(DB, 'dodge');
  await gameEvent(DB, g, { type: 'loaded', playerId: 'p1' }); // same day as d0 -> p1 already in play_daily_players!
  await migrate(DB);

  const afterRow = await DB.prepare('SELECT plays, players, ms FROM play_daily WHERE day = ? AND game = ?').bind(dayKey(d0), 'dodge').first();
  assert.deepEqual({ ...afterRow }, { plays: 4, players: 2, ms: 105000 });
});

test('gameEvent() incrementally updates play_daily for signed-in, repeat, anonymous, mid-play claim, and beat/stop ms', async () => {
  const DB = fakeD1();
  await migrate(DB);
  await DB.prepare("INSERT INTO games (slug, title, kind, developer, live, released_at, created_at) VALUES ('dodge','Dodge','hosted','me',1,0,0), ('race','Race','hosted','me',1,0,0)").run();
  await DB.prepare("UPDATE games SET live = 0 WHERE slug NOT IN ('dodge','race')").run();

  const dodge = await getGame(DB, 'dodge');
  const p1 = await createPlayer(DB, { name: 'ada' });
  const p2 = await createPlayer(DB, { name: 'bo' });
  const today = dayKey();

  // 1. Signed-in first play of day
  const { play: pl1 } = await gameEvent(DB, dodge, { type: 'loaded', playerId: p1 });
  // 2. Same player, second play same day -> plays +1, players +0
  await gameEvent(DB, dodge, { type: 'loaded', playerId: p1 });
  // 3. Second distinct player same day -> plays +1, players +1
  await gameEvent(DB, dodge, { type: 'loaded', playerId: p2 });
  // 4. Anonymous guest play -> plays +1, players +1
  const { play: anon1 } = await gameEvent(DB, dodge, { type: 'loaded' });

  let row = await DB.prepare('SELECT plays, players, ms FROM play_daily WHERE day = ? AND game = ?').bind(today, 'dodge').first();
  assert.deepEqual({ ...row }, { plays: 4, players: 3, ms: 0 });

  // 5. Guest anon1 signs in mid-play as p1 (who ALREADY played today) -> deduplicates overcounted player!
  await gameEvent(DB, dodge, { type: 'start', play: anon1, playerId: p1 });
  row = await DB.prepare('SELECT plays, players, ms FROM play_daily WHERE day = ? AND game = ?').bind(today, 'dodge').first();
  assert.deepEqual({ ...row }, { plays: 4, players: 2, ms: 0 });

  // 6. Another guest signs in mid-play as a brand-new player p3 (first play today) -> players count stays exact!
  const p3 = await createPlayer(DB, { name: 'cy' });
  const { play: anon2 } = await gameEvent(DB, dodge, { type: 'loaded' });
  await gameEvent(DB, dodge, { type: 'start', play: anon2, playerId: p3 });
  // Subsequent load by p3 today does not double-count p3.
  await gameEvent(DB, dodge, { type: 'loaded', playerId: p3 });
  row = await DB.prepare('SELECT plays, players, ms FROM play_daily WHERE day = ? AND game = ?').bind(today, 'dodge').first();
  assert.deepEqual({ ...row }, { plays: 6, players: 3, ms: 0 });

  // 7. Heartbeat / stop ms increment (clamped to <= 5 min per beat)
  await DB.prepare('UPDATE plays SET last_at = last_at - 60000 WHERE id = ?').bind(pl1).run();
  const beatRes = await gameEvent(DB, dodge, { type: 'beat', play: pl1, playerId: p1 });
  assert.ok(beatRes.ms >= 60000 && beatRes.ms < 62000);

  // Oversized gap (10 min) clamps to 5 min (300000 ms)
  await DB.prepare('UPDATE plays SET last_at = last_at - 600000 WHERE id = ?').bind(pl1).run();
  const stopRes = await gameEvent(DB, dodge, { type: 'stop', play: pl1, playerId: p1 });
  assert.equal(stopRes.ms - beatRes.ms, 300000);

  row = await DB.prepare('SELECT plays, players, ms FROM play_daily WHERE day = ? AND game = ?').bind(today, 'dodge').first();
  assert.equal(row.plays, 6);
  assert.equal(row.players, 3);
  assert.equal(row.ms, stopRes.ms);

  // 8. Midnight boundary: ms delta attributes to row.started_at UTC day, not current day
  const yesterdayTs = Date.now() - DAY;
  const yesterdayKey = dayKey(yesterdayTs);
  await DB.prepare("INSERT INTO plays (id, game, player_id, started_at, ms, last_at) VALUES ('pl_yest', 'race', ?, ?, 0, ?)").bind(p1, yesterdayTs, Date.now() - 30000).run();
  await DB.prepare("INSERT INTO play_daily (day, game, plays, players, ms) VALUES (?, 'race', 1, 1, 0)").bind(yesterdayKey).run();
  await gameEvent(DB, await getGame(DB, 'race'), { type: 'stop', play: 'pl_yest', playerId: p1 });
  const yestRow = await DB.prepare('SELECT ms FROM play_daily WHERE day = ? AND game = ?').bind(yesterdayKey, 'race').first();
  assert.ok(yestRow.ms >= 30000 && yestRow.ms < 32000);
  const todayRace = await DB.prepare('SELECT ms FROM play_daily WHERE day = ? AND game = ?').bind(today, 'race').first();
  assert.equal(todayRace, null);

  // 9. frontPage() ranks by perPlayer from play_daily and uses caches.default
  const mock = makeMockCache();
  await withMockCaches(mock, async () => {
    const games = await frontPage(DB);
    assert.deepEqual(games.map(g => g.slug), ['dodge', 'race']);
    assert.equal(games[0].stats.plays, 6);
    assert.equal(games[0].stats.players, 3);
    assert.equal(games[0].stats.ms, stopRes.ms);
  });

  // 10. deleteAccount() removes player's rows from play_daily_players
  const del = await deleteAccount(DB, p3);
  assert.equal(del.ok, true);
  const leftover = await DB.prepare('SELECT * FROM play_daily_players WHERE actor = ?').bind(p3).all();
  assert.equal(leftover.results.length, 0);
});
