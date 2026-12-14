import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.js';
import { migrate, createPlayer, getGame } from '../src/db.js';
import * as dev from '../src/dev.js';
import { apiDev } from '../src/api.js';

// worker.js imports docs/SDK.md as text; teach node the same rule (see md-loader.mjs).
register('./md-loader.mjs', import.meta.url);
const { default: worker } = await import('../src/worker.js');

// An R2 stand-in with what dev.js and the hosted route use.
function fakeR2() {
  const m = new Map();
  const obj = (k, v) => ({ key: k, size: v.body.length, body: v.body, httpMetadata: v.meta, httpEtag: '"e"', text: async () => v.body });
  return {
    put: async (k, body, o = {}) => { m.set(k, { body: body instanceof ArrayBuffer ? new TextDecoder().decode(body) : String(body), meta: o.httpMetadata || {} }); },
    get: async k => (m.has(k) ? obj(k, m.get(k)) : null),
    head: async k => (m.has(k) ? obj(k, m.get(k)) : null),
    list: async ({ prefix }) => ({ objects: [...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => obj(k, v)) }),
  };
}

const GOOD = '<!doctype html><meta name="viewport" content="width=device-width"><script src="https://rookiegamers.com/sdk/v1.js"></script><p>hi</p>';

async function setup() {
  const DB = fakeD1();
  await migrate(DB);
  const env = { DB, GAMES: fakeR2(), ADMIN_TOKEN: 'admintoken', SITE_URL: 'https://rg.test' };
  const newDev = async name => {
    const id = await createPlayer(DB, { name, email: `${name}@example.com` });
    await dev.becomeDeveloper(DB, { OPEN_DEVELOPERS: '1' }, id);
    return id;
  };
  const upload = (pid, slug, version, html = GOOD) => dev.putFile(DB, env, pid, slug, version, 'index.html', html, html.length);
  return { DB, env, newDev, upload };
}

test('a developer\'s first game waits for review, then later games go live straight away', async () => {
  const { DB, env, newDev, upload } = await setup();
  const pid = await newDev('ana');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'sky-harvest', title: 'Sky Harvest' });
  await upload(pid, 'sky-harvest', '1.0.0');

  const r = await dev.publish(DB, env, pid, 'sky-harvest');
  assert.equal(r.live, false);
  assert.equal(r.pending, true);
  assert.equal(r.version, '1.0.0');
  assert.match(r.message, /review/);
  let g = await getGame(DB, 'sky-harvest');
  assert.equal(g.live, 0);
  assert.equal(dev.devGameView(g).status, 'pending');

  // The build under review is frozen.
  await assert.rejects(upload(pid, 'sky-harvest', '1.0.0'), /waiting for review/);

  const [item] = await dev.reviewQueue(DB, env);
  assert.equal(item.slug, 'sky-harvest');
  assert.equal(item.version, '1.0.0');
  assert.equal(item.ownerEmail, 'ana@example.com');
  assert.match(item.previewUrl, /^https:\/\/rg\.test\/hosted\/sky-harvest\/~[a-f0-9]{32}\/1\.0\.0\/\?rg_test=1$/);

  const ok = await dev.reviewGame(DB, env, 'sky-harvest', { status: 'approved' });
  assert.equal(ok.live, true);
  g = await getGame(DB, 'sky-harvest');
  assert.equal(g.live, 1);
  assert.equal(g.version, '1.0.0');
  assert.equal(dev.devGameView(g).status, 'live');
  assert.equal(await dev.isTrusted(DB, pid), true);
  assert.deepEqual(await dev.reviewQueue(DB, env), []);

  // Updates and the next game skip the queue.
  await upload(pid, 'sky-harvest', '1.0.1');
  assert.equal((await dev.publish(DB, env, pid, 'sky-harvest')).live, true);
  assert.equal((await getGame(DB, 'sky-harvest')).version, '1.0.1');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'moon-mine', title: 'Moon Mine', kind: 'linked', url: 'https://moonmine.example/' });
  assert.equal((await dev.publish(DB, env, pid, 'moon-mine')).live, true);
});

