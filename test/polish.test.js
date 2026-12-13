// Ideas-deck polish: resized covers, home accessibility, wide-screen columns and the Publish page.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, coverImg, sizedSrc, createPlayer } from '../src/db.js';
import { newSession } from '../src/auth.js';
register('./md-loader.mjs', import.meta.url);
const { default: worker } = await import('../src/worker.js');

const SITE = 'https://rookiegamers.com';
const noAsset = { fetch: async () => new Response('Not found', { status: 404 }) };

function bucket() {
  const m = new Map();
  return {
    m,
    put: async (k, body, o = {}) => { m.set(k, { body: new Uint8Array(body), meta: o.httpMetadata || {} }); },
    get: async k => {
      const v = m.get(k);
      if (!v) return null;
      return { body: new Blob([v.body]).stream(), httpMetadata: v.meta, arrayBuffer: async () => v.body.buffer.slice(v.body.byteOffset, v.body.byteOffset + v.body.byteLength) };
    },
  };
}
// Stands in for the Images binding: "resizes" to a fixed small payload and records the width.
function images(calls, out = new Uint8Array(10)) {
  return {
    input: () => ({
      transform: o => ({ output: f => { calls.push({ ...o, ...f }); return { response: () => new Response(out) }; } }),
    }),
  };
}
async function setup(extra = {}) {
  const DB = fakeD1();
  await migrate(DB);
  return { DB, ASSETS: noAsset, SITE_URL: SITE, ...extra };
}
const get = (env, path) => worker.fetch(new Request(SITE + path), env, {});

test('cover helpers only resize portal uploads', () => {
  const up = 'https://rookiegamers.com/covers/ao-hell/3be3e0d214d9.jpg';
  assert.deepEqual(coverImg(up), { src: up + '?w=640', srcset: `${up}?w=320 320w, ${up}?w=640 640w` });
  assert.equal(sizedSrc('/logos/acme/abcdefabcdef.png', 64), '/logos/acme/abcdefabcdef.png?w=64');
  for (const other of ['https://rookie.yolkofduty.com/rookie-cover.jpg?v=1', 'https://rookiegamers.com/covers/x/abcdefabcdef.gif', null])
    assert.equal(sizedSrc(other, 320), other);
});

test('?w= makes a small WebP once, keeps it in R2 and serves it after', async () => {
  const GAMES = bucket(), calls = [];
  await GAMES.put('_covers/ao-hell/3be3e0d214d9.jpg', new Uint8Array(5000), { httpMetadata: { contentType: 'image/jpeg' } });
  const env = await setup({ GAMES, IMAGES: images(calls) });
  const r = await get(env, '/covers/ao-hell/3be3e0d214d9.jpg?w=320');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/webp');
  assert.match(r.headers.get('cache-control'), /immutable/);
  assert.equal((await r.arrayBuffer()).byteLength, 10);
  assert.deepEqual(calls, [{ width: 320, fit: 'scale-down', format: 'image/webp', quality: 82 }]);
  assert.ok(GAMES.m.has('_thumbs/_covers/ao-hell/3be3e0d214d9.w320.webp'));
  const again = await get(env, '/covers/ao-hell/3be3e0d214d9.jpg?w=320');
  assert.equal((await again.arrayBuffer()).byteLength, 10);
  assert.equal(calls.length, 1, 'the second request is served from R2');
  // Widths outside the list get the original.
  const odd = await get(env, '/covers/ao-hell/3be3e0d214d9.jpg?w=333');
  assert.equal((await odd.arrayBuffer()).byteLength, 5000);
});

