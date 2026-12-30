import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fakeD1 } from './d1.js';
import { migrate, createPlayer, sha256, DAY } from '../src/db.js';

register('./md-loader.mjs', import.meta.url);
const { page } = await import('../src/pages.js');

test('your own profile lists your monthly passes with a cancel button, and its scripts parse', async () => {
  const DB = fakeD1(); await migrate(DB);
  const A = await createPlayer(DB, { name: 'sam', email: 's@example.com' });
  const order = 'or' + 'a'.repeat(20);
  await DB.prepare(`INSERT INTO games (slug, title, kind, developer, live, released_at, created_at) VALUES ('dodge', 'Dodge', 'hosted', 'd', 1, 0, 0)`).run();
  await DB.prepare(`INSERT INTO products (game, sku, title, kind, price_cents, created_at, updated_at) VALUES ('dodge', 'vip', 'VIP', 'pass', 499, 0, 0)`).run();
  await DB.prepare(`INSERT INTO orders (id, game, sku, player_id, kind, amount_cents, status, stripe_sub, created_at, paid_at) VALUES (?, 'dodge', 'vip', ?, 'pass', 499, 'paid', 'sub_1', 0, 1)`).bind(order, A).run();
  await DB.prepare(`INSERT INTO entitlements (player_id, game, sku, source, expires_at, order_id, updated_at) VALUES (?, 'dodge', 'vip', 'cash', ?, ?, 0)`).bind(A, Date.now() + 10 * DAY, order).run();
  const tok = 'tok'.repeat(10);
  await DB.prepare('INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, ?)').bind(await sha256(tok), A, Date.now()).run();
  const url = new URL(`https://rookiegamers.com/u/${A}`);
  const h = await (await page(url.pathname, url, { SITE_URL: 'https://rookiegamers.com' }, DB, new Request(url, { headers: { cookie: `rg_sid=${tok}` } }))).text();
  assert.match(h, /Your passes/);
  assert.match(h, new RegExp(`data-pass="${order}" data-act="cancel">Cancel my pass`));
  assert.match(h, /\$4\.99\/month · renews/);
  for (const s of h.match(/<script>[\s\S]*?<\/script>/g)) assert.doesNotThrow(() => new Function(s.slice(8, -9)), s.slice(0, 120));
});
