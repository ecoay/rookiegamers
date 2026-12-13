// Studio rules (/terms#studio-pages): outside links only once a studio has a live game here, only to
// official stores or the studio's own approved website, never to another portal; admins can take a
// studio page down without deleting it.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, createPlayer } from '../src/db.js';
import * as dev from '../src/dev.js';
register('./md-loader.mjs', import.meta.url);
const { default: worker } = await import('../src/worker.js');

async function setup() {
  const DB = fakeD1();
  await migrate(DB);
  const env = { DB, SITE_URL: 'https://rg.test', ADMIN_TOKEN: 'admintoken' };
  const id = await createPlayer(DB, { name: 'ant', email: 'ant@example.com' });
  await dev.becomeDeveloper(DB, { OPEN_DEVELOPERS: '1' }, id);
  return { DB, env, id, page: async slug => worker.fetch(new Request('https://rg.test/studio/' + slug), env, {}) };
}
const liveGame = (DB, owner, studio) => DB.prepare(`INSERT INTO games (slug, title, kind, url, developer, owner_id, studio, live, released_at, created_at) VALUES ('g1', 'G1', 'linked', 'https://g.example/', 'ant', ?, ?, 1, 0, 0)`).bind(owner, studio).run();

test('linkAllowed: stores and own approved hosts only', () => {
  for (const u of ['https://store.steampowered.com/app/1/', 'https://store.epicgames.com/p/x', 'https://www.xbox.com/games/x', 'https://apps.microsoft.com/detail/x',
    'https://store.playstation.com/x', 'https://www.nintendo.com/us/store/x', 'https://apps.apple.com/app/id1', 'https://play.google.com/store/apps/details?id=x']) assert.ok(dev.linkAllowed(u), u);
  for (const u of ['https://antgames.ai/play/x', 'https://github.com/x/y', 'https://steampowered.com.evil.example/', 'https://notsteampowered.com/', 'http://store.steampowered.com/', 'https://crazygames.com/game/x'])
    assert.ok(!dev.linkAllowed(u), u);
  assert.ok(dev.linkAllowed('https://www.fishtart.com/games/x', ['fishtart.com']));
});

test('a studio without a live game can\'t link out, and can\'t link to a clone site', async () => {
  const { DB, id, page } = await setup();
  await dev.saveStudio(DB, id, { slug: 'ant-games', name: 'Ant Games', url: 'https://antgames.ai/' });
  await assert.rejects(dev.saveStudio(DB, id, { slug: 'ant-games', links: [{ title: 'A', url: 'https://play.google.com/store/apps/details?id=a' }] }), /Publish a game on RookieGamers/);
  await liveGame(DB, id, 'ant-games');
  // Its own website waits for approval, so links to it are refused; stores work.
  await assert.rejects(dev.saveStudio(DB, id, { slug: 'ant-games', links: [{ title: 'A', url: 'https://antgames.ai/play/a/' }] }), /can't link to antgames\.ai/);
  await assert.rejects(dev.saveStudio(DB, id, { slug: 'ant-games', links: [{ title: 'Engine', url: 'https://github.com/x/y' }] }), /can't link to github\.com/);
  await dev.saveStudio(DB, id, { slug: 'ant-games', links: [{ title: 'A', url: 'https://play.google.com/store/apps/details?id=a' }] });
  let body = await (await page('ant-games')).text();
  assert.match(body, /play\.google\.com/);
  assert.doesNotMatch(body, /href="https:\/\/antgames\.ai/); // website not approved: not shown

  // An admin approves the website: then it shows and own-site links save.
  await dev.moderateStudio(DB, 'ant-games', { siteOk: true });
  await dev.saveStudio(DB, id, { slug: 'ant-games', links: [{ title: 'A', url: 'https://antgames.ai/play/a/' }] });
  body = await (await page('ant-games')).text();
  assert.match(body, /href="https:\/\/antgames\.ai\/play\/a\/"/);
  // Changing the website takes the approval away again; old own-site links stop showing.
  await dev.saveStudio(DB, id, { slug: 'ant-games', url: 'https://clone.example/' });
  body = await (await page('ant-games')).text();
  assert.doesNotMatch(body, /antgames\.ai|clone\.example/);

  // Links saved before the rule (straight in the database) don't show without a live game.
  await DB.prepare("UPDATE games SET live = 0").run();
  await DB.prepare(`UPDATE studios SET links = '[{"title":"S","url":"https://store.steampowered.com/app/1/"}]' WHERE slug = 'ant-games'`).run();
  body = await (await page('ant-games')).text();
  assert.doesNotMatch(body, /steampowered/);

  // Taking the page down hides it everywhere; putting it back restores it with its data.
  await dev.moderateStudio(DB, 'ant-games', { hidden: true });
  assert.equal((await page('ant-games')).status, 404);
  assert.doesNotMatch(await (await worker.fetch(new Request('https://rg.test/studios'), { ...(await setup()).env, DB }, {})).text(), /Ant Games/);
  await dev.moderateStudio(DB, 'ant-games', { hidden: false });
  assert.equal((await page('ant-games')).status, 200);
});

test('only admins moderate studios, and the terms state the studio rules', async () => {
  const { DB, env, id } = await setup();
  await dev.saveStudio(DB, id, { slug: 'ant-games', name: 'Ant Games' });
  const key = await dev.createKey(DB, id, 'k');
  const r = await worker.fetch(new Request('https://rg.test/api/dev/studios/ant-games/moderate', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: '{"hidden":true}' }), env, {});
  assert.equal(r.status, 403);
  const a = await worker.fetch(new Request('https://rg.test/api/admin/studios/ant-games/moderate', { method: 'POST', headers: { authorization: 'Bearer admintoken', 'content-type': 'application/json' }, body: '{"hidden":true}' }), env, {});
  assert.equal(a.status, 200);
  assert.ok((await dev.getStudio(DB, 'ant-games')).hidden_at);
  const terms = await (await worker.fetch(new Request('https://rg.test/terms'), env, {})).text();
  assert.match(terms, /id="studio-pages"/);
  assert.match(terms, /another game portal or to a copy of RookieGamers/);
});
