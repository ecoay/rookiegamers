// The developer page (/dev) for a signed-in developer: the site's left rail, then "Your games" as one
// row per game with its status and next step. Opening a row shows that game's panel (stats, the next
// step, studio, Clips, Store products, Ads). Keys and AI setup, studios and money sit in a strip of
// sheets at the top instead of long sections. Colors come from home.css; public/dev.css lays it out.

import { coverSrc, sizedSrc } from './db.js';
import { rail, icon } from './home.js';
import { canonical, ldJSON, GA4_HEAD } from './seo/site.js';
import { FOOTER_LINKS } from './seo/copy.js';
import { FEEDBACK_STATUS } from './community.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex = c => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#7c3aed');
const compact = n => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : String(n));

// Status label, chip class and the row's next step.
const STATUS = {
  live: ['Live', 'live', 'Open game page'],
  pending: ['In review', 'wait', 'Waiting for review'],
  rejected: ['Not approved', 'off', 'Fix and publish again'],
  draft: ['Not published', 'off', 'Finish and publish'],
};

const thumb = (g, cls = 'gth') => {
  const img = sizedSrc(coverSrc(g), 320);
  return `<span class="${cls}" style="--c:${hex(g.color)}">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : esc((g.title || '?').charAt(0).toUpperCase())}</span>`;
};

function row(g, studioName, plays) {
  const [label, cls, next] = STATUS[g.status] || STATUS.draft;
  const sub = [studioName || g.developer, g.kind === 'linked' ? 'Linked' : 'Uploaded'].filter(Boolean).join(' · ');
  const hay = [g.title, g.slug, studioName, g.developer, label].join(' ').toLowerCase();
  return `<div class="row" data-g="${esc(g.slug)}" data-live="${g.live ? 1 : 0}" data-q="${esc(hay)}">
<a class="hit" href="#g=${esc(g.slug)}" aria-label="Open ${esc(g.title)}"></a>${thumb(g)}
<div class="nm"><b>${esc(g.title)}</b><small>${esc(sub)}${plays ? ` · ${compact(plays)} plays` : ''}</small></div>
<span class="chip ${cls}">${label}</span>
${g.live ? `<a class="nx" href="/play/${esc(g.slug)}" target="_blank" rel="noopener">${next}</a>` : `<a class="nx" href="#g=${esc(g.slug)}&publish">${next}</a>`}
${icon('chev', 'sm')}</div>`;
}

