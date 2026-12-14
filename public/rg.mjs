#!/usr/bin/env node
// RookieGamers CLI. No dependencies, Node 18+.
//   node rg.mjs init <slug> [--title "My Game"]       starter game wired to the SDK
//   node rg.mjs create <slug> --title "My Game"       create the listing (add --linked --url https://... for your own site)
//   node rg.mjs deploy <dir> --game <slug> [--version 1.0.1] [--no-publish]
//   node rg.mjs publish <slug> [--version 1.0.1]
//   node rg.mjs deploy <dir> --game <slug> --hackathon <hackathon>   upload and enter a hackathon (never published)
//   node rg.mjs hackathons | enter <slug> <hackathon>
//   node rg.mjs set <slug> --social-accounts on|off      change a setting (also --title, --blurb, --url)
//   node rg.mjs games | stats <slug> | server-key <slug>
// Set ROOKIEGAMERS_API_KEY (make a key at https://rookiegamers.com/dev). ROOKIEGAMERS_URL points elsewhere for testing.
import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const SITE = (process.env.ROOKIEGAMERS_URL || 'https://rookiegamers.com').replace(/\/$/, '');
const KEY = process.env.ROOKIEGAMERS_API_KEY;
const [cmd, ...rest] = process.argv.slice(2);
const flags = {}, args = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) { const k = rest[i].slice(2); flags[k] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true; } else args.push(rest[i]);
}
const die = msg => { console.error(msg); process.exit(1); };
const onOff = v => (v === undefined ? undefined : v === true || /^(on|true|yes|1)$/i.test(v));

async function api(method, path, body, raw) {
  if (!KEY) die(`Set ROOKIEGAMERS_API_KEY first. Make a key at ${SITE}/dev`);
  const headers = { authorization: `Bearer ${KEY}` };
  if (body && !raw) headers['content-type'] = 'application/json';
  const r = await fetch(SITE + path, { method, headers, body: raw ? body : body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && r.status !== 422) die(j.error || `${method} ${path} failed (${r.status})`);
  return j;
}

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p)); else out.push(p);
  }
  return out;
}

const enterReport = r => console.log(r.message || 'Entered.');

function report(r) {
  for (const p of r.problems || []) console.log('  ✗ ' + p);
  for (const w of r.warnings || []) console.log('  ! ' + w);
  console.log(r.live ? `Live: ${r.url}` : r.pending ? `Waiting for review. ${r.message || ''}` : 'Not published. Fix the problems above and publish again.');
}