test('without the Images binding the original is sent, cached briefly', async () => {
  const GAMES = bucket();
  await GAMES.put('_covers/ao-hell/3be3e0d214d9.jpg', new Uint8Array(5000), { httpMetadata: { contentType: 'image/jpeg' } });
  const r = await get(await setup({ GAMES }), '/covers/ao-hell/3be3e0d214d9.jpg?w=640');
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.equal(r.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal((await r.arrayBuffer()).byteLength, 5000);
  assert.equal((await get(await setup({ GAMES }), '/covers/ao-hell/000000000000.jpg?w=640')).status, 404);
});

test('home page: headline, main area, skip link, result count, sized covers, Publish naming', async () => {
  const env = await setup();
  await env.DB.prepare(`INSERT INTO games (slug, title, kind, developer, live, cover, released_at, created_at) VALUES ('ao-hell', 'AO Hell', 'linked', 'me', 1, 'https://rookiegamers.com/covers/ao-hell/3be3e0d214d9.jpg', 0, 0)`).run();
  const t = await (await get(env, '/')).text();
  assert.match(t, /<h1 class="vh">/);
  assert.match(t, /<main id="main">[\s\S]*id="trending"[\s\S]*<\/main>/);
  assert.match(t, /<a class="skip" href="#trending">Skip to games<\/a>/);
  assert.match(t, /id="count" role="status" aria-live="polite">\d+ games?</);
  assert.match(t, /srcset="https:\/\/rookiegamers\.com\/covers\/ao-hell\/3be3e0d214d9\.jpg\?w=320 320w/);
  assert.match(t, /fetchpriority="high"[^>]*src="\/img\/hero\.webp"/);
  assert.match(t, /aria-label="Sign in"/);
  assert.match(t, /<span>Publish<\/span>/);
  assert.match(t, /Publish a Game/);
  assert.doesNotMatch(t, /Creator Studio|Submit a Game/);
});

test('Publish page leads with free publishing, the 70/90 terms and three steps', async () => {
  const t = await (await get(await setup(), '/dev')).text();
  assert.match(t, /Free to publish/);
  assert.match(t, /<b>70%<\/b>/);
  assert.match(t, /<b>90%<\/b>/);
  assert.match(t, /Get your developer key/);
  assert.match(t, /Read the SDK docs/);
  assert.equal((t.match(/<li class="panel"><h3>/g) || []).length, 3);
  assert.ok(t.indexOf('70%') < t.indexOf('Publish from your AI'), 'terms come before the AI setup');
  assert.doesNotMatch(t, /as a guest/i);
  assert.match(t, /<a class="skip" href="#main">/);
});

test('Jump back in shows a signed-in player\'s recent live games with Continue', async () => {
  const env = await setup();
  const { DB } = env;
  await DB.prepare(`INSERT INTO games (slug, title, kind, developer, live, released_at, created_at) VALUES ('aa', 'Alpha', 'linked', 'me', 1, 0, 0), ('bb', 'Beta', 'linked', 'me', 1, 0, 0), ('cc', 'Gone', 'linked', 'me', 0, 0, 0)`).run();
  const pid = await createPlayer(DB, { name: 'sam' });
  const t = Date.now();
  await DB.prepare('INSERT INTO plays (id, game, player_id, started_at, last_at, ms) VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)')
    .bind('p1', 'aa', pid, t - 9e5, t - 9e5, 4200000, 'p2', 'bb', pid, t - 1e3, t - 1e3, 120000, 'p3', 'cc', pid, t, t, 1000).run();
  const sid = String(await newSession(DB, new Request(SITE), pid)).match(/rg_sid=([^;]+)/)[1];
  const t1 = await (await worker.fetch(new Request(SITE + '/', { headers: { cookie: 'rg_sid=' + sid } }), env, {})).text();
  const shelf = t1.match(/<section class="jump"[\s\S]*?<\/section>/)[0];
  assert.ok(shelf.indexOf('Beta') < shelf.indexOf('Alpha'), 'newest first');
  assert.match(shelf, /1h 10m played/);
  assert.match(shelf, /Continue/);
  assert.doesNotMatch(shelf, /Gone/);
  assert.doesNotMatch(await (await get(env, '/')).text(), /class="jump"/);
});

test('/studios lists studios with games first, bios or a kind line, and a studio invite', async () => {
  const env = await setup();
  const { DB } = env;
  await DB.prepare(`INSERT INTO studios (slug, name, bio, created_at) VALUES ('acme', 'Acme', 'We make weird games.', 1), ('quiet', 'Quiet Co', '', 2)`).run();
  await DB.prepare(`INSERT INTO games (slug, title, kind, developer, live, studio, released_at, created_at) VALUES ('aa', 'Alpha', 'linked', 'me', 1, 'acme', 0, 0)`).run();
  const r = await get(env, '/studios');
  assert.equal(r.status, 200);
  const t = await r.text();
  assert.ok(t.indexOf('Acme') < t.indexOf('Quiet Co'));
  assert.match(t, /1 game/);
  assert.match(t, /We make weird games\./);
  assert.match(t, /Quiet Co hasn&#39;t written a bio yet/);
  assert.match(t, /Give your studio a page/);
  assert.match(t, /data-sort="name"/);
  assert.equal((await get(env, '/studio')).status, 200);
});

test('404 offers search and a way forward', async () => {
  const r = await get(await setup(), '/nope-nothing-here');
  assert.equal(r.status, 404);
  const t = await r.text();
  assert.match(t, /<form class="lostq" action="\/" method="get"/);
  assert.match(t, /href="\/studios"/);
});