test('failed checks never reach the queue', async () => {
  const { DB, env, newDev, upload } = await setup();
  const pid = await newDev('bo');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'adgame', title: 'Ad Game' });
  await upload(pid, 'adgame', '1', GOOD + '<script src="https://pagead2.googlesyndication.com/x.js"></script>');
  const r = await dev.publish(DB, env, pid, 'adgame');
  assert.equal(r.live, false);
  assert.equal(r.pending, undefined);
  assert.equal((await getGame(DB, 'adgame')).review, null);
});

test('rejecting needs a reason, the developer sees it, and publishing again resubmits', async () => {
  const { DB, env, newDev } = await setup();
  const pid = await newDev('cy');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'linky', title: 'Linky', kind: 'linked', url: 'https://linky.example/' });
  const r = await dev.publish(DB, env, pid, 'linky');
  assert.equal(r.pending, true);
  assert.equal((await dev.reviewQueue(DB, env))[0].url, 'https://linky.example/');

  await assert.rejects(dev.reviewGame(DB, env, 'linky', { status: 'rejected' }), /Say why/);
  await dev.reviewGame(DB, env, 'linky', { status: 'rejected', note: 'It runs its own Google sign-in.' });
  const [mine] = await dev.myGames(DB, pid);
  assert.equal(mine.status, 'rejected');
  assert.equal(mine.review.note, 'It runs its own Google sign-in.');
  assert.equal(mine.live, false);
  assert.equal(await dev.isTrusted(DB, pid), false);
  await assert.rejects(dev.reviewGame(DB, env, 'linky', { status: 'approved' }), /isn't waiting/);

  assert.equal((await dev.publish(DB, env, pid, 'linky')).pending, true);
  assert.equal((await dev.myGames(DB, pid))[0].review.note, null);

  // Taking it down withdraws it.
  await dev.unpublish(DB, pid, 'linky');
  assert.equal((await dev.myGames(DB, pid))[0].status, 'draft');
  assert.deepEqual(await dev.reviewQueue(DB, env), []);
});

test('developers with live games before the queue, and admin publishes, are trusted', async () => {
  const { DB, env, newDev } = await setup();
  const old = await newDev('old');
  await DB.prepare(`INSERT INTO games (slug, title, kind, url, developer, owner_id, live, released_at, created_at) VALUES ('oldie', 'Oldie', 'linked', 'https://oldie.example/', 'old', ?, 1, 0, 0)`).bind(old).run();
  await migrate(DB);
  const d = await DB.prepare('SELECT approved_at FROM developers WHERE player_id = ?').bind(old).first();
  assert.ok(d.approved_at != null);
  await dev.createGame(DB, old, { tags: ['test'], slug: 'newer', title: 'Newer', kind: 'linked', url: 'https://newer.example/' });
  assert.equal((await dev.publish(DB, env, old, 'newer')).live, true);

  const fresh = await newDev('fresh');
  await dev.createGame(DB, fresh, { tags: ['test'], slug: 'fresh-one', title: 'Fresh', kind: 'linked', url: 'https://fresh.example/' });
  assert.equal((await dev.publish(DB, env, null, 'fresh-one', undefined, true)).live, true);
  assert.equal(await dev.isTrusted(DB, fresh), true);
});

test('admin API: queue, approve, and a 202 for a pending publish', async () => {
  const { DB, env, newDev } = await setup();
  const pid = await newDev('dee');
  const key = await dev.createKey(DB, pid, 'cli');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'dee-game', title: 'Dee Game', kind: 'linked', url: 'https://dee.example/' });
  const call = (method, path, body, auth) => apiDev(new Request('https://rg.test' + path, { method, headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: body ? JSON.stringify(body) : undefined }), env, DB, new URL('https://rg.test' + path), { admin: path.startsWith('/api/admin') });

  const pub = await call('POST', '/api/dev/games/dee-game/publish', {}, `Bearer ${key}`);
  assert.equal(pub.status, 202);
  assert.equal((await pub.json()).pending, true);
  const q = await (await call('GET', '/api/admin/review')).json();
  assert.equal(q.queue.length, 1);
  const bad = await call('POST', '/api/admin/games/dee-game/review', { status: 'rejected' });
  assert.equal(bad.status, 400);
  const ok = await call('POST', '/api/admin/games/dee-game/review', { status: 'approved' });
  assert.equal(ok.status, 200);
  assert.equal((await getGame(DB, 'dee-game')).live, 1);
});

