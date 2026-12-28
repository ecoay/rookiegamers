// The hackathon pages: /hackathons (the hub) and /hackathon/<slug>. They use the home page's shell
// (left rail, top bar, home.css colors) with public/hackathons.css for the layout. Data and voting
// rules live in src/hackathons.js.

import { coverSrc, sizedSrc, publicPlayer } from './db.js';
import { edgeCache } from './cache.js';
import { viewer, html } from './pages.js';
import { rail, icon } from './home.js';
import { canonical, GA4_HEAD } from './seo/site.js';
import { FOOTER_LINKS } from './seo/copy.js';
import { getHackathon, phase, submissionsOpen, judges, tally, NOTE_MAX, voteBox, VOTE_JS, VOTE_CSS, TEST_GEMS } from './hackathons.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex = c => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#8f6bff');
const compact = n => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : String(n));
const plural = (n, one, many = one + 's') => `${compact(n)} ${n === 1 ? one : many}`;
const SVG = {
  clock: '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6M12 2v3"/></svg>',
  chat: '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  bolt: '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>',
  flask: '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6M10 3v6L4.5 19a1.3 1.3 0 0 0 1.1 2h12.8a1.3 1.3 0 0 0 1.1-2L14 9V3"/><path d="M7 15h10"/></svg>',
  dot: '<span class="pulse" aria-hidden="true"></span>',
};