if (cmd === 'init') {
  const slug = args[0] || die('Usage: rg init <slug>');
  const r = await fetch(SITE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'scaffold_game', arguments: { slug, title: flags.title || slug } } }) });
  const files = JSON.parse((await r.json()).result.content[0].text).files;
  await mkdir(slug, { recursive: true });
  for (const f of files) await writeFile(join(slug, f.path), f.content);
  console.log(`Made ./${slug}. Open ${slug}/index.html?rg_test=1 to play it in test mode, then:\n  node rg.mjs create ${slug} --title "${flags.title || slug}" --tags arcade\n  node rg.mjs deploy ./${slug} --game ${slug}`);
} else if (cmd === 'create') {
  const slug = args[0] || die('Usage: rg create <slug> --title "My Game" --tags puzzle,arcade');
  const tags = String(flags.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  if (!tags.length) die('Pass --tags with at least one tag, like --tags puzzle,arcade. Tags match advertisers to your game and tie its ad revenue to your account.');
  const body = { slug, title: flags.title || slug, tags, blurb: flags.blurb, kind: flags.linked ? 'linked' : 'hosted', url: flags.url, socialAccounts: onOff(flags['social-accounts']) };
  const r = await api('POST', '/api/dev/games', body);
  console.log(`Created ${r.game.slug} (${r.game.kind}). ${r.game.kind === 'hosted' ? `Next: node rg.mjs deploy <dir> --game ${slug}` : `Next: node rg.mjs publish ${slug}`}`);
} else if (cmd === 'deploy') {
  const dir = args[0] || die('Usage: rg deploy <dir> --game <slug>');
  const slug = flags.game || die('Pass --game <slug>');
  if (!(await stat(dir)).isDirectory()) die(`${dir} isn't a folder`);
  const version = flags.version || new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const files = await walk(dir);
  console.log(`Uploading ${files.length} files as ${slug}@${version}`);
  for (const f of files) {
    const rel = relative(dir, f).split(sep).join('/');
    await api('PUT', `/api/dev/games/${slug}/builds/${version}/files/${rel.split('/').map(encodeURIComponent).join('/')}`, await readFile(f), true);
    process.stdout.write('.');
  }
  console.log('');
  if (flags.hackathon) enterReport(await api('POST', `/api/dev/games/${slug}/hackathon`, { hackathon: flags.hackathon }));
  else if (flags['no-publish']) console.log(`Uploaded. Publish with: node rg.mjs publish ${slug} --version ${version}`);
  else report(await api('POST', `/api/dev/games/${slug}/publish`, { version }));
} else if (cmd === 'publish') {
  report(await api('POST', `/api/dev/games/${args[0] || die('Usage: rg publish <slug>')}/publish`, { version: flags.version }));
} else if (cmd === 'hackathons') {
  const r = await api('GET', '/api/dev/hackathons');
  if (!r.open.length) console.log('No hackathons are taking entries right now.');
  for (const h of r.open) console.log(`${h.slug.padEnd(24)} ${h.title}  (entries close ${h.entriesClose ? new Date(h.entriesClose).toLocaleString() : 'with voting'})`);
  for (const e of r.entries) console.log(`  ${e.game} in ${e.hackathon}: ${e.status}${e.shareUrl ? `  share: ${e.shareUrl}` : ''}`);
} else if (cmd === 'enter') {
  enterReport(await api('POST', `/api/dev/games/${args[0] || die('Usage: rg enter <slug> <hackathon>')}/hackathon`, { hackathon: args[1] || die('Usage: rg enter <slug> <hackathon>') }));
} else if (cmd === 'set') {
  const slug = args[0] || die('Usage: rg set <slug> --social-accounts on|off');
  const body = { title: flags.title, blurb: flags.blurb, url: flags.url, socialAccounts: onOff(flags['social-accounts']) };
  Object.keys(body).forEach(k => body[k] === undefined && delete body[k]);
  if (!Object.keys(body).length) die('Nothing to change. Pass --social-accounts on|off, --title, --blurb or --url.');
  const r = await api('PATCH', `/api/dev/games/${slug}`, body);
  console.log(`Saved ${r.game.slug}. Social accounts: ${r.game.socialAccounts ? 'on' : 'off'}.`);
} else if (cmd === 'games') {
  for (const g of (await api('GET', '/api/dev/games')).games) console.log(`${g.slug.padEnd(24)} ${(g.status || (g.live ? 'live' : 'draft')).padEnd(8)}  ${g.kind}  ${g.version || ''}${g.status === 'rejected' && g.review?.note ? `  (${g.review.note})` : ''}`);
} else if (cmd === 'stats') {
  console.log(JSON.stringify(await api('GET', `/api/dev/games/${args[0] || die('Usage: rg stats <slug>')}/stats`), null, 2));
} else if (cmd === 'server-key') {
  const r = await api('POST', `/api/dev/games/${args[0] || die('Usage: rg server-key <slug>')}/server-key`, {});
  console.log(`Server key (shown once, keep it on your server only):\n${r.key}`);
} else {
  console.log(`RookieGamers CLI\n  init <slug>            starter game\n  create <slug>          create the listing\n  deploy <dir> --game s  upload and publish\n  deploy <dir> --game s --hackathon h  upload and enter a hackathon\n  hackathons             hackathons taking entries\n  enter <slug> <hack>    enter a game in a hackathon\n  publish <slug>         publish the latest build\n  set <slug> --social-accounts on|off  change a setting\n  games                  your games\n  stats <slug>           plays and playtime\n  server-key <slug>      key for trusted server scores\nDocs: ${SITE}/docs`);
}
