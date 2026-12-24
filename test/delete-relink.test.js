// Developers can delete their own games (draft or published) and switch a game between uploaded and linked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, createPlayer, getGame } from '../src/db.js';
import * as dev from '../src/dev.js';
import { apiDev } from '../src/api.js';

function fakeR2() {
  const m = new Map();
  const obj = (k, v) => ({ key: k, size: v.length, body: v, httpMetadata: {}, text: async () => v });
  return {
    m,
    put: async (k, body) => { m.set(k, String(body)); },
    get: async k => (m.has(k) ? obj(k, m.get(k)) : null),
    head: async k => (m.has(k) ? obj(k, m.get(k)) : null),
    list: async ({ prefix }) => ({ objects: [...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => obj(k, v)), truncated: false }),
    delete: async keys => { for (const k of [].concat(keys)) m.delete(k); },
  };
}

const GOOD = '<!doctype html><meta name="viewport" content="width=device-width"><script src="https://rookiegamers.com/sdk/v1.js"></script><p>hi</p>';

async function setup() {
  const DB = fakeD1();
  await migrate(DB);
  const env = { DB, GAMES: fakeR2(), SITE_URL: 'https://rg.test' };
  const newDev = async name => {
    const id = await createPlayer(DB, { name, email: `${name}@example.com` });
    await dev.becomeDeveloper(DB, { OPEN_DEVELOPERS: '1' }, id);
    return id;
  };
  const upload = (pid, slug, version) => dev.putFile(DB, env, pid, slug, version, 'index.html', GOOD, GOOD.length);
  const call = (method, path, body, auth) => apiDev(new Request('https://rg.test' + path, { method, headers: { 'content-type': 'application/json', authorization: auth }, body: body ? JSON.stringify(body) : undefined }), env, DB, new URL('https://rg.test' + path));
  return { DB, env, newDev, upload, call };
}

test('an owner switches an uploaded draft to linked, and back', async () => {
  const { DB, env, newDev } = await setup();
  const pid = await newDev('chris-test');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'test-cue', title: 'Test Cue' });
  await assert.rejects(dev.updateGame(DB, pid, 'test-cue', { kind: 'linked' }), /needs its URL/);
  const g = await dev.updateGame(DB, pid, 'test-cue', { kind: 'linked', url: 'https://cue.example/play/' });
  assert.equal(g.kind, 'linked');
  assert.deepEqual(g.origins, ['https://cue.example']);
  // Linked games publish without a build.
  assert.equal((await dev.publish(DB, { ...env, STAGING: '1' }, pid, 'test-cue')).live, true);
  const back = await dev.updateGame(DB, pid, 'test-cue', { kind: 'hosted' });
  assert.equal(back.kind, 'hosted');
  assert.equal(back.live, false, 'switching takes a live game down');
});

test('switching kind withdraws a game from the review queue; another developer cannot switch it', async () => {
  const { DB, env, newDev, upload } = await setup();
  const pid = await newDev('pat-test'), other = await newDev('sam-test');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'pat-game', title: 'Pat Game' });
  await upload(pid, 'pat-game', '1.0');
  assert.equal((await dev.publish(DB, env, pid, 'pat-game')).pending, true);
  await assert.rejects(dev.updateGame(DB, other, 'pat-game', { kind: 'linked', url: 'https://x.example/' }), /another developer/);
  await dev.updateGame(DB, pid, 'pat-game', { kind: 'linked', url: 'https://pat.example/' });
  const row = await getGame(DB, 'pat-game');
  assert.equal(row.review, null);
  assert.equal(row.live, 0);
});

test('an owner deletes a published game: files and game data go, money and Hall of Fame stay, slug stays theirs', async () => {
  const { DB, env, newDev, upload, call } = await setup();
  const pid = await newDev('dana-test'), other = await newDev('lee-test');
  const key = await dev.createKey(DB, pid, 'cli'), otherKey = await dev.createKey(DB, other, 'cli');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'doomed', title: 'Doomed' });
  await upload(pid, 'doomed', '1.0');
  await dev.publish(DB, { ...env, STAGING: '1' }, pid, 'doomed');
  await env.GAMES.put('_covers/doomed/abc.png', 'png');
  await env.GAMES.put('doomed-two/1.0/index.html', 'keep me');
  const t = Date.now();
  await DB.prepare("INSERT INTO scores (game, month, player_id, score, at) VALUES ('doomed', 'all', ?, 5, ?)").bind(other, t).run();
  await DB.prepare("INSERT INTO hall (game, month, rank, player_id, name, score) VALUES ('doomed', '2026-11', 1, ?, 'Lee', 5)").bind(other).run();
  await DB.prepare("INSERT INTO ledger (id, developer, game, kind, ref, gross_cents, dev_cents, month, available_at, created_at) VALUES ('l1', ?, 'doomed', 'sale', 'r1', 100, 70, '2026-12', ?, ?)").bind(pid, t, t).run();

  assert.equal((await call('DELETE', '/api/dev/games/doomed', { confirm: 'doomed' }, `Bearer ${otherKey}`)).status, 403);
  assert.equal((await call('DELETE', '/api/dev/games/doomed', {}, `Bearer ${key}`)).status, 400, 'needs the slug repeated');
  const r = await call('DELETE', '/api/dev/games/doomed', { confirm: 'doomed' }, `Bearer ${key}`);
  assert.equal(r.status, 200);
  assert.equal(await getGame(DB, 'doomed'), null);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM builds WHERE game = 'doomed'").first()).n, 0);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM scores WHERE game = 'doomed'").first()).n, 0);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM hall WHERE game = 'doomed'").first()).n, 1);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM ledger WHERE game = 'doomed'").first()).n, 1);
  assert.deepEqual([...env.GAMES.m.keys()], ['doomed-two/1.0/index.html'], 'only that game\'s files are deleted');

  await assert.rejects(dev.createGame(DB, other, { tags: ['test'], slug: 'doomed', title: 'Mine now' }), /taken/);
  const again = await dev.createGame(DB, pid, { tags: ['test'], slug: 'doomed', title: 'Doomed 2', kind: 'linked', url: 'https://d.example/' });
  assert.equal(again.kind, 'linked');
  assert.equal((await dev.myGames(DB, pid)).length, 1);
});

test('a draft can be deleted too', async () => {
  const { DB, env, newDev } = await setup();
  const pid = await newDev('kim-test');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'kim-draft', title: 'Kim Draft' });
  assert.deepEqual(await dev.deleteGame(DB, env, pid, 'kim-draft', 'kim-draft'), { deleted: true, slug: 'kim-draft' });
  assert.equal((await dev.myGames(DB, pid)).length, 0);
});
