import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, createPlayer } from '../src/db.js';
import { attachIdentity } from '../src/auth.js';
import { socialFor } from '../src/api.js';
import { xBackfillSql, X_MAPPING_SQL, checkRow } from '../src/x-backfill.js';

let n = 0;
const ids = () => { let i = 0; return p => p + String(++i + n * 100).padStart(20, '0').replace(/[^0-9a-f]/g, 'a'); };
const run = (DB, sql) => DB.raw.exec(sql);
const AT = 1764800000000;

async function setup() {
  const DB = fakeD1();
  await migrate(DB);
  return DB;
}

test('makes the account an X sign-in makes: named with the @, X identity, link gems', async () => {
  const DB = await setup();
  run(DB, xBackfillSql([{ xId: '1567182810691026945', handle: '@MrMidnightDawn' }], { at: AT, newId: ids(), hue: () => 200 }));
  const map = (await DB.prepare(X_MAPPING_SQL).all()).results;
  assert.equal(map.length, 1);
  assert.equal(map[0].xId, '1567182810691026945');
  assert.equal(map[0].name, 'MrMidnightDawn');
  const p = await DB.prepare('SELECT * FROM players WHERE id = ?').bind(map[0].playerId).first();
  assert.equal(p.gems, 50);
  assert.equal(p.email, null);
  assert.equal(p.adult_at, null);
  assert.deepEqual(await socialFor(DB, p.id), { x: { id: '1567182810691026945', handle: 'MrMidnightDawn' } });
  const gems = (await DB.prepare('SELECT reason, ref, amount FROM gems WHERE player_id = ?').bind(p.id).all()).results;
  assert.deepEqual(gems.map(g => ({ ...g })), [{ reason: 'link', ref: 'x', amount: 50 }]);
});

test('their first real X sign-in lands in the same account, no duplicate, no second gems', async () => {
  const DB = await setup();
  run(DB, xBackfillSql([{ xId: '42', handle: 'dana' }], { at: AT, newId: ids() }));
  const before = (await DB.prepare(X_MAPPING_SQL).all()).results[0].playerId;
  const pid = await attachIdentity(DB, { provider: 'x', subject: '42', profile: { name: 'Dana', handle: 'dana_new', picture: null }, allowNew: true });
  assert.equal(pid, before);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM players').first()).n, 1);
  assert.equal((await DB.prepare('SELECT gems FROM players WHERE id = ?').bind(pid).first()).gems, 50);
  assert.equal((await socialFor(DB, pid)).x.handle, 'dana_new');
});

test('running again changes nothing, and an X id that already has an account keeps it', async () => {
  const DB = await setup();
  const mine = await createPlayer(DB, { name: 'Real Name' });
  await attachIdentity(DB, { provider: 'x', subject: '7', profile: { handle: 'seven' }, current: mine });
  const rows = [{ xId: '7', handle: 'seven' }, { xId: '8', handle: 'eight' }];
  n = 1; run(DB, xBackfillSql(rows, { at: AT, newId: ids() }));
  const once = (await DB.prepare('SELECT id, name, gems FROM players ORDER BY id').all()).results.map(r => ({ ...r }));
  n = 2; run(DB, xBackfillSql(rows, { at: AT + 1, newId: ids() }));
  const twice = (await DB.prepare('SELECT id, name, gems FROM players ORDER BY id').all()).results.map(r => ({ ...r }));
  assert.deepEqual(twice, once);
  assert.equal(once.length, 2);
  const map = Object.fromEntries((await DB.prepare(X_MAPPING_SQL).all()).results.map(r => [r.xId, r.playerId]));
  assert.equal(map['7'], mine);
  assert.equal((await DB.prepare('SELECT name, gems FROM players WHERE id = ?').bind(mine).first()).name, 'Real Name');
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM gems').first()).n, 2);
});

test('refuses rows without a real X id or @, and duplicates', () => {
  assert.throws(() => checkRow({ xId: '6abd3d4d8fa189d4cd020708', handle: 'grok' }));
  assert.throws(() => checkRow({ xId: '1', handle: 'has space' }));
  assert.throws(() => checkRow({ xId: '1', handle: "x'); DROP TABLE players;--" }));
  assert.throws(() => xBackfillSql([{ xId: '1', handle: 'a' }, { xId: '1', handle: 'b' }], { at: AT, newId: ids() }));
});