test('the signed preview link plays a waiting build, and nothing else does', async () => {
  const { DB, env, newDev, upload } = await setup();
  const pid = await newDev('eve');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'eve-game', title: 'Eve Game' });
  await upload(pid, 'eve-game', '2.0');
  await dev.publish(DB, env, pid, 'eve-game');
  const [item] = await dev.reviewQueue(DB, env);
  const get = u => worker.fetch(new Request(u), env, {});

  const r = await get(item.previewUrl);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /<p>hi<\/p>/);
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
  assert.equal((await get(item.previewUrl.replace(/~[a-f0-9]{4}/, '~0000'))).status, 404);
  assert.equal((await get('https://rg.test/hosted/eve-game/')).status, 404);
});

/* ---------- the /admin page ---------- */

async function signedIn(DB, name) {
  const { sha256 } = await import('../src/db.js');
  const id = await createPlayer(DB, { name, email: `${name}@example.com` });
  const tok = 'tok' + 'x'.repeat(30) + name;
  await DB.prepare('INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, 0)').bind(await sha256(tok), id).run();
  return { id, cookie: `rg_sid=${tok}` };
}

test('the admin page and its API work for listed admins only, by session', async () => {
  const { DB, env, newDev } = await setup();
  const admin = await signedIn(DB, 'boss'), other = await signedIn(DB, 'rando');
  env.ADMIN_PLAYERS = `${admin.id}, pnotreal`;
  const get = (path, cookie, init = {}) => worker.fetch(new Request('https://rg.test' + path, { ...init, headers: { cookie, ...(init.headers || {}) } }), env, {});

  const page = await get('/admin', admin.cookie);
  assert.equal(page.status, 200);
  const text = await page.text();
  assert.match(text, /Review queue/);
  assert.match(text, /data-slug="unsays"/);
  assert.equal((await get('/admin', other.cookie)).status, 403);
  assert.equal((await get('/admin', '')).status, 302);

  const json = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
  const patch = await get('/api/admin/games/unsays', admin.cookie, { method: 'PATCH', headers: json, body: JSON.stringify({ blurb: 'New blurb', featured: true }) });
  assert.equal(patch.status, 200);
  assert.equal((await getGame(DB, 'unsays')).blurb, 'New blurb');
  assert.equal((await get('/api/admin/games/unsays', other.cookie, { method: 'PATCH', headers: json, body: '{}' })).status, 401);
  // A cross-site form post can't use the admin's cookie.
  assert.equal((await get('/api/admin/games/unsays', admin.cookie, { method: 'PATCH', headers: { ...json, 'sec-fetch-site': 'cross-site' }, body: '{}' })).status, 401);

  const inv = await (await get('/api/admin/invites', admin.cookie, { method: 'POST', headers: json, body: JSON.stringify({ note: 'Chris' }) })).json();
  assert.match(inv.invite, /^inv_/);
});

test('cover uploads are stored, served and shown, and build paths work as covers', async () => {
  const { DB, env, newDev, upload } = await setup();
  const admin = await signedIn(DB, 'boss2');
  env.ADMIN_PLAYERS = admin.id;
  const r = await worker.fetch(new Request('https://rg.test/api/admin/games/unsays/cover', { method: 'PUT', headers: { cookie: admin.cookie, 'content-type': 'image/png' }, body: 'PNGDATA' }), env, {});
  assert.equal(r.status, 200);
  const { cover } = await r.json();
  assert.match(cover, /^https:\/\/rg\.test\/covers\/unsays\/[a-f0-9]{12}\.png$/);
  const img = await worker.fetch(new Request(cover), env, {});
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(await img.text(), 'PNGDATA');
  const bad = await worker.fetch(new Request('https://rg.test/api/admin/games/unsays/cover', { method: 'PUT', headers: { cookie: admin.cookie, 'content-type': 'text/html' }, body: '<x>' }), env, {});
  assert.equal(bad.status, 415);

  const { coverSrc, coverAbs } = await import('../src/db.js');
  assert.equal(coverSrc({ slug: 'yc', kind: 'hosted', cover: 'img/cover.png' }), '/hosted/yc/img/cover.png');
  assert.equal(coverAbs('https://rg.test', { slug: 'yc', kind: 'hosted', cover: 'cover.png' }), 'https://rg.test/hosted/yc/cover.png');
  assert.equal(coverSrc({ slug: 'yc', kind: 'hosted', cover: '../x.png' }), null);
  assert.equal(coverSrc({ slug: 'l', kind: 'linked', cover: 'cover.png' }), null);
});