// The owner's edit form: everything the developer API lets them change (PATCH /api/dev/games/<slug>,
// PUT .../cover for uploaded art). public/dev.js sends it.
function editForm(g) {
  const img = coverSrc(g);
  const f = (name, label, value, attrs = '') => `<label>${label}<input name="${name}" value="${esc(value ?? '')}" ${attrs}></label>`;
  const sel = (name, label, value, opts) => `<label>${label}<select name="${name}">${opts.map(([v, l]) => `<option value="${v}"${value === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
  const chk = (name, label, on) => `<label class="chk"><input type="checkbox" name="${name}"${on ? ' checked' : ''}> ${label}</label>`;
  return `<form class="form gf ed" data-edit="${esc(g.slug)}" data-kind="${esc(g.kind)}">
${f('title', 'Title', g.title, 'required minlength="2" maxlength="40"')}
<label>Description<textarea name="blurb" rows="3" maxlength="280" placeholder="One or two lines players see on the game page and in search">${esc(g.blurb || '')}</textarea></label>
<div class="cov"><div class="prev" style="--c:${hex(g.color)}">${img ? `<img src="${esc(sizedSrc(img, 640))}" alt="Key art">` : '<span>No art yet</span>'}</div>
<div><label class="up">Key art (16:9, you crop it next)<input type="file" name="coverFile" accept="image/png,image/jpeg,image/webp,image/gif,image/avif"></label>
${f('cover', 'Or an image link (https), or a file in your build like cover.png', g.cover)}</div></div>
${f('tags', 'Tags, comma separated (at least 1, up to 8, like action, puzzle, multiplayer)', (g.tags || []).join(', '), 'required')}
<p class="muted small">Tags help match the right advertisers to your game and tie its ad revenue to your account.</p>
${sel('kind', 'Where it runs', g.kind, [['hosted', 'Uploaded to RookieGamers (by my AI or the CLI)'], ['linked', 'At its own link (my site, Vercel, itch...)']])}
<p class="muted small" data-kind-note hidden>Switching changes where players load the game from.${g.live ? ' It takes the game down until you publish it again.' : ''}${g.kind === 'hosted' ? ' Your uploaded builds are kept in case you switch back.' : ''}</p>
<div data-linkf${g.kind === 'linked' ? '' : ' hidden'}>${f('url', 'Game link', g.url, 'placeholder="https://"') + f('origins', 'Sites allowed to use your key (comma separated)', (g.origins || []).join(', '))}</div>
<div class="two">${f('color', 'Card color', hex(g.color), 'type="color"')}
${sel('devices', 'Plays on', g.devices || 'both', [['both', 'Phone and computer'], ['desktop', 'Computer'], ['mobile', 'Phone']])}</div>
${sel('wallet', 'Crypto wallet', g.wallet || 'none', [['none', 'Not used'], ['optional', 'Optional (unlocks extras)'], ['required', 'Required (Web3 Arcade, 18+)']])}
<div class="two">${f('scoreLabel', 'Leaderboard score name', g.scoreLabel || 'Score', 'maxlength="20"')}
${sel('scoreOrder', 'Best score is', g.scoreOrder || 'desc', [['desc', 'Highest'], ['asc', 'Lowest (like a time)']])}</div>
${chk('multiplayer', 'Multiplayer', g.multiplayer)}
${chk('coin', 'Take RookieGamers coin as a discounted way to pay', g.coin)}
<div data-payout${g.coin ? '' : ' hidden'}>${f('payoutWallet', 'Solana address for your coin share', g.payoutWallet, 'placeholder="Your wallet address"')}</div>
${chk('socialAccounts', "Uses players' linked social accounts (ids and handles)", g.socialAccounts)}
<div class="acts"><button class="btn small" type="submit">Save</button><span class="msg" role="status"></span></div></form>`;
}

// Enter a game into a hackathon without publishing it on the main site.
function hackBlock(g, hacks, entered) {
  const mine = entered[g.slug] || [], left = hacks.filter(h => !mine.some(e => e.slug === h.slug));
  if (!mine.length && !left.length) return '';
  return `<div class="hkin"><h4>${icon('party')}Hackathons</h4>${mine.map(e => `<p><a href="/hackathon/${esc(e.slug)}">${esc(e.title)}</a>: ${e.status === 'approved' ? 'entered' : 'waiting for approval'} <button class="btn ghost small" type="button" data-hk-out="${esc(e.slug)}" data-game="${esc(g.slug)}">Withdraw</button></p>`).join('')}${mine.length && g.kind === 'hosted' ? '<p class="muted small">To update your entry, upload a new build with your AI or the CLI. The hackathon always plays your newest upload, no review needed.</p>' : ''}
${left.length && !g.live ? `<p class="muted small">Enter it here instead of publishing: it plays from the hackathon and stays off the main site until after voting.</p>` : ''}${left.length ? `<div class="acts"><select data-hk-for="${esc(g.slug)}" aria-label="Hackathon">${left.map(h => `<option value="${esc(h.slug)}">${esc(h.title)}</option>`).join('')}</select><button class="btn small" type="button" data-hk-enter="${esc(g.slug)}">Enter hackathon</button></div>` : ''}</div>`;
}

function pane(g, studios, plays, m, hacks = [], entered = {}, rating = null, reports = 0) {
  const [label, cls] = STATUS[g.status] || STATUS.draft;
  const studio = studios.find(s => s.slug === g.studio);
  const next = g.status === 'live'
    ? `<p>It's live. Players find it on the home page and in other games.</p><div class="acts"><a class="btn small" href="/play/${esc(g.slug)}" target="_blank" rel="noopener">Open game page</a><button class="btn ghost small" type="button" data-unpub="${esc(g.slug)}">Take down</button></div>`
    : g.status === 'pending'
      ? `<p>We're playing it now. It goes live as soon as it's approved, and your next games skip this step.</p>`
      : `${g.status === 'rejected' && g.review?.note ? `<p class="note err">Not approved: ${esc(g.review.note)}</p>` : ''}<p>${g.kind === 'hosted'
        ? 'Upload a build with your AI or the CLI (it needs an index.html with the SDK), then publish it here.'
        : 'Your game runs at its own link. Add the SDK to it, then publish.'}${g.status === 'draft' ? ' Your first game gets a quick review before it goes live.' : ''}</p>
<div class="acts"><button class="btn small" type="button" data-pub="${esc(g.slug)}">${g.status === 'rejected' ? 'Publish again' : 'Publish'}</button><a class="btn ghost small" href="/docs" target="_blank">SDK docs</a></div>`;
  const sec = (id, ic, title, sub, body, open = false) => `<details class="sec" data-sec="${id}"${open ? ' open' : ''}><summary>${icon(ic)}<span><b>${title}</b><small>${sub}</small></span>${icon('chev', 'sm')}</summary><div class="sb">${body}</div></details>`;
  return `<section class="gp" data-g="${esc(g.slug)}" hidden aria-label="${esc(g.title)}">
<div class="cv" style="--c:${hex(g.color)}">${coverSrc(g) ? `<img src="${esc(sizedSrc(coverSrc(g), 640))}" alt="">` : `<span>${esc((g.title || '?').charAt(0).toUpperCase())}</span>`}<span class="chip ${cls}">${label}</span>
<label class="cvup">${icon('upload', 'sm')}${coverSrc(g) ? 'Change art' : 'Add art'}<input type="file" data-cover="${esc(g.slug)}" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" aria-label="Upload key art for ${esc(g.title)}"></label></div>
<h2>${esc(g.title)}</h2>
<p class="by">${studio ? `${studio.logo ? `<img src="${esc(sizedSrc(studio.logo, 64))}" alt="" width="18" height="18">` : ''}<a href="/studio/${esc(studio.slug)}">${esc(studio.name)}</a>` : esc(g.developer || '')}</p>
<div class="stats"><div><small>Plays, 30 days</small><b>${compact(plays)}</b></div><div><small>Rookie Meter</small><b title="${rating && rating.count ? `${rating.average}/10 average from ${rating.count} ratings` : 'No ratings yet'}">${rating && rating.count ? `${rating.meter}% · ${rating.count}` : '-'}</b></div><div><small>Open reports</small><b><a href="#inbox=${esc(g.slug)}">${reports}</a></b></div><div><small>Kind</small><b>${g.kind === 'linked' ? 'Linked' : 'Uploaded'}</b></div><div><small>${g.kind === 'hosted' ? 'Live build' : 'Link'}</small><b title="${esc(g.kind === 'hosted' ? g.version || '' : g.url || '')}">${esc(g.kind === 'hosted' ? g.version || 'None' : (g.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '') || '-')}</b></div></div>
<div class="next${g.live ? '' : ' todo'}" data-next><h3>${g.live ? 'Next step' : g.status === 'pending' ? 'In review' : 'Finish and publish'}</h3>${next}${hackBlock(g, hacks, entered)}<p class="msg" role="status"></p></div>
<label class="stsel">Studio<select data-studio-for="${esc(g.slug)}" aria-label="Studio for ${esc(g.title)}"><option value="">None (shows your developer name)</option>${studios.map(st => `<option value="${esc(st.slug)}"${g.studio === st.slug ? ' selected' : ''}>${esc(st.name)}</option>`).join('')}</select></label>
${sec('edit', 'wand', 'Edit details', 'Title, description, key art, tags, link and settings', editForm(g))}
${sec('clips', 'film', 'Clips', m ? `Short gameplay clips for ads and the game page${m.clipCount ? ` · ${m.clipCount}` : ''}` : 'Short gameplay clips', m ? m.clipsHTML : '')}
${sec('store', 'bag', 'Store products', m ? `Items players can buy in the game${m.productCount ? ` · ${m.productCount}` : ''}` : 'Items players can buy', m ? m.storeHTML : '')}
${sec('ads', 'mega', 'Ads', m ? m.adsLabel : 'The ad loop', m ? m.adsHTML : '')}
${sec('delete', 'trash', 'Delete game', 'Remove it for good, published or not', `<p>This deletes ${esc(g.title)} for good: its listing, builds, key art, clips, store products, leaderboards, saves, reviews and stats. Money it earned and players' Hall of Fame finishes are kept, and you can reuse the link name <b>${esc(g.slug)}</b> for a new game.</p>
<p class="muted small">Picked uploaded or linked by mistake? You don't need to delete it: change Where it runs in Edit details.</p>
<label class="delc">Type ${esc(g.slug)} to confirm<input data-del-confirm="${esc(g.slug)}" autocomplete="off" spellcheck="false"></label>
<div class="acts"><button class="btn ghost small" type="button" data-del-game="${esc(g.slug)}" disabled>Delete game</button><span class="msg" role="status"></span></div>`)}
</section>`;
}

// The inbox: bug reports, feedback and ideas players sent from the game page or rg.feedback.send.
// public/dev.js filters it and saves each report's status and reply (POST /api/dev/inbox/<id>).
const KIND = { bug: 'Bug', feedback: 'Feedback', idea: 'Idea' };
function inboxBody(box, games) {
  const item = f => `<li class="fbi" data-fb="${esc(f.id)}" data-game="${esc(f.game)}" data-kind="${esc(f.kind)}" data-status="${esc(f.status)}">
<div class="fbh"><span class="chip ${f.kind === 'bug' ? 'off' : f.kind === 'idea' ? 'live' : 'wait'}">${KIND[f.kind] || esc(f.kind)}</span><b>${esc(f.gameTitle)}</b>${f.player ? `<a href="/u/${esc(f.player.id)}" target="_blank" rel="noopener">${esc(f.player.name)}</a>` : '<span class="muted">Deleted player</span>'}<small>${new Date(f.at).toISOString().slice(0, 16).replace('T', ' ')} UTC</small>${f.status === 'new' ? '<i class="newdot" title="New"></i>' : ''}</div>
<p class="fbt">${esc(f.text)}</p>
${Object.keys(f.context || {}).length ? `<details><summary>Details from the player's browser${f.context.data ? ' and the game' : ''}</summary><pre>${esc(JSON.stringify(f.context, null, 2))}</pre></details>` : ''}
<div class="fbf"><select aria-label="Status">${FEEDBACK_STATUS.map(st => `<option value="${st}"${st === f.status ? ' selected' : ''}>${st[0].toUpperCase() + st.slice(1)}</option>`).join('')}</select>
<input placeholder="Reply the player sees (optional)" maxlength="2000" value="${esc(f.reply || '')}" aria-label="Reply"><button class="btn small" type="button" data-fb-save>Save</button><span class="msg" role="status"></span></div></li>`;
  return `<p class="muted">Bug reports and feedback players send from your game pages (the Report a bug button) or from your game with <code>rg.feedback.send()</code>. Your AI can read them too with the MCP tool <code>list_feedback</code>.</p>
${box.items.length ? `<div class="fbfilt"><select id="fbGame" aria-label="Game"><option value="">All games</option>${games.map(g => `<option value="${esc(g.slug)}">${esc(g.title)}</option>`).join('')}</select>
<select id="fbKind" aria-label="Kind"><option value="">Bugs, feedback and ideas</option><option value="bug">Bugs</option><option value="feedback">Feedback</option><option value="idea">Ideas</option></select>
<select id="fbStatus" aria-label="Status"><option value="open">Open (new and seen)</option><option value="">Everything</option><option value="fixed">Fixed</option><option value="closed">Closed</option></select></div>
<ul class="fbl" id="fbList">${box.items.map(item).join('')}</ul><p class="muted" id="fbNone" hidden>Nothing here.</p>` : '<p class="muted">No reports yet.</p>'}`;
}

export function devHomePage({ me, site, isAdmin, games, keys, studios, plays, cash, agents, studiosHTML, scripts, jsonld = [], hacks = [], entered = {}, inbox = { new: 0, open: 0, items: [] }, ratings = {} }) {
  const live = games.filter(g => g.live).length;
  const studioName = slug => studios.find(s => s.slug === slug)?.name;
  const t = 'Your games · RookieGamers';
  const desc = 'Publish your web game on RookieGamers: get a developer key, add the SDK, and ship with the MCP server, Claude Code, Codex, the xAI API or the command-line tool.';
  const sheet = (id, title, body) => `<section class="sheet" id="sheet-${id}" hidden><div class="sh"><h2>${title}</h2><button class="x" type="button" data-close aria-label="Close">×</button></div>${body}</section>`;
  const keysBody = `<p class="muted">Make a key for tools that can't open a sign-in page. Apps that can sign in just use the MCP server below.</p>
<form class="form" id="keyForm" style="flex-direction:row;max-width:520px"><input name="label" placeholder="Key name, like laptop or claude" aria-label="Key name"><button class="btn" type="submit">Make key</button></form><div id="keyMsg" style="margin:10px 0"></div>
${keys.length ? `<table class="t"><tr><th>Name</th><th>Key</th><th>Last used</th><th></th></tr>${keys.map(k => `<tr><td>${esc(k.label)}</td><td><code>${esc(k.prefix)}...</code></td><td>${k.used_at ? new Date(k.used_at).toISOString().slice(0, 10) : 'never'}</td><td><button class="btn ghost small" data-del="${esc(k.prefix)}" type="button">Delete</button></td></tr>`).join('')}</table>` : ''}
${agents}<p><a href="/docs">The SDK and developer API reference</a></p>`;
  const addBody = `<form class="form gf" id="addForm">
<label>Game title<input name="title" required maxlength="40" placeholder="Like Lantern Run"></label>
<label>Link name (rookiegamers.com/play/...)<input name="slug" required pattern="[a-z0-9][a-z0-9-]{0,31}" placeholder="lantern-run"></label>
<label>Where it runs<select name="kind"><option value="linked">At its own link (my site, Vercel, itch...)</option><option value="hosted">Uploaded to RookieGamers (by my AI or the CLI)</option></select></label>
<label data-url>Game link<input name="url" placeholder="https://"></label>
<label>Tags, comma separated (at least 1, like puzzle, racing)<input name="tags" required placeholder="puzzle, multiplayer"></label>
<p class="muted small">Tags help match the right advertisers to your game and tie its ad revenue to your account.</p>
<div class="acts"><button class="btn" type="submit">Add game</button><span class="msg"></span></div></form>
<p class="muted small">Or ask your AI: once it's connected (see Developer key and AI setup) it can make, upload and publish games for you.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t}</title><meta name="description" content="${esc(desc)}"><meta name="robots" content="noindex">${GA4_HEAD}
<link rel="canonical" href="${esc(canonical('/dev'))}"><meta name="theme-color" content="#0b0b0b">
<link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/site.webmanifest"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bangers&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="/home.css"><link rel="stylesheet" href="/dev.css">${jsonld.map(b => `<script type="application/ld+json">${ldJSON(b)}</script>`).join('')}</head><body class="rg-home rg-dev">
${rail(me, '/dev')}
<div class="main">
<header class="bar">
<label class="search">${icon('search')}<input id="q" type="search" placeholder="Search your games..." aria-label="Search your games" autocomplete="off"></label>
<div class="acts"><a class="b me" href="/u/${esc(me.id)}#inventory"><span class="av${me.frame ? ` fr-${esc(me.frame)}` : ''}"><img src="${esc(me.avatar)}" alt=""></span><span>${esc(me.name)} <small>Lv ${me.level}</small></span></a></div>
</header>
<main class="dv">
<div class="dvh"><div><span class="kick">Developer</span><h1>Your games</h1><p>One row per game. Open a game to see its status, the next step, clips, products and ads.</p></div>
<button class="b lime" type="button" data-sheet="add">${icon('upload')}<span>Add a game</span></button></div>
<nav class="tools" aria-label="Developer tools">
<button type="button" data-sheet="keys" aria-expanded="false">${icon('key')}Developer key and AI setup</button>
<button type="button" data-sheet="studios" aria-expanded="false">${icon('home')}Your studios · ${studios.length}</button>
<button type="button" data-sheet="money" aria-expanded="false">${icon('coin')}Money and payouts</button>
<button type="button" data-sheet="inbox" aria-expanded="false">${icon('mega')}Player reports${inbox.new ? ` · <b class="newn">${inbox.new} new</b>` : ''}</button>
${isAdmin ? `<a href="/admin">${icon('shield')}Admin</a>` : ''}
</nav>
${sheet('add', 'Add a game', addBody)}
${sheet('keys', 'Developer key and AI setup', keysBody)}
${sheet('studios', 'Your studios', studiosHTML)}
${sheet('money', 'Money and payouts', cash.body)}
${sheet('inbox', 'Player reports', inboxBody(inbox, games))}
${games.length ? `<div class="filt" role="group" aria-label="Show"><button type="button" data-f="all" class="on" aria-pressed="true">All <i>${games.length}</i></button><button type="button" data-f="live" aria-pressed="false">Live <i>${live}</i></button><button type="button" data-f="off" aria-pressed="false">Not published <i>${games.length - live}</i></button></div>
<div class="gl"><div class="rows" id="rows">${games.map(g => row(g, studioName(g.studio), plays[g.slug] || 0)).join('')}<p class="none" id="none" hidden>No games match.</p></div>
<div class="panes">${games.map(g => pane(g, studios, plays[g.slug] || 0, cash.perGame[g.slug], hacks, entered, ratings[g.slug], inbox.items.filter(f => f.game === g.slug && (f.status === 'new' || f.status === 'seen')).length)).join('')}</div></div>`
    : `<div class="first"><h2>No games yet</h2><p>Add one with the button above, or connect your AI and ask it to make one.</p><button class="b lime" type="button" data-sheet="add">${icon('upload')}<span>Add a game</span></button> <button class="b out" type="button" data-sheet="keys">${icon('sparkles')}<span>Set up your AI</span></button></div>`}
</main>
<footer class="ft"><span>RookieGamers</span>${FOOTER_LINKS.map(([h, l]) => `<a href="${h}">${l}</a>`).join('')}</footer>
</div>
${scripts}<script src="/dev.js" defer></script>
</body></html>`;
}