// "6h ago", printed by the server and kept fresh by the page script.
function ago(t, n = Date.now()) {
  const s = Math.max(0, (n - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
const left = ms => { const m = Math.max(0, Math.floor(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60);
  return d ? `${d}d ${h}h` : `${h}h ${m % 60}m`; };

// What a hackathon is called by length: "48h jam", "5-day jam". The jam runs until entries close;
// the voting that follows is its own period ("7 days of voting").
const span = ms => { const hrs = Math.round(ms / 3600e3); return hrs <= 96 ? [`${hrs}h`, `${hrs} hour`, `${hrs} hours`] : [`${Math.round(hrs / 24)}-day`, `${Math.round(hrs / 24)} day`, `${Math.round(hrs / 24)} days`]; };
function length(h) {
  const end = h.submit_close || h.vote_close, start = h.vote_open || h.created_at;
  if (!start || !end || end <= start) return null;
  const [s, b] = span(end - start);
  const vote = h.submit_close && h.vote_close > h.submit_close ? `${span(h.vote_close - h.submit_close)[2]} of voting` : '';
  return { short: `${s} jam`, big: `${b} jam`, vote };
}
// Winners the admin picked once voting closed: the winner big, then the runners-up.
const PLACE = { 1: 'Winner', 2: '2nd place', 3: '3rd place', 4: 'Honorable mention' };
const rating = e => e.votes ? `${e.avg.toFixed(1)}★ · ${plural(e.votes, 'vote')}` : 'No votes';
const playable = (e, h) => e.live || h.keep_open || e.place;
function winnerCard(e, h) {
  return `<article class="win"><a class="wart" href="/play/${esc(e.slug)}" style="--c:${hex(e.color)}">${(() => { const img = sizedSrc(coverSrc(e), 1280); return img ? `<img src="${esc(img)}" alt="">` : `<span class="poster">${esc(e.title)}</span>`; })()}<span class="trophy">🏆 Winner</span></a>
<div class="wb"><span class="kick">${esc(h.title)} winner</span><h3>${esc(e.title)}</h3><p class="by">by ${esc(e.developer)}</p>${e.blurb ? `<p>${esc(e.blurb)}</p>` : ''}
<div class="wst"><span>${icon('star')}${rating(e)}</span><span>${icon('pad')}${plural(e.plays, 'play')}</span>${h.prize ? `<span class="pill-p">Prize: ${esc(h.prize)}</span>` : ''}</div>
${playable(e, h) ? `<a class="b lime big" href="/play/${esc(e.slug)}">${icon('play')}<span>Play the winner</span></a>` : ''}</div></article>`;
}
function placeCard(e, h) {
  return `<article class="rup p${e.place}"><a href="/play/${esc(e.slug)}">${art(e)}<span class="medal">${PLACE[e.place]}</span></a><div><h3>${esc(e.title)}</h3><p class="by">by ${esc(e.developer)}</p><small>${rating(e)}</small></div></article>`;
}
// The results block for a closed hackathon whose winners were picked. Returns '' when none were.
function results(ents, h) {
  const placed = ents.filter(e => e.place).sort((a, b) => a.place - b.place);
  if (!placed.length) return '';
  const win = placed.find(e => e.place === 1), rest = placed.filter(e => e.place !== 1);
  return `${win ? `<section class="sec"><div class="sh2"><h2>The winner</h2></div>${winnerCard(win, h)}</section>` : ''}
${rest.length ? `<section class="sec"><div class="sh2"><h2>Runners-up</h2></div><div class="rups">${rest.map(e => placeCard(e, h)).join('')}</div></section>` : ''}`;
}

const STATE = { upcoming: ['Soon', 'soon'], voting: ['Open', 'open'], closed: ['Closed', 'closed'] };

function art(g, cls = 'cv') {
  const img = sizedSrc(coverSrc(g), 640);
  return `<span class="${cls}" style="--c:${hex(g.color)}">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : `<span class="poster">${esc(g.title)}</span>`}</span>`;
}

// Everything the pages show about entries: per game, its votes, plays and latest comments.
async function entryStats(DB, hackSlugs, me) {
  if (!hackSlugs.length) return [];
  const q = hackSlugs.map(() => '?').join(',');
  const rows = (await DB.prepare(`SELECT g.*, e.hackathon, e.added_at, e.place FROM hackathon_entries e JOIN games g ON g.slug = e.game WHERE e.hackathon IN (${q}) AND e.status = 'approved' ORDER BY e.added_at DESC`).bind(...hackSlugs).all()).results;
  if (!rows.length) return [];
  const games = [...new Set(rows.map(r => r.slug))], gq = games.map(() => '?').join(',');
  const [votes, plays, notes, mine, played] = await Promise.all([
    DB.prepare(`SELECT hackathon, game, COUNT(*) AS n, AVG(stars) AS avg, SUM(note != '') AS c FROM hackathon_votes WHERE hackathon IN (${q}) GROUP BY hackathon, game`).bind(...hackSlugs).all(),
    edgeCache(DB, `hack-plays:${[...games].sort().join(',')}`, 60, () => DB.prepare(`SELECT game, COUNT(*) AS n FROM plays WHERE game IN (${gq}) GROUP BY game`).bind(...games).all()),
    DB.prepare(`SELECT v.hackathon, v.game, v.note, v.stars, v.track, v.at, p.* FROM hackathon_votes v JOIN players p ON p.id = v.player_id WHERE v.hackathon IN (${q}) AND v.note != '' ORDER BY v.at DESC LIMIT 300`).bind(...hackSlugs).all(),
    me ? DB.prepare(`SELECT hackathon, game, stars, note FROM hackathon_votes WHERE player_id = ? AND hackathon IN (${q})`).bind(me.id, ...hackSlugs).all() : { results: [] },
    me ? DB.prepare(`SELECT DISTINCT game FROM plays WHERE player_id = ? AND game IN (${gq})`).bind(me.id, ...games).all() : { results: [] },
  ]);
  const key = r => r.hackathon + '/' + (r.game || r.slug);
  const V = new Map(votes.results.map(r => [key(r), r])), P = new Map(plays.results.map(r => [r.game, r.n]));
  const M = new Map(mine.results.map(r => [key(r), r])), played_ = new Set(played.results.map(r => r.game));
  const N = new Map();
  for (const r of notes.results) { const k = key(r); if (!N.has(k)) N.set(k, []); N.get(k).push({ note: r.note, stars: r.stars, judge: r.track === 'judge', at: r.at, player: publicPlayer(r) }); }
  return rows.map(g => {
    const v = V.get(key(g)) || { n: 0, avg: null, c: 0 };
    return { ...g, votes: v.n, avg: v.avg ? Math.round(v.avg * 10) / 10 : null, comments: v.c || 0, plays: P.get(g.slug) || 0,
      notes: N.get(key(g)) || [], mine: M.get(key(g)) || null, played: played_.has(g.slug), tagList: (() => { try { return JSON.parse(g.tags || '[]'); } catch { return []; } })() };
  });
}

function comment(n) {
  return `<div class="cm"><span class="av"><img src="${esc(n.player.avatar)}" alt=""></span><div><div class="cmh"><a href="/u/${esc(n.player.id)}">${esc(n.player.name)}</a>${n.judge ? '<span class="tg">Judge</span>' : ''}<span class="mut" data-ago="${n.at}">${ago(n.at)}</span><span class="cms">${n.stars}★</span></div><p>“${esc(n.note)}”</p></div></div>`;
}

// One playtest card. vote: render the inline stars and comment box (the hackathon's own page).
function playCard(e, h, { vote = false, me = null, showHack = false } = {}) {
  const p = phase(h), open = p === 'voting';
  const stars = [1, 2, 3, 4, 5].map(n => `<button type="button" data-s="${n}" aria-label="${n} star${n > 1 ? 's' : ''}"${e.mine && e.mine.stars >= n ? ' class="on"' : ''}${open ? '' : ' disabled'}>★</button>`).join('');
  const hint = !open ? (p === 'upcoming' ? 'Voting opens soon. Play it now.' : e.mine ? `You voted ${e.mine.stars} of 5.` : 'Voting has closed.')
    : !me ? `<a href="/signin?next=${encodeURIComponent('/hackathon/' + h.slug + '#e-' + e.slug)}">Sign in</a> to vote.`
    : e.mine ? `You voted ${e.mine.stars} of 5. Change it any time before voting closes.` : 'Tap the stars to vote.';
  const notes = vote ? e.notes.slice(0, 3) : e.notes.slice(0, 1);
  return `<article class="pc" id="e-${esc(e.slug)}" data-game="${esc(e.slug)}" data-hk="${esc(h.slug)}">
<a class="pcov" href="/play/${esc(e.slug)}" aria-label="Play ${esc(e.title)}">${art(e)}<span class="pl">${icon('play')}</span></a>
<div class="pci"><h3>${esc(e.title)}</h3><div class="by">by ${esc(e.developer)} <i>|</i> <span data-ago="${e.added_at}">${ago(e.added_at)}</span>${showHack ? ` <i>|</i> <a href="/hackathon/${esc(h.slug)}">${esc(h.title)}</a>` : ''}</div>
<p>${esc(e.blurb || 'A hackathon entry.')}</p>${e.tagList.length ? `<div class="tags">${e.tagList.slice(0, 3).map(t => `<span>${esc(String(t).replace(/\b\w/g, m => m.toUpperCase()))}</span>`).join('')}</div>` : ''}</div>
<div class="pca">${e.live || h.keep_open || p !== 'closed' ? `<a class="b lime sm" href="/play/${esc(e.slug)}">${icon('play')}<span>Play build</span></a>` : '<span class="b out sm" title="Voting is over and this entry isn\'t published">Closed</span>'}
${vote ? '' : `<a class="b out sm" href="/hackathon/${esc(h.slug)}#e-${esc(e.slug)}">${icon('star')}<span>Vote</span>${e.avg ? `<b>${e.avg.toFixed(1)}★</b>` : ''}</a>`}
${vote && p !== 'closed' ? `<button class="b ${me && e.owner_id === me.id ? 'lime' : 'out'} sm" type="button" data-share="${esc(e.slug)}" data-title="${esc(e.title)}" data-hkt="${esc(h.title)}" data-votes="${e.votes}" data-mine="${me && e.owner_id === me.id ? 1 : ''}">${icon('mega')}<span>${me && e.owner_id === me.id ? 'Get votes: share' : 'Share'}</span></button>` : ''}
<span class="st">${icon('pad')}${plural(e.plays, 'play')}</span><span class="st">${SVG.chat}${plural(e.comments, 'comment')}</span>${vote ? `<span class="st">${icon('star')}${e.avg ? `${e.avg.toFixed(1)}★ · ` : ''}${plural(e.votes, 'vote')}</span>` : ''}</div>
${vote ? voteBox(e, h, me, { open, hint }) : ''}
${notes.length ? `<div class="pcc">${notes.map(comment).join('')}</div>` : ''}</article>`;
}

function shell({ me, title, desc, path, body, scripts = '', robots, image }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">${robots ? `<meta name="robots" content="${esc(robots)}">` : ''}${GA4_HEAD}
<meta property="og:site_name" content="RookieGamers"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:type" content="website"><meta property="og:url" content="${esc(canonical(path))}"><meta property="og:image" content="${esc(image || canonical('/img/og.jpg'))}"><meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${esc(canonical(path))}"><meta name="theme-color" content="#0b0b0b">
<link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/site.webmanifest"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bangers&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="/home.css"><link rel="stylesheet" href="/hackathons.css"></head><body class="rg-home rg-hk">
${rail(me, '/hackathons')}
<div class="main">
<header class="bar"><a class="b out" href="/hackathons">${icon('star')}<span>Hackathons</span></a>
<div class="acts"><a class="b ai" href="/dev">${icon('upload')}<span>Publish a game</span></a>
${me ? `<a class="b me" href="/u/${esc(me.id)}#inventory"><span class="av${me.frame ? ` fr-${esc(me.frame)}` : ''}"><img src="${esc(me.avatar)}" alt=""></span><span>${esc(me.name)}</span></a>` : `<a class="b out" href="/signin?next=${encodeURIComponent(path)}">${icon('user')}<span>Sign In</span></a>`}</div></header>
<main class="hk">${body}</main>
<footer class="ft"><span>RookieGamers</span>${FOOTER_LINKS.map(([h, l]) => `<a href="${h}">${l}</a>`).join('')}</footer>
</div>
<script>${CLIENT}</script>${scripts}
</body></html>`;
}

// Countdowns tick and "6h ago" stays fresh; times show in the player's own time zone.
const CLIENT = `(()=>{const left=ms=>{const m=Math.max(0,Math.floor(ms/6e4)),d=Math.floor(m/1440),h=Math.floor(m%1440/60);return d?d+'d '+h+'h':h+'h '+(m%60)+'m'};
const ago=t=>{const s=Math.max(0,(Date.now()-t)/1e3);return s<60?'just now':s<3600?Math.floor(s/60)+'m ago':s<86400?Math.floor(s/3600)+'h ago':Math.floor(s/86400)+'d ago'};
const tick=()=>{document.querySelectorAll('[data-until]').forEach(e=>{const ms=+e.dataset.until-Date.now();e.textContent=ms>0?left(ms):'now'});document.querySelectorAll('[data-ago]').forEach(e=>e.textContent=ago(+e.dataset.ago))};
document.querySelectorAll('time[data-t]').forEach(e=>e.textContent=new Date(+e.dataset.t).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}));document.querySelectorAll('time[data-d]').forEach(e=>e.textContent=new Date(+e.dataset.d).toLocaleDateString([],{month:'short',day:'numeric'}));tick();setInterval(tick,3e4)})();`;

// The pop-up forms: host a hackathon (hub) and enter a game (a hackathon's page). Both post JSON
// to /api/hackathons and show what happened in the form.
const field = (label, input) => `<label>${label}${input}</label>`;
const HOST_FORM = `<dialog class="dlg hkdlg" id="hostDlg"><form id="hostForm"><h3>Host a hackathon</h3><p>Pitch it and we'll review it, usually within a day. Once it's approved it shows up here and developers can enter their games.</p>
${field('Name', '<input name="title" required minlength="3" maxlength="80" placeholder="Like One Button. No Mercy.">')}
${field('Theme and rules', '<textarea name="blurb" required minlength="10" maxlength="2000" rows="4" placeholder="Make a game with just one input. 48 hours. Any engine."></textarea>')}
${field('Prize (optional)', '<input name="prize" maxlength="200" placeholder="Like 5,000 gems, or a featured spot">')}
<div class="three">${field('Starts', '<input type="date" name="voteOpen">')}${field('Entries close', '<input type="date" name="submitClose" required>')}${field('Voting closes', '<input type="date" name="voteClose" required>')}</div>
<p class="mut small">Developers enter games until the end of "Entries close". Players keep playing and voting until the end of "Voting closes", so give their audiences a few days.</p>
<div class="row"><button class="b lime" type="submit">Send for review</button><button class="b out" type="button" data-close>Cancel</button></div><p class="fmsg" role="status"></p></form></dialog>`;
const FORMS_JS = `<script>(()=>{const post=async(u,b)=>{const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Something went wrong.');return j};
document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>document.getElementById(b.dataset.open).showModal());
document.querySelectorAll('dialog [data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
const day0=v=>v?new Date(v+'T00:00:00').getTime():null,day1=v=>v?new Date(v+'T23:59:59').getTime():null;
const hf=document.getElementById('hostForm');if(hf)hf.onsubmit=async e=>{e.preventDefault();const x=new FormData(hf),m=hf.querySelector('.fmsg');m.textContent='Sending...';
 try{await post('/api/hackathons',{title:x.get('title'),blurb:x.get('blurb'),prize:x.get('prize'),voteOpen:day0(x.get('voteOpen')),submitClose:day1(x.get('submitClose')),voteClose:day1(x.get('voteClose'))});location.hash='mine';location.reload()}catch(err){m.textContent=err.message}};
const ef=document.getElementById('enterForm');if(ef)ef.onsubmit=async e=>{e.preventDefault();const m=ef.querySelector('.fmsg');m.textContent='Sending...';
 try{await post('/api/hackathons/'+ef.dataset.hk+'/enter',{game:new FormData(ef).get('game')});location.reload()}catch(err){m.textContent=err.message}};
if(location.hash==='#host'&&document.getElementById('hostDlg'))document.getElementById('hostDlg').showModal();})();</script>`;
const REVIEW = { pending: ['Waiting for review', 'soon'], rejected: ['Not approved', 'closed'], approved: ['Approved', 'open'] };

function clock(h, n) {
  const p = phase(h, n), L = length(h);
  const subOpen = p !== 'closed' && h.submit_close && n < h.submit_close;
  const until = p === 'upcoming' ? h.vote_open : h.vote_close;
  const label = p === 'upcoming' ? 'Starts in' : p === 'voting' ? 'Voting ends in' : 'Voting closed';
  return `<a class="clock" href="/hackathon/${esc(h.slug)}"><span class="tape">${SVG.clock}<b>${esc(L ? L.big + (L.vote ? ' + ' + L.vote : '') : 'Game jam')}</b></span>
${subOpen ? `<span class="ends"><span>${icon('upload')}</span><span><small>Entries close in</small><b data-until="${h.submit_close}">${left(h.submit_close - n)}</b></span></span>` : ''}
<span class="ends${subOpen ? ' two' : ''}">${icon('flame')}<span><small>${label}</small>${until && p !== 'closed' ? `<b data-until="${until}">${left(until - n)}</b>` : `<b class="sm">${p === 'closed' ? 'Results are in' : 'No end date'}</b>`}</span></span><span class="cn">${esc(h.title)}</span></a>`;
}

// "Entries close Dec 16 · Voting closes Dec 23", in the player's own time zone.
const dayT = t => `<time data-d="${t}">${esc(new Date(t).toUTCString().slice(5, 11))}</time>`;
const dateLine = h => [h.vote_open && Date.now() < h.vote_open ? `Starts ${dayT(h.vote_open)}` : '', h.submit_close ? `Entries close ${dayT(h.submit_close)}` : '', h.vote_close ? `Voting closes ${dayT(h.vote_close)}` : ''].filter(Boolean).join(' · ');

function collage(list) {
  const pics = list.slice(0, 3);
  if (!pics.length) return '<div class="collage none"><span class="poster">Your game here</span></div>';
  return `<div class="collage n${pics.length}">${pics.map((g, i) => `<a class="ph p${i}" href="/play/${esc(g.slug)}" aria-label="${esc(g.title)}">${art(g)}</a>`).join('')}</div>`;
}

function feedItem(f) {
  return `<li><span class="av"><img src="${esc(f.avatar)}" alt=""></span><div><div class="fh"><span>${f.text}</span><span class="mut" data-ago="${f.at}">${ago(f.at)}</span></div>${f.quote ? `<p>“${esc(f.quote)}”</p>` : ''}</div></li>`;
}

async function feed(DB, slugs, limit = 6) {
  if (!slugs.length) return [];
  const q = slugs.map(() => '?').join(',');
  const [votes, adds] = await Promise.all([
    DB.prepare(`SELECT v.*, g.title AS gtitle, p.* , v.at AS vat FROM hackathon_votes v JOIN players p ON p.id = v.player_id JOIN games g ON g.slug = v.game WHERE v.hackathon IN (${q}) ORDER BY v.at DESC LIMIT ?`).bind(...slugs, limit).all(),
    DB.prepare(`SELECT e.added_at, e.game, g.title, g.color, g.cover, g.kind, h.title AS htitle FROM hackathon_entries e JOIN games g ON g.slug = e.game JOIN hackathons h ON h.slug = e.hackathon WHERE e.hackathon IN (${q}) AND e.status = 'approved' ORDER BY e.added_at DESC LIMIT ?`).bind(...slugs, limit).all(),
  ]);
  const items = votes.results.map(r => { const p = publicPlayer(r);
    return { at: r.vat, avatar: p.avatar, text: `<b>${esc(p.name)}</b>${r.track === 'judge' ? ' <span class="tg">Judge</span>' : ''} ${r.note ? 'left feedback on' : `gave ${r.stars}★ to`} <b>${esc(r.gtitle)}</b>`, quote: r.note || '' }; })
    .concat(adds.results.map(r => ({ at: r.added_at, avatar: sizedSrc(coverSrc(r), 320) || '/brand/rg-mark-64.png', text: `<b>${esc(r.title)}</b> joined <b>${esc(r.htitle)}</b>` })));
  return items.sort((a, b) => b.at - a.at).slice(0, limit);
}

function testers(e, h) {
  if (!e) return '';
  const need = Math.max(0, 10 - e.votes);
  return `<section class="side tst"><h2>${icon('users')}Looking for testers</h2><div class="tcard"><a class="tcov" href="/play/${esc(e.slug)}" target="_blank" rel="noopener">${art(e)}<b class="ttl">${esc(e.title)}</b></a>
<div class="tb"><div class="tby"><span>by ${esc(e.developer)}</span>${need ? `<span class="need">${SVG.flask}Needs ${need} more playtest${need === 1 ? '' : 's'}</span>` : ''}</div><p>${esc(e.blurb || '')}</p>
<div class="tact"><a class="b lime" href="/play/${esc(e.slug)}" target="_blank" rel="noopener">${icon('users')}<span>Join playtest</span></a><a class="b out sq" href="/hackathon/${esc(h.slug)}#e-${esc(e.slug)}" aria-label="Comments">${SVG.chat}<span>${e.comments}</span></a></div></div></div></section>`;
}

export async function hackathonsPage(DB, req) {
  const n = Date.now();
  const me = await viewer(DB, req);
  const hacks = (await DB.prepare(`SELECT h.*, (SELECT COUNT(*) FROM hackathon_entries e WHERE e.hackathon = h.slug AND e.status = 'approved') AS entries,
    (SELECT COUNT(*) FROM hackathon_votes v WHERE v.hackathon = h.slug) AS votes, (SELECT MAX(at) FROM hackathon_votes v WHERE v.hackathon = h.slug) AS last FROM hackathons h WHERE h.published = 1`).all()).results;
  const live = hacks.filter(h => phase(h, n) !== 'closed');
  // Only running hackathons feed the playtest list; finished ones live under Past hackathons.
  const show = live;
  const [ents, testersN, fd] = await Promise.all([entryStats(DB, show.map(h => h.slug), me),
    DB.prepare('SELECT COUNT(DISTINCT v.player_id) AS n FROM hackathon_votes v JOIN hackathons h ON h.slug = v.hackathon WHERE h.published = 1').first().then(r => r?.n || 0),
    feed(DB, hacks.map(h => h.slug))]);
  const H = Object.fromEntries(hacks.map(h => [h.slug, h]));
  const featured = [...live].sort((a, b) => (phase(a, n) === 'voting' ? a.vote_close || Infinity : 1e15 + (a.vote_open || 0)) - (phase(b, n) === 'voting' ? b.vote_close || Infinity : 1e15 + (b.vote_open || 0)))[0] || hacks.sort((a, b) => (b.vote_close || 0) - (a.vote_close || 0))[0];
  const open = ents.filter(e => phase(H[e.hackathon], n) === 'voting');
  const needy = [...(open.length ? open : ents)].sort((a, b) => a.votes - b.votes || b.added_at - a.added_at)[0];
  const mineReq = me ? (await DB.prepare('SELECT slug, title, review, review_note, published FROM hackathons WHERE submitted_by = ? ORDER BY created_at DESC LIMIT 5').bind(me.id).all()).results : [];
  const impact = me ? await Promise.all([
    DB.prepare("SELECT COUNT(DISTINCT p.game) AS n FROM plays p JOIN hackathon_entries e ON e.game = p.game AND e.status = 'approved' WHERE p.player_id = ?").bind(me.id).first(),
    DB.prepare('SELECT COUNT(*) AS n FROM hackathon_votes WHERE player_id = ?').bind(me.id).first()]) : null;
  const chCard = h => { const p = phase(h, n), [sl, sc] = STATE[p], L = length(h), first = ents.find(e => e.hackathon === h.slug);
    return `<article class="ch" data-votes="${h.votes}" data-new="${h.created_at}" data-close="${p === 'closed' ? 9e15 : h.vote_close || 8e15}"><a class="chart" href="/hackathon/${esc(h.slug)}" style="--c:${hex(first?.color)}">${first && coverSrc(first) ? `<img src="${esc(sizedSrc(coverSrc(first), 640))}" alt="" loading="lazy">` : `<span class="poster">${esc(h.title)}</span>`}</a>
<div class="chb"><h3>${esc(h.title)}</h3><p>${esc((h.blurb || '').split('\n')[0] || 'Make something weird.')}</p><div class="pills">${L ? `<span class="pill-g">${SVG.bolt}${esc(L.short)}</span>${L.vote ? `<span class="pill-g">${icon('star')}${esc(L.vote)}</span>` : ''}` : ''}<span class="pill-s ${sc}">${sl}</span>${h.prize ? `<span class="pill-p">${esc(h.prize)}</span>` : ''}</div>${p !== 'closed' && dateLine(h) ? `<p class="dates">${dateLine(h)}</p>` : ''}
<div class="chf"><span class="st">${icon('cube')}${plural(h.entries, 'entry', 'entries')}</span><a class="b lime sm" href="/hackathon/${esc(h.slug)}"><span>View hackathon</span>${icon('chev', 'sm')}</a></div></div></article>`; };
  const past = hacks.filter(h => phase(h, n) === 'closed').sort((a, b) => (b.vote_close || 0) - (a.vote_close || 0));
  const current = live.length ? live : [];
  const sorted = [...current].sort((a, b) => b.votes - a.votes || (b.last || 0) - (a.last || 0));
  const placed = past.length ? await entryStats(DB, past.map(h => h.slug), null) : [];
  const pastCard = h => { const mine = placed.filter(e => e.hackathon === h.slug && e.place).sort((a, b) => a.place - b.place), win = mine.find(e => e.place === 1), rest = mine.filter(e => e.place !== 1);
    return `<article class="past"><a class="pa" href="/hackathon/${esc(h.slug)}">${win ? art(win) : `<span class="cv" style="--c:#8f6bff"><span class="poster">${esc(h.title)}</span></span>`}${win ? '<span class="trophy">🏆 Winner</span>' : ''}</a>
<div><h3><a href="/hackathon/${esc(h.slug)}">${esc(h.title)}</a></h3>${win ? `<p class="pw"><b>${esc(win.title)}</b> by ${esc(win.developer)}</p>` : `<p class="mut">${plural(h.entries, 'entry', 'entries')} · results are in</p>`}
${rest.length ? `<p class="mut small">${rest.map(e => `${PLACE[e.place]}: ${esc(e.title)}`).join(' · ')}</p>` : ''}<a class="b out sm" href="/hackathon/${esc(h.slug)}"><span>See results</span>${icon('chev', 'sm')}</a></div></article>`; };
  const body = `<div class="hkgrid"><div class="hkmain">
<section class="hero2"><div class="ht"><h1>Build weird.<br><span class="ul">Play together.</span></h1><p>Jam a game. Let the community break it.<br>Play the entries, vote, and tell the devs what you found.</p>
<div class="cta2">${me ? `<button class="b lime big" type="button" data-open="hostDlg">${icon('plus')}<span>Host a hackathon</span></button>` : `<a class="b lime big" href="/signin?next=${encodeURIComponent('/hackathons#host')}">${icon('plus')}<span>Host a hackathon</span></a>`}<a class="b out big" href="#playtest">${icon('pad')}<span>Find a game to test</span></a></div></div>
${collage(ents.filter(e => coverSrc(e)).concat(ents.filter(e => !coverSrc(e))))}
<div class="stats"><span>${SVG.bolt}<b>${live.length}</b><small>active ${live.length === 1 ? 'hackathon' : 'hackathons'}</small></span><span>${icon('cube')}<b>${compact(ents.length)}</b><small>playable entries</small></span><span>${icon('users')}<b>${compact(testersN)}</b><small>community testers</small></span></div></section>
<section class="sec"><div class="sh2"><h2>Hackathons worth losing sleep over</h2>${sorted.length > 1 ? `<div class="tabs2" role="group" aria-label="Sort"><button type="button" class="on" data-sort="votes" aria-pressed="true">Trending</button><button type="button" data-sort="new" aria-pressed="false">New</button><button type="button" data-sort="close" aria-pressed="false">Closing soon</button></div>` : ''}</div>
${sorted.length ? `<div class="chs" id="chs">${sorted.map(chCard).join('')}</div>` : `<p class="empty2">${hacks.length ? 'No hackathon running right now. The next one is on its way.' : 'No hackathons yet. The first one is on its way.'}</p>`}</section>
${past.length ? `<section class="sec" id="past"><div class="sh2"><h2>Past hackathons</h2></div><div class="pasts">${past.map(pastCard).join('')}</div></section>` : ''}
<section class="sec" id="playtest"><div class="sh2"><h2>Playtest something new</h2></div>
${ents.length ? `<div class="pcs">${ents.slice(0, 12).map(e => playCard(e, H[e.hackathon], { me, showHack: hacks.length > 1 })).join('')}</div>` : '<p class="empty2">New entries show up here when the next hackathon starts. Past entries are with their hackathon below.</p>'}</section>
</div>
<aside class="hkside">${featured ? clock(featured, n) : ''}
${mineReq.length ? `<section class="side mine" id="mine"><h2>${icon('star')}Your hackathons</h2>${mineReq.map(r => { const [l, c] = REVIEW[r.review] || REVIEW.approved; return `<div class="mr"><a href="/hackathon/${esc(r.slug)}">${esc(r.title)}</a><span class="pills"><span class="pill-s ${c}">${l}</span></span>${r.review === 'rejected' && r.review_note ? `<p class="mut">${esc(r.review_note)}</p>` : ''}</div>`; }).join('')}</section>` : ''}
${impact ? `<section class="side imp"><h2>Your impact</h2><div><span>${icon('play')}<b>${impact[0]?.n || 0}</b> playtests</span><span>${icon('star')}<b>${impact[1]?.n || 0}</b> votes</span></div><p>You're helping games get better. Keep it up!</p></section>` : ''}
<section class="side feed"><h2>${SVG.dot}Happening now</h2>${fd.length ? `<ul>${fd.map(feedItem).join('')}</ul>` : '<p class="mut">Votes and comments show up here live.</p>'}</section>
${testers(needy, needy ? H[needy.hackathon] : null)}</aside></div>`;
  const sortJS = `<script>(()=>{const box=document.getElementById('chs');document.querySelectorAll('[data-sort]').forEach(b=>b.onclick=()=>{document.querySelectorAll('[data-sort]').forEach(x=>{x.classList.toggle('on',x===b);x.setAttribute('aria-pressed',x===b)});const k=b.dataset.sort,c=[...box.children];
c.sort((x,y)=>k==='votes'?y.dataset.votes-x.dataset.votes:k==='new'?y.dataset.new-x.dataset.new:x.dataset.close-y.dataset.close);c.forEach(e=>box.append(e))})})();</script>`;
  return html(shell({ me, title: 'Hackathons · RookieGamers', desc: 'RookieGamers hackathons: jam a game, play the entries, vote and leave feedback for the devs.', path: '/hackathons', body: body + (me ? HOST_FORM : ''), scripts: sortJS + FORMS_JS }));
}

// Share an entry: the phone's share sheet, or copy the link.
const SHARE_JS = `<script>document.querySelectorAll('[data-share]').forEach(b=>b.onclick=async()=>{const d=b.dataset,url=location.origin+'/hackathon/'+document.querySelector('.pc').dataset.hk+'/e/'+d.share;
 const v=+d.votes,text=d.mine?'I entered '+d.title+' in '+d.hkt+' and I need your vote! '+(v?v+(v===1?' vote':' votes')+' so far. ':'')+'Every vote counts: play it and rate it.':'Play '+d.title+' in '+d.hkt+' and vote for it on RookieGamers.';
 const lbl=b.querySelector('span'),was=lbl.textContent;
 try{if(navigator.share){await navigator.share({title:'Vote for '+d.title,text,url});return}await navigator.clipboard.writeText(text+' '+url);lbl.textContent='Link copied'}catch(e){if(e.name!=='AbortError'){prompt('Copy this link',text+' '+url)}}
 setTimeout(()=>lbl.textContent=was,2000)})</script>`;

export async function hackathonPage(DB, req, slug, isAdmin, entry = null) {
  const h = await getHackathon(DB, slug);
  const me = await viewer(DB, req);
  const mineH = !!me && h && h.submitted_by === me.id;
  if (!h || (!h.published && !(me && isAdmin(me.id)) && !mineH)) return null;
  const n = Date.now(), p = phase(h, n);
  // The signed-in developer's games: ones they can still enter, and ones waiting for approval.
  const myGames = me && h.published && submissionsOpen(h, n) ? (await DB.prepare('SELECT g.slug, g.title, e.status FROM games g LEFT JOIN hackathon_entries e ON e.game = g.slug AND e.hackathon = ? WHERE g.owner_id = ? ORDER BY g.title').bind(slug, me.id).all()).results : [];
  const canEnter = myGames.filter(g => !g.status), waitingMine = myGames.filter(g => g.status === 'pending');
  const [ents, jury, t, fd] = await Promise.all([entryStats(DB, [slug], me), judges(DB, slug), tally(DB, slug), feed(DB, [slug], 8)]);
  const amJudge = !!me && jury.some(j => j.id === me.id);
  const testersN = (await DB.prepare('SELECT COUNT(DISTINCT player_id) AS n FROM hackathon_votes WHERE hackathon = ?').bind(slug).first())?.n || 0;
  const votesN = ents.reduce((s, e) => s + e.votes, 0);
  const G = Object.fromEntries(ents.map(e => [e.slug, e]));
  const podium = (track, label) => `<div class="pod"><h3>${label}</h3>${t[track].length ? `<ol>${t[track].slice(0, 3).map((r, i) => { const e = G[r.game] || { slug: r.game, title: r.game };
    return `<li class="r${i + 1}"><a href="/play/${esc(e.slug)}">${art(e)}<span class="rk">${i + 1}</span></a><div><b>${esc(e.title)}</b><small>${r.avg.toFixed(2)}★ · ${plural(r.votes, 'vote')}</small></div></li>`; }).join('')}</ol>` : '<p class="mut">No votes.</p>'}</div>`;
  const needy = [...ents].sort((a, b) => a.votes - b.votes)[0];
  const body = `<div class="hkgrid"><div class="hkmain">
<p class="crumb"><a href="/hackathons">${icon('chev', 'sm back')}All hackathons</a></p>
<section class="hero2 one"><div class="ht">${h.published ? '' : h.review === 'pending' ? '<p class="note err">Waiting for review: only you and the RookieGamers team can see this page.</p>' : h.review === 'rejected' ? `<p class="note err">Not approved${h.review_note ? `: ${esc(h.review_note)}` : '.'}</p>` : '<p class="note err">Not published: only admins can see this page.</p>'}<h1>${esc(h.title)}</h1>
${h.blurb ? `<p class="about">${esc(h.blurb)}</p>` : ''}
<div class="pills">${length(h) ? `<span class="pill-g">${SVG.bolt}${esc(length(h).short)}</span>${length(h).vote ? `<span class="pill-g">${icon('star')}${esc(length(h).vote)}</span>` : ''}` : ''}<span class="pill-s ${STATE[p][1]}">${STATE[p][0]}</span>${p !== 'closed' ? `<span class="pill-s ${submissionsOpen(h, n) ? 'open' : 'closed'}">${submissionsOpen(h, n) ? 'Entries open' : 'Entries closed'}</span>` : ''}${h.prize ? `<span class="pill-p">Prize: ${esc(h.prize)}</span>` : ''}</div>
${dateLine(h) ? `<p class="dates">${dateLine(h)}</p>` : ''}
<div class="cta2"><a class="b lime big" href="#entries">${icon('pad')}<span>Play the entries</span></a>${!h.published || !submissionsOpen(h, n) ? '' : !me ? `<a class="b out big" href="/signin?next=${encodeURIComponent('/hackathon/' + slug)}">${icon('plus')}<span>Enter your game</span></a>` : canEnter.length ? `<button class="b out big" type="button" data-open="enterDlg">${icon('plus')}<span>Enter your game</span></button>` : `<a class="b out big" href="/dev">${icon('plus')}<span>${myGames.length ? 'Make another game' : 'Make a game to enter'}</span></a>`}</div>
${waitingMine.length ? `<p class="waitn">Waiting for approval: ${waitingMine.map(g => `<b>${esc(g.title)}</b>`).join(', ')}</p>` : ''}</div>
${collage(ents.filter(e => coverSrc(e)).concat(ents.filter(e => !coverSrc(e))))}
<div class="stats"><span>${icon('cube')}<b>${ents.length}</b><small>${ents.length === 1 ? 'entry' : 'entries'}</small></span><span>${icon('star')}<b>${compact(votesN)}</b><small>votes</small></span><span>${icon('users')}<b>${compact(testersN)}</b><small>testers</small></span></div></section>
${amJudge ? '<div class="judge">You\'re a judge. Your votes count on the judges\' board.</div>' : ''}
${p === 'closed' ? (results(ents, h) || `<section class="sec"><div class="sh2"><h2>Results</h2></div><div class="pods">${podium('judge', 'Judges\' pick')}${podium('audience', 'Audience pick')}</div></section>`) : ''}
${p === 'closed' && ents.length && ents.every(e => e.place) ? '' : `<section class="sec" id="entries"><div class="sh2"><h2>${p === 'closed' ? (ents.some(e => e.place) ? 'Other competitors' : 'The entries') : 'Play, then vote'}</h2><p class="mut">${p === 'closed' ? 'Judges and the audience voted on separate boards, 1 to 5 stars.' : `Play an entry, then give it 1 to 5 stars. You earn ${TEST_GEMS.vote} gems for each game you test and ${TEST_GEMS.note} more for a helpful comment (up to ${TEST_GEMS.day} a day). Results go up when voting closes.`}</p></div>
${(p === 'closed' ? ents.filter(e => !e.place) : ents).length ? `<div class="pcs">${(p === 'closed' ? ents.filter(e => !e.place) : ents).map(e => playCard(e, h, { vote: true, me })).join('')}</div>` : `<p class="empty2">${ents.length ? 'Every entry placed.' : 'No entries yet.'}</p>`}</section>`}
</div>
<aside class="hkside">${clock(h, n)}
<section class="side feed"><h2>${SVG.dot}Happening now</h2>${fd.length ? `<ul>${fd.map(feedItem).join('')}</ul>` : '<p class="mut">Votes and comments show up here live.</p>'}</section>
${p === 'voting' ? testers(needy, h) : ''}
${jury.length ? `<section class="side jury"><h2>${icon('shield')}Judges</h2><div>${jury.map(j => `<a href="/u/${esc(j.id)}"><span class="av"><img src="${esc(j.avatar)}" alt=""></span><span>${esc(j.name)}<small>Lv ${j.level}</small></span></a>`).join('')}</div></section>` : ''}
</aside></div>`;
  const voteJS = p === 'voting' && me ? VOTE_JS : '';
  const enterForm = canEnter.length ? `<dialog class="dlg hkdlg" id="enterDlg"><form id="enterForm" data-hk="${esc(slug)}"><h3>Enter your game</h3><p>Pick one of your games. It shows up here once the RookieGamers team approves it, and it can be played from the hackathon even before it's published.</p>
${field('Your game', `<select name="game" required>${canEnter.map(g => `<option value="${esc(g.slug)}">${esc(g.title)}</option>`).join('')}</select>`)}
<div class="row"><button class="b lime" type="submit">Send entry</button><button class="b out" type="button" data-close>Cancel</button></div><p class="fmsg" role="status"></p></form></dialog>` : '';
  // /hackathon/<slug>/e/<game>: a developer's "vote for my entry" link. Its preview shows the game's
  // art, the hackathon and the vote count; the page scrolls to that entry.
  const E = entry && G[entry];
  if (entry && !E) return null;
  const img = E && coverSrc(E) ? (/^https:\/\//.test(coverSrc(E)) ? coverSrc(E) : canonical(sizedSrc(coverSrc(E), 1280))) : undefined;
  const meta = E ? { title: `Vote for ${E.title} in ${h.title}`, desc: `${plural(E.votes, 'vote')} so far. I need your vote: every vote counts! Play ${E.title} on RookieGamers and rate it before voting closes.`, path: `/hackathon/${slug}/e/${E.slug}`, image: img }
    : { title: `${h.title} · RookieGamers hackathon`, desc: (h.blurb || '').slice(0, 160) || `Play the ${h.title} entries on RookieGamers and vote.`, path: '/hackathon/' + slug };
  const goTo = E ? `<script>addEventListener('load',()=>{const c=document.getElementById(${JSON.stringify('e-' + E.slug)});if(c){c.classList.add('hl');c.scrollIntoView({block:'center'})}})</script>` : '';
  return html(shell({ me, ...meta, body: body + enterForm, scripts: VOTE_CSS + voteJS + FORMS_JS + SHARE_JS + goTo, robots: h.published ? undefined : 'noindex' }));
}