test('game studios: developers make their own, credit games, and get a public studio page', async () => {
  const { DB, env, newDev } = await setup();
  const ana = await newDev('ana'), bo = await newDev('bo');
  const s = await dev.saveStudio(DB, ana, { slug: 'tenacie-games', name: 'Tenacie Games', url: 'https://tenacie.example', bio: 'Weird little games.' });
  assert.equal(s.name, 'Tenacie Games');
  await assert.rejects(dev.saveStudio(DB, ana, { slug: 'Bad Slug!', name: 'Xavier' }), /link name/);
  await assert.rejects(dev.saveStudio(DB, bo, { slug: 'tenacie-games', name: 'Mine now' }), /another developer/);
  await assert.rejects(dev.saveStudio(DB, ana, { slug: 'tenacie-games', url: 'http://insecure.example' }), /https/);

  // Logos upload like covers and are served from /logos/.
  const { logo } = await dev.putStudioLogo(DB, env, ana, 'tenacie-games', 'PNGDATA', 'image/png', 7);
  assert.match(logo, /^https:\/\/rg\.test\/logos\/tenacie-games\/[a-f0-9]{12}\.png$/);
  const img = await worker.fetch(new Request(logo), env, {});
  assert.equal(img.status, 200);
  assert.equal(await img.text(), 'PNGDATA');

  // Developers credit only their own games to their own studios; admins can credit any game.
  await dev.createGame(DB, ana, { tags: ['test'], slug: 'sky-harvest', title: 'Sky Harvest', kind: 'linked', url: 'https://sky.example/' });
  await dev.createGame(DB, bo, { tags: ['test'], slug: 'bo-game', title: 'Bo Game', kind: 'linked', url: 'https://bo.example/' });
  assert.equal((await dev.updateGame(DB, ana, 'sky-harvest', { studio: 'tenacie-games' })).studio, 'tenacie-games');
  await assert.rejects(dev.updateGame(DB, bo, 'bo-game', { studio: 'tenacie-games' }), /another developer/);
  await assert.rejects(dev.updateGame(DB, ana, 'sky-harvest', { studio: 'nope' }), /no studio/);
  assert.equal((await dev.updateGame(DB, null, 'unsays', { studio: 'tenacie-games' }, true)).studio, 'tenacie-games');

  // The play page shows the studio and links to its page, which lists its live games.
  const play = await (await worker.fetch(new Request('https://rg.test/play/unsays'), env, {})).text();
  assert.match(play, /class="studio-by" href="\/studio\/tenacie-games"/);
  assert.match(play, /by ecoay<\/span>/); // the developer still shows beside the studio
  const home = await (await worker.fetch(new Request('https://rg.test/'), env, {})).text();
  assert.match(home, /class="by" href="\/studio\/tenacie-games"><img src="https:\/\/rg\.test\/logos\//);
  assert.match(play, /"creator":\{"@type":"Organization","name":"Tenacie Games"/);
  const page = await worker.fetch(new Request('https://rg.test/studio/tenacie-games'), env, {});
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<h1>Tenacie Games<\/h1>/);
  assert.match(html, /Weird little games\./);
  assert.match(html, /href="\/play\/unsays"/);
  assert.doesNotMatch(html, /href="\/play\/sky-harvest"/); // not live
  assert.equal((await worker.fetch(new Request('https://rg.test/studio/nobody'), env, {})).status, 404);
  assert.match(await (await worker.fetch(new Request('https://rg.test/sitemap.xml'), env, {})).text(), /\/studio\/tenacie-games/);

  // The developer API lists your own studios; deleting one uncredits its games.
  const res = await worker.fetch(new Request('https://rg.test/api/dev/studios', { headers: { authorization: 'Bearer ' + await dev.createKey(DB, bo, 'k') } }), env, {});
  assert.equal(res.status, 200); // routed to the developer API
  assert.deepEqual((await res.json()).studios, []);
  await dev.deleteStudio(DB, ana, 'tenacie-games');
  assert.equal((await getGame(DB, 'unsays')).studio, null);
});

test('studio pages: bio, outside game links, a team of players, and the studio\'s own domain', async () => {
  const { DB, env, newDev } = await setup();
  const ana = await newDev('ana'), bo = await newDev('bo');
  const cat = await createPlayer(DB, { name: 'Catalina', email: 'cat@example.com' });
  await dev.saveStudio(DB, ana, { slug: 'fishtart', name: 'FishTart', bio: 'We make fish games.\n\n\n\nAnd tarts.' });
  // Outside links open once the studio has a live game here (studio rules on /terms).
  await DB.prepare(`INSERT INTO games (slug, title, kind, url, developer, owner_id, studio, live, released_at, created_at) VALUES ('fish-one', 'Fish One', 'linked', 'https://fish.example/', 'ana', ?, 'fishtart', 1, 0, 0)`).bind(ana).run();
  await dev.saveStudio(DB, ana, { slug: 'fishtart', links: [{ title: 'Reef Rush', url: 'https://store.steampowered.com/app/1/Reef_Rush/', blurb: 'Swim fast.' }, { title: '', url: '' }] });
  let s = (await dev.listStudios(DB, ana))[0];
  assert.equal(s.bio, 'We make fish games.\n\nAnd tarts.');
  assert.deepEqual(s.links, [{ title: 'Reef Rush', url: 'https://store.steampowered.com/app/1/Reef_Rush/', blurb: 'Swim fast.' }]);
  await assert.rejects(dev.saveStudio(DB, ana, { slug: 'fishtart', links: [{ title: 'X', url: 'http://x.example' }] }), /https/);
  await assert.rejects(dev.saveStudio(DB, ana, { slug: 'fishtart', links: Array.from({ length: 13 }, (_, i) => ({ title: 'G' + i, url: 'https://play.google.com/store/apps/details?id=g' + i })) }), /up to 12/);

  // Only an admin sets the domain.
  await dev.saveStudio(DB, ana, { slug: 'fishtart', domain: 'fishtart.com' });
  assert.equal((await dev.getStudio(DB, 'fishtart')).domain, null);
  await dev.saveStudio(DB, null, { slug: 'fishtart', domain: 'https://www.FishTart.com/' }, true);
  assert.equal((await dev.getStudio(DB, 'fishtart')).domain, 'fishtart.com');
  await assert.rejects(dev.saveStudio(DB, null, { slug: 'bad', name: 'Bad', domain: 'not a domain' }, true), /domain/);
  await dev.saveStudio(DB, bo, { slug: 'bo-studio', name: 'Bo Studio' });
  await assert.rejects(dev.saveStudio(DB, null, { slug: 'bo-studio', domain: 'fishtart.com' }, true), /already points/);

  // The team: search players by name, add with a role, only the owner (or admin) edits it.
  assert.deepEqual((await dev.searchPlayers(DB, 'cata')).map(p => p.id), [cat]);
  assert.deepEqual((await dev.searchPlayers(DB, 'https://rg.test/u/' + cat)).map(p => p.id), [cat]);
  assert.deepEqual(await dev.searchPlayers(DB, '%'), []);
  const r = await dev.addTeamMember(DB, ana, 'fishtart', { player: cat, role: 'Lead artist' });
  assert.equal(r.team[0].role, 'Lead artist');
  await dev.addTeamMember(DB, ana, 'fishtart', { player: 'https://rg.test/u/' + bo, role: 'Coder' });
  await assert.rejects(dev.addTeamMember(DB, bo, 'fishtart', { player: bo }), /another developer/);
  await assert.rejects(dev.addTeamMember(DB, ana, 'fishtart', { player: 'pffffffffffffffffffff' }), /No RookieGamers player/);
  await assert.rejects(dev.removeTeamMember(DB, bo, 'fishtart', cat), /another developer/);
  assert.equal((await dev.listStudios(DB, ana))[0].team.length, 2);

  const page = await (await worker.fetch(new Request('https://rg.test/studio/fishtart'), env, {})).text();
  assert.match(page, /class="lede studio-bio">We make fish games\.\n\nAnd tarts\.</);
  assert.match(page, /<h2>More games by FishTart<\/h2>/);
  assert.match(page, /class="xgame" href="https:\/\/store\.steampowered\.com\/app\/1\/Reef_Rush\/" target="_blank" rel="noopener"><b>Reef Rush<\/b><span>Swim fast\.<\/span><small>Plays on store\.steampowered\.com/);
  assert.match(page, new RegExp(`class="smem" href="/u/${cat}">.*<b>Catalina</b><span>Lead artist</span>`));
  assert.match(page, /"jobTitle":"Lead artist"/);

  // The player's profile lists the studio, and they can leave.
  const prof = await (await worker.fetch(new Request('https://rg.test/u/' + cat), env, {})).text();
  assert.match(prof, /<h2>Studios<\/h2>.*href="\/studio\/fishtart"/s);
  await dev.removeTeamMember(DB, cat, 'fishtart', cat);
  assert.equal((await dev.studioTeam(DB, 'fishtart')).length, 1);

  // The studio's own domain shows its page (links load from RookieGamers) and sends the rest there.
  for (const h of ['fishtart.com', 'www.fishtart.com']) {
    const res = await worker.fetch(new Request(`https://${h}/`), env, {});
    assert.equal(res.status, 200, h);
    const body = await res.text();
    assert.match(body, /<head><base href="https:\/\/rg\.test\/">/);
    assert.match(body, /<h1>FishTart<\/h1>/);
    assert.match(body, /<link rel="canonical" href="https:\/\/rookiegamers\.com\/studio\/fishtart">/);
  }
  const away = await worker.fetch(new Request('https://fishtart.com/play/unsays?x=1'), env, {});
  assert.equal(away.status, 302);
  assert.equal(away.headers.get('location'), 'https://rg.test/play/unsays?x=1');
  assert.equal((await worker.fetch(new Request('https://other.example/studio/fishtart'), env, {})).status, 200); // unknown hosts serve the site as before

  // Deleting the studio clears its team.
  await dev.deleteStudio(DB, ana, 'fishtart');
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM studio_team').first()).n, 0);
});

test('the admin and developer pages show the studio forms, and their scripts parse', async () => {
  const { DB, env } = await setup();
  const { Script } = await import('node:vm');
  const admin = await signedIn(DB, 'boss3');
  await dev.becomeDeveloper(DB, { OPEN_DEVELOPERS: '1' }, admin.id);
  await dev.saveStudio(DB, admin.id, { slug: 'boss-studio', name: 'Boss Studio', url: 'https://else.example/' });
  await DB.prepare(`INSERT INTO games (slug, title, kind, url, developer, owner_id, studio, live, released_at, created_at) VALUES ('boss-live', 'Boss Live', 'linked', 'https://b.example/', 'boss', ?, 'boss-studio', 1, 0, 0)`).bind(admin.id).run();
  await dev.saveStudio(DB, admin.id, { slug: 'boss-studio', links: [{ title: 'Elsewhere', url: 'https://apps.apple.com/app/id1' }] });
  await dev.addTeamMember(DB, admin.id, 'boss-studio', { player: admin.id, role: 'Boss' });
  env.ADMIN_PLAYERS = admin.id;
  // The team picker's API, from the signed-in page.
  const found = await worker.fetch(new Request('https://rg.test/api/dev/studios/players?q=boss', { headers: { cookie: admin.cookie } }), env, {});
  assert.deepEqual((await found.json()).players.map(p => p.id), [admin.id]);
  for (const path of ['/admin', '/dev']) {
    const html = await (await worker.fetch(new Request('https://rg.test' + path, { headers: { cookie: admin.cookie } }), env, {})).text();
    assert.match(html, /data-studio="boss-studio"/, path);
    assert.match(html, /id="newStudio"/, path);
    assert.match(html, /data-f="url" placeholder="https:\/\/" value="https:\/\/apps\.apple\.com\/app\/id1"/, path);
    assert.equal(/data-mod=/.test(html), path === '/admin', path); // only admins approve websites and take pages down
    assert.match(html, /Your website is waiting for approval/, path);
    assert.match(html, /data-role-of="p[a-f0-9]{20}" value="Boss"/, path);
    assert.equal(/name="domain"/.test(html), path === '/admin', path); // only admins set the domain
    assert.match(html, /<script src="\/crop\.js">/, path);
    for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(js); // throws on a syntax error
  }
  new Script((await import('node:fs')).readFileSync(new URL('../public/crop.js', import.meta.url), 'utf8'));
  new Script((await import('node:fs')).readFileSync(new URL('../public/dev.js', import.meta.url), 'utf8'));
  // /dev: the games list with a panel per game, filters, and the keys/studios/money strip.
  await dev.createGame(DB, admin.id, { tags: ['test'], slug: 'list-game', title: 'List Game', kind: 'linked', url: 'https://list.example/' });
  const page = await (await worker.fetch(new Request('https://rg.test/dev', { headers: { cookie: admin.cookie } }), env, {})).text();
  assert.match(page, /class="row" data-g="list-game" data-live="0"/);
  assert.match(page, /class="gp" data-g="list-game" hidden/);
  assert.match(page, /Finish and publish/);
  for (const s of ['add', 'keys', 'studios', 'money']) assert.match(page, new RegExp(`id="sheet-${s}"`));
  assert.match(page, /data-f="live"/);
  // Owners edit their game's details and key art right in its panel.
  assert.match(page, /<form class="form gf ed" data-edit="list-game" data-kind="linked">/);
  for (const n of ['title', 'blurb', 'coverFile', 'cover', 'tags', 'url', 'origins', 'color', 'devices', 'wallet', 'scoreLabel', 'multiplayer', 'coin', 'socialAccounts']) assert.match(page, new RegExp(`name="${n}"`), n);
  assert.match(page, /data-cover="list-game"/);
  await worker.fetch(new Request('https://rg.test/api/dev/games/list-game', { method: 'PATCH', headers: { cookie: admin.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Renamed', blurb: 'New words', tags: ['puzzle'], wallet: 'optional' }) }), env, {});
  const edited = await (await worker.fetch(new Request('https://rg.test/dev', { headers: { cookie: admin.cookie } }), env, {})).text();
  assert.match(edited, /name="title" value="Renamed"/);
  assert.match(edited, />New words<\/textarea>/);
  assert.match(edited, /name="tags" value="puzzle"/);
  assert.match(edited, /<option value="optional" selected>/);
});

test('staging: a banner on every page, no review wait, and localhost sign-in', async () => {
  const { DB, env, newDev, upload } = await setup();
  Object.assign(env, { STAGING: '1', DEV_LOGIN: '1' });
  const page = await (await worker.fetch(new Request('https://rg.test/'), env, {})).text();
  assert.match(page, /Staging: test data only/);
  const api = await worker.fetch(new Request('https://rg.test/api/v1/games'), env, {});
  assert.doesNotMatch(await api.text(), /Staging/); // JSON is left alone

  const pid = await newDev('stagey');
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'local-game', title: 'Local Game', kind: 'linked', url: 'http://localhost:5173/' });
  const r = await dev.publish(DB, env, pid, 'local-game');
  assert.equal(r.live, true); // a first game goes live on staging without review

  const key = await dev.createKey(DB, pid, 'k');
  const up = await apiDev(new Request('https://rg.test/api/dev/games/local-game/builds/1/files/index.html', { method: 'PUT', headers: { authorization: 'Bearer ' + key }, body: 'x' }), env, DB, new URL('https://rg.test/api/dev/games/local-game/builds/1/files/index.html'));
  assert.equal(up.status, 403); // staging hosts no files
  const connect = await worker.fetch(new Request('https://rg.test/sdk/connect?game=local-game&origin=' + encodeURIComponent('http://127.0.0.1:8080')), env, {});
  assert.doesNotMatch(await connect.text(), /Can't sign in here/);
  const play = await (await worker.fetch(new Request('https://rg.test/play/local-game'), env, {})).text();
  assert.match(play, /allow="[^"]*loopback-network/); // Chrome lets the frame reach localhost

  // Without STAGING, production is unchanged.
  delete env.STAGING; delete env.DEV_LOGIN;
  assert.doesNotMatch(await (await worker.fetch(new Request('https://rg.test/'), env, {})).text(), /Staging: test data only/);
  const g2 = await dev.createGame(DB, pid, { tags: ['test'], slug: 'local-two', title: 'Local Two', kind: 'linked', url: 'http://localhost:5174/' });
  assert.equal(g2.slug, 'local-two');
  const prod = await worker.fetch(new Request('https://rg.test/sdk/connect?game=local-game&origin=' + encodeURIComponent('http://127.0.0.1:8080')), env, {});
  assert.match(await prod.text(), /Can't sign in here/);
  const prodPlay = await (await worker.fetch(new Request('https://rg.test/play/local-game'), env, {})).text();
  assert.match(prodPlay, /id="game"/);
  assert.doesNotMatch(prodPlay, /loopback-network/);
});

test('games a developer adds after approval go under their studio and stay on their account', async () => {
  const { DB, env, newDev, upload } = await setup();
  const pid = await newDev('fajar');
  await dev.saveStudio(DB, pid, { slug: 'f7-developer', name: 'F7 Developer' });
  await dev.createGame(DB, pid, { tags: ['test'], slug: 'corebreaker', title: 'Corebreaker', studio: 'f7-developer' });
  await upload(pid, 'corebreaker', '1.0.0');
  await dev.publish(DB, env, pid, 'corebreaker');
  await dev.reviewGame(DB, env, 'corebreaker', { status: 'approved' });

  // No studio picked: it lands on the studio he was approved under, on the same account.
  const g = await dev.createGame(DB, pid, { tags: ['test'], slug: 'tornado', title: 'Tornado' });
  assert.equal(g.studio?.slug ?? g.studio, 'f7-developer');
  assert.equal((await getGame(DB, 'tornado')).owner_id, pid);
  await upload(pid, 'tornado', '1.0.0');
  assert.equal((await dev.publish(DB, env, pid, 'tornado')).live, true);
  assert.deepEqual((await dev.myGames(DB, pid)).map(x => x.slug).sort(), ['corebreaker', 'tornado']);

  // Picking no studio on purpose still works, and the default can be changed after.
  assert.equal((await getGame(DB, (await dev.createGame(DB, pid, { tags: ['test'], slug: 'solo', title: 'Solo', studio: null })).slug)).studio, null);
  await dev.updateGame(DB, pid, 'tornado', { studio: null });
  assert.equal((await getGame(DB, 'tornado')).studio, null);
});

test('a developer with one studio and no games yet gets it by default; others get none', async () => {
  const { DB, newDev } = await setup();
  const a = await newDev('one'), b = await newDev('two');
  await dev.saveStudio(DB, a, { slug: 'one-studio', name: 'One Studio' });
  await dev.saveStudio(DB, b, { slug: 'two-a', name: 'Two A' });
  await dev.saveStudio(DB, b, { slug: 'two-b', name: 'Two B' });
  assert.equal((await getGame(DB, (await dev.createGame(DB, a, { tags: ['test'], slug: 'ga', title: 'Ga' })).slug)).studio, 'one-studio');
  assert.equal((await getGame(DB, (await dev.createGame(DB, b, { tags: ['test'], slug: 'gb', title: 'Gb' })).slug)).studio, null);
});
