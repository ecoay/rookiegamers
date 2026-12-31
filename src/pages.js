import { getGame, playableGame, getPlayer, publicPlayer, avatarFor, gameView, monthKey, monthLabel, levelFor, safeJSON, coverSrc, sizedSrc } from './db.js';
import { sessionPlayer, sessionPlayerRow, providers, safeNext, setCookie } from './auth.js';
import { getShare, isBot, countShareClick, validVia, referralStats, gemHistory, GEMS, linkGems, VIA_COOKIE, SHARE_COOKIE, VIA_DAYS, REFERRAL_PLAY_MS } from './growth.js';
import { frontPage, engagement, topScores, fame, sealIfDue } from './play.js';
import { developerEmail, TAGS_MESSAGE } from './dev.js';
import { payoutStatus, myPasses, SPLIT, PAYOUT_MIN_CENTS } from './money.js';
import { isDeveloper, myGames, listKeys, siteURL, getStudio, studioView, listStudios, studioTeam, playerStudios, STUDIO_SLUG_RE, ownHosts, linkAllowed } from './dev.js';
import { mintFor } from './api.js';
import { devMoneySection } from './money-api.js';
import { devHomePage } from './dev-page.js';
import { openHackathons, playHackPanel } from './hackathons.js';
import SDK_DOCS from '../docs/SDK.md';
import { homePage } from './home.js';
import { ADMIN_CSS, helpersJS, STUDIO_JS, studiosSection } from './admin.js';
import { canonical, ldJSON, GA4_HEAD } from './seo/site.js';
import { SHOWN, EARN, iconURI, ownedIcons, claimEarned, canPick, PLAY_GEMS } from './icons.js';
import { FRAMES, FRAME_EARN, ownedFrames, claimFrames, progress, MILESTONES, hallTrophies } from './frames.js';
import { friendState, listFriends, incomingRequests, gameLevel } from './friends.js';
import { profileStats, mutualFriends, nowPlaying, suggestFriends, recentlyPlayedWith, sentRequests, friendsPresence, friendActivity, requestCount, scenespotOf } from './social.js';
import { FOOTER_LINKS, NEW_PAGES, DEV_JSONLD, DOCS_JSONLD, HALL_OF_FAME_JSONLD, PLAY_PAGES } from './seo/copy.js';
import { gameImage, playJSONLD, DEFAULT_OG_IMAGE } from './seo/dynamic.js';
import { getBotId, twitchProfiles } from './twitch-bot.js';
import { reviewSummary, listReviews, listComments, myReview, playedMs, inbox } from './community.js';
import { communityBlock, feedbackButton, feedbackDialog, findPlayersPanel, awardImg } from './community-pages.js';
import { isAdmin } from './admin.js';

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers } });
// Inline JSON safely inside <script>.
const data = v => JSON.stringify(v).replace(/</g, '\\u003c');

const GEM = '<svg class="gem" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1h8l4 5-8 9-8-9z" fill="currentColor"/><path d="M0 6h16M4 1l4 14M12 1 8 15" stroke="rgba(0,0,0,.25)" fill="none"/></svg>';
// A player's icon inside the frame they wear. Every avatar on the site goes through this.
const avatar = (pub, alt = '') => `<span class="av${pub.frame ? ` fr-${esc(pub.frame)}` : ''}"><img src="${esc(pub.avatar)}" alt="${esc(alt)}"></span>`;
const RANK = r => r === 1 ? '1st' : r === 2 ? '2nd' : r === 3 ? '3rd' : `${r}th`;
const MEDAL = r => r === 1 ? 'gold' : r === 2 ? 'silver' : r === 3 ? 'bronze' : 'plain';
const CUP = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M14 6h20v10a10 10 0 0 1-20 0z" fill="currentColor"/><path d="M14 9H7v4a7 7 0 0 0 7 7M34 9h7v4a7 7 0 0 1-7 7" fill="none" stroke="currentColor" stroke-width="3"/><path d="M21 26h6v8h-6z" fill="currentColor"/><path d="M14 36h20v6H14z" fill="currentColor"/><path d="M18 9v7" stroke="rgba(255,255,255,.45)" stroke-width="2.5" stroke-linecap="round"/></svg>';
const gemCount = n => `<span class="gems" title="Gems">${GEM}${Number(n || 0).toLocaleString('en-US')}</span>`;

export function layout({ title, titleFull, desc, me, active, body, url, scripts = '', og = {}, canonicalPath, jsonld, robots, analytics = true }) {
  const t = titleFull || (title ? `${title} · RookieGamers` : 'RookieGamers · free web games, one account');
  const ogTitle = og.title || t, ogDesc = og.desc || desc || 'Play free web games from indie developers, with one account, one level and one Hall of Fame across every game.';
  const nav = [['/', 'Games'], ['/studios', 'Studios'], ['/hall-of-fame', 'Hall of Fame'], ['/hackathons', 'Hackathons'], ['/shop', 'Diamond Shop'], ['/dev', 'Publish'], ['/docs', 'SDK']];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t)}</title><meta name="description" content="${esc(desc || 'Play free web games from indie developers, with one account, one level and one Hall of Fame across every game.')}"><meta name="google-adsense-account" content="ca-pub-8081136929405133"><meta name="google-site-verification" content="OSHWSdXxLLrQTk12-QAup0nc3IHfnccGLamcxk2hDng"><meta name="impact-site-verification" value="c1bf013b-98e9-4301-81d1-32679b2d3b60">${analytics === false ? '' : GA4_HEAD}
${robots ? `<meta name="robots" content="${esc(robots)}">` : ''}
<meta property="og:site_name" content="RookieGamers"><meta property="og:title" content="${esc(ogTitle)}"><meta property="og:description" content="${esc(ogDesc)}"><meta property="og:type" content="${esc(og.type || 'website')}"><meta property="og:locale" content="en_US">
${canonicalPath ? `<meta property="og:url" content="${esc(canonical(canonicalPath))}">` : url ? `<meta property="og:url" content="${esc(url)}">` : ''}${canonicalPath ? `<link rel="canonical" href="${esc(canonical(canonicalPath))}">` : ''}<meta property="og:image" content="${esc(og.image || DEFAULT_OG_IMAGE)}"><meta property="og:image:alt" content="${esc(og.alt || ogTitle)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${esc(og.image || DEFAULT_OG_IMAGE)}"><meta name="twitter:image:alt" content="${esc(og.alt || ogTitle)}"><meta name="theme-color" content="#0f0d16">
<meta name="twitter:title" content="${esc(ogTitle)}"><meta name="twitter:description" content="${esc(ogDesc)}">
<link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32"><link rel="icon" href="/favicon-16.png" type="image/png" sizes="16x16"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/site.webmanifest"><link rel="stylesheet" href="/site.css">${(jsonld || []).map(block => `<script type="application/ld+json">${ldJSON(block)}</script>`).join('')}</head><body>
<a class="skip" href="#main">Skip to content</a><header class="top"><div class="wrap"><a class="logo" href="/"><img src="/brand/rg-mark-64.png" width="30" height="30" alt="">RookieGamers</a>
<nav class="main">${nav.map(([h, l]) => `<a href="${h}"${active === h ? ' aria-current="page"' : ''}>${l}</a>`).join('')}${me ? `<a href="/friends"${active === '/friends' ? ' aria-current="page"' : ''}>Friends${me.requests ? ` <span class="badge" title="Friend requests">${me.requests}</span>` : ''}</a>` : ''}</nav>
${me ? `<a class="me" href="/u/${esc(me.id)}#inventory" title="Your profile and inventory">${avatar(me)}${esc(me.name)} <span class="muted">Lv ${me.level}</span>${gemCount(me.gems)}</a>` : `<a class="btn small" href="/signin?next=${encodeURIComponent(active || '/')}" id="signinLink">Sign in</a>`}
</div></header><main id="main"><div class="wrap">${body}</div></main>
<footer class="foot"><div class="wrap"><span>RookieGamers</span>${FOOTER_LINKS.map(([h, l]) => `<a href="${h}">${l}</a>`).join('')}<span>Accounts are for players 13 and up.</span></div></footer>
${scripts}</body></html>`;
}

export async function viewer(DB, req) {
  const p = await sessionPlayerRow(DB, req);
  if (!p) return null;
  // Browsing the site counts as online for friends (checked every minute at most).
  const t = Date.now();
  if (t - (p.seen_at || 0) > 60000) await DB.prepare('UPDATE players SET seen_at = ? WHERE id = ?').bind(t, p.id).run();
  return { ...publicPlayer(p), gems: p.gems, requests: await requestCount(DB, p.id) };
}

const initial = s => esc((s || '?').trim().charAt(0).toUpperCase());
function art(g) {
  const color = /^#[0-9a-f]{6}$/i.test(g.color || '') ? g.color : '#8f6bff';
  const cover = sizedSrc(coverSrc(g), 640);
  return `<div class="art" style="background:${cover ? `url('${esc(cover)}') center/cover,` : ''}linear-gradient(135deg,${color},#191626)">${cover ? '' : initial(g.title)}</div>`;
}
// A studio's logo, or its initial on a tile when it has no logo yet.
const studioLogo = (s, cls = 'slogo') => s.logo ? `<img class="${cls}" src="${esc(sizedSrc(s.logo, 320))}" alt="">` : `<span class="${cls} none">${initial(s.name)}</span>`;
function card(g) {
  const mins = Math.round((g.stats?.perPlayer || 0) / 60000);
  return `<a class="card" href="/play/${esc(g.slug)}">${g.isNew ? '<span class="pill">New</span>' : ''}${g.multiplayer ? '<span class="pill alt">Multiplayer</span>' : ''}
${art(g)}<div class="body"><h3>${esc(g.title)}</h3><p>${esc(g.blurb)}</p><div class="meta">by ${esc(g.developer)}${mins ? ` · ${mins} min per player` : ''}</div></div></a>`;
}

function boardList(rows, label) {
  if (!rows.length) return `<p class="muted">No ${esc(label.toLowerCase())} yet this month. Be the first.</p>`;
  return `<ol class="board">${rows.map(r => `<li class="top${r.rank}"><span class="n">${r.rank}</span><span class="who"><a href="/u/${esc(r.player.id)}">${esc(r.player.name)}</a>${r.player.title ? `<small>${esc(r.player.title)}</small>` : ''}</span><span class="s">${r.score.toLocaleString('en-US')}</span></li>`).join('')}</ol>`;
}

/* ---------- pages ---------- */

async function home(DB, req, env, ctx = null) {
  const [me, games, studios] = await Promise.all([viewer(DB, req), frontPage(DB, ctx), listStudios(DB, null, true)]);
  const byStudio = Object.fromEntries(studios.map(st => [st.slug, st]));
  for (const g of games) g.studioInfo = byStudio[g.studio] || null;
  // Jump back in: the player's most recently played live games, newest first, with their time played.
  let recent = [];
  if (me) {
    const rows = (await DB.prepare('SELECT game, SUM(ms) AS ms, MAX(last_at) AS last FROM plays WHERE player_id = ? GROUP BY game ORDER BY last DESC LIMIT 24').bind(me.id).all()).results;
    const bySlug = Object.fromEntries(games.map(g => [g.slug, g]));
    recent = rows.filter(r => bySlug[r.game]).slice(0, 12).map(r => ({ ...bySlug[r.game], myMs: r.ms }));
  }
  return html(homePage({ me, games, site: siteURL(env), recent }));
}

function frameFor(env, g, url) {
  if (g.kind === 'linked') return { src: g.url, origins: safeJSON(g.origins, []), sandbox: 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-pointer-lock allow-modals' };
  if (!g.version) return null;
  // Hosted builds come from a separate games host so they can't touch portal cookies or storage.
  if (env.GAMES_HOST) {
    const origin = `https://${env.GAMES_HOST}`;
    return { src: `${origin}/${g.slug}/`, origins: [origin], sandbox: 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-pointer-lock' };
  }
  // No games host yet (local or workers.dev): serve from here, sandboxed to an opaque origin.
  return { src: `${url.origin}/hosted/${g.slug}/`, origins: ['null'], sandbox: 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-pointer-lock' };
}


// The share sheet on /play pages. portal.js fills in the link and opens it, for the Share button
// and for rg.share() calls from the game.
function shareDialog(me) {
  return `<dialog class="signin share" id="shareDlg"><h3 style="margin-top:0">Share this game</h3><p class="muted" id="shareText"></p>
<div class="nets" id="shareNets"></div>
<div class="copy"><input id="shareUrl" readonly aria-label="Share link"><button class="btn small" id="shareCopy" type="button">Copy</button></div>
<p class="muted small">${me ? `Friends who sign up through your link and play for ${REFERRAL_PLAY_MS / 60000} minutes earn you ${GEMS.referrer} gems, and they get ${GEMS.friend}.` : 'Sign in first and your link earns you gems when friends join.'}</p>
<div style="display:flex;justify-content:flex-end"><button class="btn ghost small" id="shareClose" type="button">Done</button></div></dialog>`;
}

// The meta description for /play/<slug>: hand-written copy if there is some, otherwise the blurb,
// otherwise a plain sentence so the page never goes out without one.
function playDescription(g) {
  const seo = PLAY_PAGES[g.slug];
  if (seo && seo.description) return seo.description;
  const blurb = String(g.blurb || '').replace(/\s+/g, ' ').trim();
  const base = blurb || `${g.title} is a free web game by ${g.developer}.`;
  return /free/i.test(base) ? base : `${base} Play free in your browser on RookieGamers.`;
}

// The game frame for /play/<slug> and its pop-out: the source URL (with the referral and room
// passed on), the sandbox, and the origins the portal answers. Null when the game can't be framed yet.
function playFrame(env, g, url) {
  const frame = frameFor(env, g, url);
  if (!frame) return null;
  const ref = /^[a-z0-9-]{1,32}$/.test(url.searchParams.get('ref') || '') ? url.searchParams.get('ref') : null;
  const src = new URL(frame.src);
  // Staging only: Chrome's Local Network Access blocks a framed localhost game unless the frame
  // is allowed to reach the loopback network (names differ across Chrome versions).
  const loopback = env.STAGING === '1' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(src.hostname);
  const allow = 'autoplay; fullscreen; gamepad; clipboard-write; screen-wake-lock' + (loopback ? '; local-network-access; loopback-network; local-network' : '');
  if (ref) src.searchParams.set('rg_ref', ref);
  // A multiplayer invite: the game reads the room with rg.invite.room().
  const room = /^[A-Za-z0-9_-]{1,40}$/.test(url.searchParams.get('room') || '') ? url.searchParams.get('room') : null;
  if (room) src.searchParams.set('rg_room', room);
  return { frame, src, allow, ref };
}
const gameIframe = (g, f) => `<iframe id="game" onload="this.dataset.loaded=1" src="${esc(f.src.href)}" title="${esc(g.title)}" sandbox="${f.frame.sandbox}" allow="${f.allow}" allowfullscreen></iframe>`;
const gameLoading = (g, f) => `<div class="gload" id="gameLoading" style="--c:${esc(g.color || '#8f6bff')}">${coverSrc(g) ? `<img src="${esc(sizedSrc(coverSrc(g), 960))}" alt="" fetchpriority="high">` : ''}<div class="gl-in"><span class="spin" aria-hidden="true"></span><b>Loading ${esc(g.title)}...</b><span class="muted small gl-slow" hidden>Taking a while? <a href="${esc(f.src.href)}" target="_blank" rel="noopener">Open the game on its own</a></span></div></div>`;
const signinDialog = g => `<dialog class="signin" id="signinDlg"><h3 style="margin-top:0">Sign in to save your scores</h3><p class="muted">One RookieGamers account works in every game.</p>${g.social_accounts ? `<p class="muted small">${SOCIAL_NOTE}</p>` : ''}
<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="dlgGo" type="button">Sign in</button><button class="btn ghost" id="dlgNo" type="button">Keep playing as a guest</button></div></dialog>`;

async function play(DB, req, env, url, slug, ctx = null) {
  const [g, me] = await Promise.all([playableGame(DB, slug), viewer(DB, req)]);
  if (!g) return notFound(me, 'That game isn\'t here (yet).');
  const f = playFrame(env, g, url);
  if (!f) return notFound(me, 'This game is still being uploaded.');
  const { frame, ref } = f;
  const [monthly, alltime, hall, others, studioRow] = await Promise.all([topScores(DB, g, monthKey(), 10, null, ctx), topScores(DB, g, 'all', 10, null, ctx), fame(DB, { game: g.slug, limit: 9 }), frontPage(DB, ctx), g.studio ? getStudio(DB, g.studio) : null]);
  const studio = studioRow && !studioRow.hidden_at ? studioView(studioRow) : null;
  const more = others.filter(o => o.slug !== g.slug).slice(0, 4);
  const v = gameView(g);
  const hackPanel = await playHackPanel(DB, g, me);
  const [summary, reviews, comments, mine, played] = await Promise.all([reviewSummary(DB, g.slug), listReviews(DB, g.slug), listComments(DB, g.slug),
    me ? myReview(DB, g.slug, me.id) : null, me ? playedMs(DB, g.slug, me.id) : 0]);
  const mod = !!me && (g.owner_id === me.id || isAdmin(env, me.id));
  const cmty = communityBlock({ g, summary, reviews, comments, me, mine, playedMs: played, mod });
  const body = `<div class="play"><div><div class="stage">${gameLoading(g, f)}${gameIframe(g, f)}</div>
<div class="stagebar"><div><h1>${esc(g.title)}</h1><span class="muted">by ${esc(g.developer)}</span>${studio ? ` <a class="studio-by" href="/studio/${esc(studio.slug)}">${studioLogo(studio)}<span>${esc(studio.name)}</span></a>` : ''}</div><div class="acts"><button class="btn ghost small" id="soundBtn" type="button" aria-pressed="false" title="Mute or unmute the game">Sound on</button><button class="btn small" id="shareBtn" type="button">Share</button><button class="btn ghost small" id="fs" type="button">Full screen</button><a class="btn ghost small" id="popBtn" href="/play/${esc(g.slug)}/popout" target="_blank" rel="noopener" title="Play in its own tab, filling the window">Pop out</a>${feedbackButton}</div></div>
${hackPanel}<p class="muted">${esc(g.blurb)}</p>${g.social_accounts ? `<p class="muted small">${SOCIAL_NOTE}</p>` : ''}${cmty}</div>
<aside class="side">${findPlayersPanel(g)}<div class="panel"><h3><span>${esc(g.score_label)}</span><span class="tabs"><button type="button" data-b="m" aria-pressed="true">${esc(monthLabel(monthKey()))}</button><button type="button" data-b="a" aria-pressed="false">All time</button></span></h3>
<div id="bm">${boardList(monthly, g.score_label)}</div><div id="ba" hidden>${boardList(alltime, g.score_label)}</div></div>
<div class="panel"><h3>Hall of Fame</h3>${hall.length ? `<ol class="board">${hall.map(h => `<li class="top${h.rank}"><span class="n">${h.rank}</span><span class="who"><a href="/u/${esc(h.player.id)}">${esc(h.player.name)}</a><small>${esc(h.monthLabel)}</small></span><span class="s">${h.score.toLocaleString('en-US')}</span></li>`).join('')}</ol>` : '<p class="muted">At the end of each month the top 3 are kept here forever and earn a title shown across RookieGamers.</p>'}</div>
<div class="panel banner" id="rgBanner" hidden></div>
${more.length ? `<div class="panel"><h3>Play next</h3><div class="shelf" style="grid-template-columns:repeat(2,minmax(0,1fr))">${more.map(card).join('')}</div></div>` : ''}</aside></div>
${signinDialog(g)}
${shareDialog(me)}
${feedbackDialog(g, me)}`;
  const boot = { game: v.slug, title: v.title, origins: frame.origins, ref, signedIn: !!me, me: me ? me.id : null, multiplayer: !!g.multiplayer, mod };
  const desc = playDescription(g);
  return html(layout({ title: `Play ${g.title} free online`, desc, me, active: '/play/' + g.slug, body, url: siteURL(env) + '/play/' + g.slug,
    canonicalPath: '/play/' + g.slug, jsonld: g.hackathonOnly ? [] : playJSONLD(env, g, desc, studio, summary), robots: g.hackathonOnly ? 'noindex' : undefined,
    og: { title: `Play ${g.title} free on RookieGamers`, image: gameImage(env, g), alt: `${g.title} on RookieGamers` },
    scripts: `<script>window.RG_PLAY=${data(boot)}</script><script src="/portal.js"></script><script src="/community.js" defer></script>` }));
}

// /play/<slug>/popout: the game alone in its own tab, filling the window under a slim bar with the
// RG logo (back to the game page), the sound toggle, share, full screen, sign-in and the ad slot.
// The same portal.js runs here, so sign-in, saves, scores and ads work as on the game page.
async function popout(DB, req, env, url, slug) {
  const [g, me] = await Promise.all([playableGame(DB, slug), viewer(DB, req)]);
  if (!g) return notFound(me, 'That game isn\'t here (yet).');
  const f = playFrame(env, g, url);
  if (!f) return notFound(me, 'This game is still being uploaded.');
  const v = gameView(g);
  const back = '/play/' + g.slug;
  const boot = { game: v.slug, title: v.title, origins: f.frame.origins, ref: f.ref, signedIn: !!me, popout: true };
  const t = `${g.title} · RookieGamers`;
  return html(`<!doctype html><html lang="en" class="pop"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(t)}</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${esc(canonical(back))}">${GA4_HEAD}
<link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#0f0d16"><link rel="stylesheet" href="/site.css"></head><body class="pop">
<header class="popbar"><a class="poplogo" href="${esc(back)}" title="Back to the ${esc(g.title)} page"><img src="/brand/rg-mark-64.png" width="24" height="24" alt="RookieGamers"></a><b class="poptitle">${esc(g.title)}</b>
<div class="popad" id="rgBanner" data-slim hidden></div>
<div class="acts"><button class="btn ghost small" id="soundBtn" type="button" aria-pressed="false" title="Mute or unmute the game">Sound on</button><button class="btn ghost small" id="shareBtn" type="button">Share</button><button class="btn ghost small" id="fs" type="button">Full screen</button>${me ? `<a class="me" href="/u/${esc(me.id)}#inventory" target="_blank" rel="noopener" title="Your profile">${avatar(me)}<span class="muted">Lv ${me.level}</span></a>` : `<a class="btn small" href="/signin?next=${encodeURIComponent(back + '/popout')}" id="signinLink">Sign in</a>`}</div></header>
<div class="stage popstage">${gameLoading(g, f)}${gameIframe(g, f)}</div>
${signinDialog(g)}
${shareDialog(me)}
<script>window.RG_PLAY=${data(boot)}</script><script src="/portal.js"></script></body></html>`);
}

// /s/<id>: a shared link. Link previews read the tags; people are sent on to the game, and
// remembered as the sharer's referral for 30 days.
async function sharePage(DB, req, env, id) {
  const sh = await getShare(DB, id);
  const g = sh && await getGame(DB, sh.game);
  const me = await viewer(DB, req);
  if (!sh || !g || !g.live) return notFound(me, 'That link has expired.');
  const who = await getPlayer(DB, sh.player_id);
  const name = who ? who.name : 'A friend';
  const title = sh.score ? `${name} got ${sh.score.toLocaleString('en-US')} in ${g.title}. Can you beat it?` : `${name} invited you to play ${g.title}`;
  const to = `/play/${g.slug}${sh.room ? '?room=' + encodeURIComponent(sh.room) : ''}`;
  const ua = req.headers.get('user-agent') || '';
  const cookies = [];
  if (!isBot(ua) && (!me || me.id !== sh.player_id)) {
    await countShareClick(DB, sh);
    if (!me) cookies.push(setCookie(req, VIA_COOKIE, sh.player_id, VIA_DAYS * 86400), setCookie(req, SHARE_COOKIE, sh.id, VIA_DAYS * 86400));
  }
  const body = `<section class="hero"><h1>${esc(title)}</h1><p class="lede">${esc(sh.text || g.blurb)}</p><a class="btn" href="${esc(to)}">Play ${esc(g.title)}</a></section>`;
  const res = html(layout({ title, desc: g.blurb, me, body, url: siteURL(env) + '/s/' + sh.id, og: { title, desc: sh.text || g.blurb, image: gameImage(env, g) }, robots: 'noindex,follow',
    scripts: `<script>location.replace(${data(to)})</script>` }));
  for (const c of cookies) res.headers.append('set-cookie', c);
  return res;
}

// /studio/<slug>: a game studio's page, with its icon, bio, website, live games, games on other
// sites and its team. onDomain: served on the studio's own domain (like fishtart.com), where every
// link points back at RookieGamers.
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
export async function studioPage(DB, req, env, slug, { onDomain = false, ctx = null } = {}) {
  const [row, me] = await Promise.all([getStudio(DB, slug), onDomain ? null : viewer(DB, req)]);
  if (!row || row.hidden_at) return notFound(me, 'No studio here.');
  const s = studioView(row);
  const [all, team] = await Promise.all([frontPage(DB, ctx), studioTeam(DB, s.slug)]);
  const games = all.filter(g => g.studio === s.slug);
  // Outside links and the website show only once the studio has a live game here, and only to
  // stores or its own approved site (src/dev.js linkAllowed).
  const own = ownHosts(s);
  s.links = games.length ? s.links.filter(l => linkAllowed(l.url, own)) : [];
  if (!games.length || !s.siteOk) s.url = null;
  const page = siteURL(env) + '/studio/' + s.slug;
  const firstLine = (s.bio || '').split('\n')[0];
  const desc = firstLine || `Free web games by ${s.name}, playable in your browser on RookieGamers.`;
  const body = `<div class="studio-head">${studioLogo(s, 'slogo big')}<div><h1>${esc(s.name)}</h1>${s.bio ? `<p class="lede studio-bio">${esc(s.bio)}</p>` : ''}${s.url ? `<p><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url.replace(/^https:\/\//, '').replace(/\/$/, ''))}</a></p>` : ''}</div></div>
<h2>Games on RookieGamers</h2>${games.length ? `<div class="shelf">${games.map(card).join('')}</div>` : '<p class="muted">No live games yet.</p>'}
${s.links.length ? `<h2>More games by ${esc(s.name)}</h2><div class="xgames">${s.links.map(l => `<a class="xgame" href="${esc(l.url)}" target="_blank" rel="noopener"><b>${esc(l.title)}</b>${l.blurb ? `<span>${esc(l.blurb)}</span>` : ''}<small>Plays on ${esc(hostOf(l.url))} ↗</small></a>`).join('')}</div>` : ''}
${team.length ? `<h2>Team</h2><div class="steam">${team.map(t => `<a class="smem" href="/u/${esc(t.player.id)}">${avatar(t.player)}<b>${esc(t.player.name)}</b>${t.role ? `<span>${esc(t.role)}</span>` : ''}<small>Level ${t.player.level}</small></a>`).join('')}</div>` : ''}`;
  const jsonld = [{ '@context': 'https://schema.org', '@type': 'Organization', name: s.name, url: page, ...(s.logo ? { logo: s.logo } : {}), ...(s.url || s.domain ? { sameAs: [s.url, s.domain && 'https://' + s.domain].filter(Boolean) } : {}), ...(s.bio ? { description: s.bio } : {}),
    ...(team.length ? { member: team.map(t => ({ '@type': 'Person', name: t.player.name, url: siteURL(env) + '/u/' + t.player.id, ...(t.role ? { jobTitle: t.role } : {}) })) } : {}) }];
  let out = layout({ title: `${s.name} games`, desc, me, body, url: page, canonicalPath: '/studio/' + s.slug, jsonld, og: { title: `${s.name} on RookieGamers`, ...(s.logo ? { image: s.logo, alt: s.name } : {}) } });
  // On the studio's own domain, relative links and files (site.css, /play/...) load from RookieGamers.
  if (onDomain) out = out.replace('<head>', `<head><base href="${esc(siteURL(env))}/">`);
  return html(out);
}

// /studios: every studio, with its icon, bio, game count and covers. Sorted by plays in the last 30
// days; Newest and A to Z sort in the browser. Studios with no live game yet are listed last.
async function studiosPage(DB, req, env, ctx = null) {
  const [me, games, rows] = await Promise.all([viewer(DB, req), frontPage(DB, ctx), DB.prepare('SELECT * FROM studios').all()]);
  const list = rows.results.filter(r => !r.hidden_at).map(r => {
    const st = studioView(r), mine = games.filter(g => g.studio === st.slug);
    return { ...st, created: r.created_at || 0, games: mine, plays: mine.reduce((n, g) => n + (g.stats?.plays || 0), 0) };
  }).sort((a, b) => (b.games.length > 0) - (a.games.length > 0) || b.plays - a.plays || a.name.localeCompare(b.name));
  const cardHTML = st => `<a class="scard" href="/studio/${esc(st.slug)}" data-plays="${st.plays}" data-new="${st.created}" data-name="${esc(st.name.toLowerCase())}">
<span class="scard-h">${studioLogo(st)}<span><b>${esc(st.name)}</b><small class="muted">${st.games.length === 1 ? '1 game' : `${st.games.length} games`}${st.plays ? ` · ${st.plays.toLocaleString('en-US')} plays this month` : ''}</small></span></span>
<span class="scard-bio${st.bio ? '' : ' muted'}">${esc((st.bio || '').split('\n')[0] || `${st.name} hasn't written a bio yet. Their games do the talking.`)}</span>
${st.games.length ? `<span class="scard-covers">${st.games.slice(0, 3).map(g => { const c = coverSrc(g); return `<span style="--c:${esc(/^#[0-9a-f]{6}$/i.test(g.color || '') ? g.color : '#8f6bff')}">${c ? `<img src="${esc(sizedSrc(c, 320))}" alt="" loading="lazy">` : esc(g.title)}</span>`; }).join('')}</span>` : ''}</a>`;
  const body = `<h1>Studios</h1><p class="lede">The people behind the games. Find a studio, see everything they've made, and meet the team.</p>
<div class="ssort" role="group" aria-label="Sort studios"><button class="btn ghost small" type="button" data-sort="plays" aria-pressed="true">Most played</button><button class="btn ghost small" type="button" data-sort="new" aria-pressed="false">Newest</button><button class="btn ghost small" type="button" data-sort="name" aria-pressed="false">A to Z</button></div>
<div class="sdir" id="sdir">${list.map(cardHTML).join('')}</div>
<div class="panel sinvite"><h2>Make a game? Give your studio a page.</h2><p class="muted">Add a name, icon, bio and team on the Publish page, then pick the studio on each game. It shows up here and on every game page.</p><a class="btn" href="/dev">Set up your studio</a></div>`;
  const script = `<script>(()=>{const box=document.getElementById('sdir'),bs=[...document.querySelectorAll('[data-sort]')];bs.forEach(b=>b.onclick=()=>{const k=b.dataset.sort;bs.forEach(x=>x.setAttribute('aria-pressed',x===b));[...box.children].sort((x,y)=>k==='name'?x.dataset.name.localeCompare(y.dataset.name):(+y.dataset[k==='new'?'new':'plays'])-(+x.dataset[k==='new'?'new':'plays'])).forEach(c=>box.append(c))})})();</script>`;
  return html(layout({ title: 'Game studios', desc: 'Indie game studios on RookieGamers: browse by studio, see every game they made, and play free in your browser.', me, active: '/studios', body, url: siteURL(env) + '/studios', canonicalPath: '/studios', scripts: script }));
}

async function hallOfFame(DB, req, env) {
  await sealIfDue(DB);
  const [me, rows] = await Promise.all([viewer(DB, req), fame(DB, { limit: 600 })]);
  const months = {};
  for (const r of rows) ((months[r.month] ||= {})[r.game] ||= { title: r.gameTitle, rows: [] }).rows.push(r);
  const body = `<h1>Hall of Fame</h1><p class="lede">Every month, the top 3 players in every game are kept here forever. Champions wear their title in every game on RookieGamers.</p>
${Object.keys(months).length ? Object.entries(months).map(([m, games]) => `<section class="fame-month"><h2>${esc(monthLabel(m))}</h2><div class="fame-grid">${Object.entries(games).map(([slug, g]) => `<div class="panel"><h3><a href="/play/${esc(slug)}">${esc(g.title)}</a></h3>${boardList(g.rows, 'champions')}</div>`).join('')}</div></section>`).join('')
    : `<div class="empty">The first champions are crowned on ${esc(monthLabel(monthKey()))}'s last day. Go set a score.</div>`}`;
  return html(layout({ title: 'Hall of Fame', desc: 'Every month the top 3 players in every RookieGamers game are kept in the Hall of Fame forever, and wear a champion title across the portal.', me, active: '/hall-of-fame', body, url: siteURL(env) + '/hall-of-fame', canonicalPath: '/hall-of-fame', jsonld: HALL_OF_FAME_JSONLD }));
}

const NET_NAMES = { scenespot: 'SceneSpot', google: 'Google', discord: 'Discord', x: 'X', twitch: 'Twitch', github: 'GitHub' };
const REASONS = { link: r => `Linked ${NET_NAMES[r.ref] || r.ref}`, referral: () => 'A friend you invited played', welcome: () => 'Joined through a friend', hack_vote: r => `Playtested ${r.ref.split('/')[1] || 'a hackathon game'}`, hack_note: r => `Feedback on ${r.ref.split('/')[1] || 'a hackathon game'}` };

// Streamers: add the Rookie Gamers Bot to their Twitch channel. Linking Twitch comes first
// (the bot checks the channel is yours), so that link chains straight into the bot authorization.
const BOT_START = '/api/twitch-bot/authorize?role=channel';
async function twitchBotPanel(DB, env, p, have) {
  if (!env.TWITCH_BOT_CLIENT_ID || !env.TWITCH_BOT_CLIENT_SECRET) return '';
  const tw = have.has('twitch') ? await DB.prepare("SELECT subject FROM identities WHERE player_id = ? AND provider = 'twitch'").bind(p.id).first() : null;
  const on = tw ? await DB.prepare('SELECT 1 AS x FROM twitch_bot_channels WHERE id = ?').bind(tw.subject).first() : null;
  const canLink = providers(env).social.some(x => x.id === 'twitch');
  // With the bot a moderator in the channel, adding it skips Twitch's approval page entirely.
  let modTip = '';
  if (tw) {
    const botId = await getBotId(env, DB).catch(() => null);
    const bot = botId ? (await twitchProfiles(env, [botId]).catch(() => []))[0] : null;
    if (bot?.login) modTip = `<p class="muted small">Fastest way: type <b>/mod ${esc(bot.login)}</b> in your Twitch chat, then press the button. If Twitch's approval page shows an error, do this first.</p>`;
  }
  const action = on ? '<p class="ok">Rookie Gamers Bot is in your channel.</p><a class="btn ghost small" href="' + BOT_START + '">Reconnect</a>' + modTip
    : tw ? '<a class="btn small" href="' + BOT_START + '">Add the bot to my channel</a>' + modTip
    : canLink ? `<a class="btn small" href="/auth/twitch?next=${encodeURIComponent(BOT_START)}">Link Twitch and add the bot</a>`
    : '<p class="muted">Twitch linking opens soon.</p>';
  return `<div class="panel" id="twitch-bot"><h3>Streaming on Twitch?</h3><p class="muted">Add Rookie Gamers Bot to your channel. When you stream a RookieGamers game, you show up live on RookieGamers and the bot posts game moments in your chat.</p>${action}</div>`;
}

// Streamers on Kick and TikTok: connect the channel to Rookie Gamers Bot (stream-bots.js). Like
// Twitch, the channel must be the account linked here; linking chains straight into connecting.
const STREAM_BOTS = {
  kick: { name: 'Kick', on: env => env.KICK_CLIENT_ID && env.KICK_CLIENT_SECRET && env.STREAM_TOKEN_KEY,
    blurb: 'Add Rookie Gamers Bot to your Kick channel. Viewers join Buy Your Friends with !addme, your gifts and commands can snipe or pump them, and the bot posts game moments in your chat.' },
  tiktok: { name: 'TikTok', on: env => env.TIKTOK_CLIENT_ID && env.TIKTOK_CLIENT_SECRET && env.STREAM_TOKEN_KEY,
    blurb: 'Connect your TikTok account for TikTok LIVE. Viewers join Buy Your Friends with !addme in your LIVE chat, and your gifts and commands can snipe or pump them.' },
};
async function streamBotPanels(DB, env, p, have) {
  const out = [];
  for (const [id, bot] of Object.entries(STREAM_BOTS)) {
    if (!bot.on(env)) continue;
    const start = `/api/${id}-bot/authorize?role=channel`;
    const linked = have.has(id) ? await DB.prepare('SELECT subject FROM identities WHERE player_id = ? AND provider = ?').bind(p.id, id).first() : null;
    const on = linked ? await DB.prepare('SELECT 1 AS x FROM stream_bot_channels WHERE platform = ? AND id = ?').bind(id, linked.subject).first() : null;
    const canLink = providers(env).social.some(x => x.id === id);
    const action = on ? `<p class="ok">Your ${bot.name} channel is connected.</p><a class="btn ghost small" href="${start}">Reconnect</a>`
      : linked ? `<a class="btn small" href="${start}">Connect my ${bot.name} channel</a>`
      : canLink ? `<a class="btn small" href="/auth/${id}?next=${encodeURIComponent(start)}">Link ${bot.name} and connect</a>`
      : `<p class="muted">${bot.name} linking opens soon.</p>`;
    // TikTok LIVE chat names people by handle: typing the code from this button in LIVE chat links the handle to this profile.
    const link = id === 'tiktok' && linked ? `<p class="muted">Playing from a TikTok LIVE chat? Get a code, then type <b>!link</b> and the code in that chat so your handle is you.</p><button class="btn ghost small" type="button" onclick="fetch('/api/tiktok-bot/link-code',{method:'POST'}).then(r=>r.json()).then(d=>{this.nextElementSibling.textContent=d.code?(d.linked?'Linked as @'+d.linked+'. ':'')+'Type in the LIVE chat: '+d.command+' (15 minutes)':(d.error||'Try again.')})">Get my link code</button><p class="muted"></p>` : '';
    out.push(`<div class="panel" id="${id}-bot"><h3>Streaming on ${bot.name}?</h3><p class="muted">${bot.blurb}</p>${action}${link}</div>`);
  }
  return out.join('');
}

// Monthly passes the player pays for, each with a button to cancel (or keep it after cancelling).
function passesHTML(list) {
  if (!list.length) return '';
  const day = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return `<h2 id="passes">Your passes</h2><div class="panel"><ul class="links">${list.map(x => `<li><span><b>${esc(x.title)}</b> · <a href="/play/${esc(x.game)}">${esc(x.gameTitle)}</a><br><span class="muted small">${'$' + (x.priceCents / 100).toFixed(2)}/month · ${x.renews ? `renews ${day(x.endsAt)}` : `cancelled, ends ${day(x.endsAt)}`}</span></span>
<span>${x.renews ? `<button class="btn ghost small" type="button" data-pass="${esc(x.order)}" data-act="cancel">Cancel my pass</button>` : `<button class="btn small" type="button" data-pass="${esc(x.order)}" data-act="resume">Keep my pass</button>`}<span class="muted small"></span></span></li>`).join('')}</ul></div>`;
}

// Gems, the invite link, referrals and linked networks, on your own profile.
async function myGrowth(DB, env, p) {
  const prov = providers(env).social;
  const [refs, history, linked] = await Promise.all([referralStats(DB, p.id), gemHistory(DB, p.id, 10),
    DB.prepare('SELECT provider FROM identities WHERE player_id = ?').bind(p.id).all()]);
  const have = new Set(linked.results.map(r => r.provider));
  const invite = `${siteURL(env)}/?via=${p.id}`;
  return `<h2 id="gems">Gems ${gemCount(p.gems)}</h2>
<p class="lede">Earn gems by bringing friends and linking your accounts. Gems unlock rewards across RookieGamers.</p>
<div class="fame-grid"><div class="panel"><h3>Invite friends</h3><p class="muted">When a friend signs up through your link and plays for ${REFERRAL_PLAY_MS / 60000} minutes, you get ${GEMS.referrer} gems and they get ${GEMS.friend}.</p>
<div class="copy"><input id="inviteUrl" readonly value="${esc(invite)}" aria-label="Your invite link"><button class="btn small" id="inviteCopy" type="button">Copy</button><button class="btn ghost small" id="inviteShare" type="button" hidden>Share</button></div>
<p class="muted small">${refs.joined} joined · ${refs.played} played and paid out</p></div>
<div class="panel"><h3>Linked accounts</h3>${prov.length ? `<ul class="links">${prov.map(x => `<li${x.id === 'scenespot' ? ' class="featured"' : ''}><span>${esc(x.name)}${x.id === 'scenespot' ? ' <span class="x2">2× gems</span>' : ''}</span>${have.has(x.id) ? '<span class="ok">Linked</span>' : `<a class="btn small${x.id === 'scenespot' ? ' gold' : ''}" href="/auth/${esc(x.route)}?next=/u/${esc(p.id)}">Link, +${linkGems(x.id)} ${GEM}</a>`}</li>`).join('')}</ul>` : '<p class="muted">Linking social accounts opens soon.</p>'}</div>
${await twitchBotPanel(DB, env, p, have)}
${await streamBotPanels(DB, env, p, have)}
${history.length ? `<div class="panel"><h3>Recent gems</h3><ul class="links">${history.map(h => `<li><span>${esc((REASONS[h.reason] || (() => h.reason))(h))}<br><span class="muted small">${new Date(h.at).toISOString().slice(0, 10)}</span></span><span class="gems">+${h.amount}</span></li>`).join('')}</ul></div>` : ''}</div>`;
}

// The trophy case: Hall of Fame finishes, then milestones. Your own profile also shows the locked ones.
function trophyCase(hall, g, mine) {
  const got = MILESTONES.filter(m => m.got(g)), locked = mine ? MILESTONES.filter(m => !m.got(g)) : [];
  if (!hall.length && !got.length && !locked.length) return '<p class="muted">No trophies yet.</p>';
  return `<div class="trophies">${hall.map(h => `<div class="trophy ${MEDAL(h.rank)}">${CUP}<b>${RANK(h.rank)} · ${esc(h.title)}</b><span class="muted small">Hall of Fame, ${esc(monthLabel(h.month))}</span></div>`).join('')}
${got.map(m => `<div class="trophy earned">${CUP}<b>${esc(m.name)}</b><span class="muted small">${esc(m.how)}</span></div>`).join('')}
${locked.map(m => `<div class="trophy locked">${CUP}<b>${esc(m.name)}</b><span class="muted small">${esc(m.how)}</span></div>`).join('')}</div>`;
}

// Your inventory on your own profile: the icons and frames you own (wear one with a tap) and your trophies.
async function inventoryHTML(DB, p, pub, trophies) {
  const [icons, frames] = await Promise.all([ownedIcons(DB, p.id), ownedFrames(DB, p.id)]);
  const pickable = canPick(p, icons);
  const letter = avatarFor({ ...p, icon: null });
  const iconCards = [
    `<div class="icon-card${!p.icon ? ' owned' : ''}"><img src="${esc(letter)}" alt="" width="96" height="96"><b>Your letter</b>${!p.icon ? '<span class="tag">Wearing</span>' : '<button class="btn small" data-equip="">Wear</button>'}</div>`,
    ...SHOWN.filter(i => icons[i.id] || (i.pick && pickable[i.pick])).map(i => `<div class="icon-card${icons[i.id] ? ' owned' : ''}"><img src="${esc(iconURI(i))}" alt="" width="96" height="96" loading="lazy"><b>${esc(i.name)}</b>${
      !icons[i.id] ? `<button class="btn small" data-pick="${esc(i.id)}">Pick this one</button>` : p.icon === i.id ? '<span class="tag">Wearing</span>' : `<button class="btn small" data-equip="${esc(i.id)}">Wear</button>`}</div>`),
  ];
  const sample = f => `<span class="av big fr-${esc(f)}"><img src="${esc(pub.avatar)}" alt=""></span>`;
  const frameCards = [
    `<div class="icon-card${!p.frame ? ' owned' : ''}"><span class="av big"><img src="${esc(pub.avatar)}" alt=""></span><b>No frame</b>${!p.frame ? '<span class="tag">Wearing</span>' : '<button class="btn small" data-frame="">Wear</button>'}</div>`,
    ...FRAMES.map(f => `<div class="icon-card${frames[f.id] ? ' owned' : ' locked'}">${sample(f.id)}<b>${esc(f.name)}</b>${
      frames[f.id] ? (p.frame === f.id ? '<span class="tag">Wearing</span>' : `<button class="btn small" data-frame="${esc(f.id)}">Wear</button>`)
      : f.price ? `<a class="btn ghost small" href="/shop#frames">${GEM}${f.price.toLocaleString('en-US')}</a>` : `<span class="muted small">${esc(FRAME_EARN[f.earn])}</span>`}</div>`),
  ];
  const nIcons = Object.keys(icons).length, nFrames = Object.keys(frames).length;
  return `<section id="inventory" class="inv"><h2>Inventory</h2>
<div class="tabs" role="tablist"><button type="button" role="tab" data-tab="icons" aria-selected="true">Icons <span>${nIcons + 1}</span></button><button type="button" role="tab" data-tab="frames" aria-selected="false">Frames <span>${nFrames}</span></button><button type="button" role="tab" data-tab="trophies" aria-selected="false">Trophies</button></div>
<div class="pane" data-pane="icons"><div class="icon-grid">${iconCards.join('')}</div><p class="muted">Earn more icons by playing, or spend gems in the <a href="/shop">Diamond Shop</a>.</p></div>
<div class="pane" data-pane="frames" hidden><div class="icon-grid">${frameCards.join('')}</div><p class="muted">A frame goes around your icon everywhere it shows.</p></div>
<div class="pane" data-pane="trophies" hidden>${trophies}</div>
<div id="invMsg"></div></section>`;
}

const INVENTORY_JS = `
const tabs=document.querySelectorAll('.inv [data-tab]');tabs.forEach(t=>t.onclick=()=>{tabs.forEach(x=>x.setAttribute('aria-selected',x===t));document.querySelectorAll('.inv [data-pane]').forEach(p=>p.hidden=p.dataset.pane!==t.dataset.tab);try{localStorage.setItem('rg_inv',t.dataset.tab)}catch(e){}});
try{const s=localStorage.getItem('rg_inv');const t=s&&document.querySelector('.inv [data-tab="'+s+'"]');if(t)t.click()}catch(e){}
document.addEventListener('click',async e=>{const b=e.target.closest('.inv [data-equip],.inv [data-frame],.inv [data-pick]');if(!b)return;
if(b.dataset.pick!==undefined&&!confirm('Pick this Rookie Gamer? You only get to pick one.'))return;b.disabled=true;
const body=b.dataset.frame!==undefined?{frame:b.dataset.frame}:{icon:b.dataset.equip!==undefined?b.dataset.equip:b.dataset.pick};
const r=await fetch(b.dataset.pick!==undefined?'/api/shop/pick':'/api/shop/equip',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
if(r.ok){location.reload();return}b.disabled=false;const j=await r.json().catch(()=>({}));const m=document.getElementById('invMsg');m.innerHTML='<div class="note err"></div>';m.firstChild.textContent=j.error||'That didn\\'t work.'});`;

// Friends on your own profile: requests waiting on you, then your friends list.
function friendsHTML(friends, requests, live = {}) {
  const who = f => `<a class="who" href="/u/${esc(f.id)}">${avatar(f)}<span>${esc(f.name)}<small class="muted">${live[f.id] ? `<span class="pstatus on">Playing ${esc(live[f.id].title)}</span>` : `Lv ${f.level}`}</small></span></a>`;
  friends = [...friends.filter(f => live[f.id]), ...friends.filter(f => !live[f.id])];
  return `<section id="friends" class="friends"><h2>Friends <span class="muted">${friends.length}</span> <a class="btn ghost small" href="/friends" style="vertical-align:middle">Friends hub</a></h2>
${requests.length ? `<div class="panel"><h3>Friend requests</h3><ul class="flist">${requests.map(f => `<li>${who(f)}<span><button class="btn small" data-friend="${esc(f.id)}" data-act="accept">Accept</button> <button class="btn ghost small" data-friend="${esc(f.id)}" data-act="remove">Decline</button></span></li>`).join('')}</ul></div>` : ''}
${friends.length ? `<ul class="flist">${friends.map(f => `<li>${who(f)}<button class="btn ghost small" data-friend="${esc(f.id)}" data-act="remove" data-confirm="Remove ${esc(f.name)} from your friends?">Remove</button></li>`).join('')}</ul>` : '<p class="muted">No friends yet. Send your invite link below: anyone who joins through it becomes your friend straight away. You can also add players from their profile.</p>'}
<div class="find"><input id="findQ" type="text" placeholder="Find players by name or profile link" aria-label="Find players by name or profile link" autocomplete="off"><ul class="flist" id="findOut"></ul></div>
<div id="friendMsg"></div></section>`;
}

// The button on someone else's profile.
function friendButton(id, state) {
  if (state === 'friends') return `<button class="btn ghost small" data-friend="${esc(id)}" data-act="remove" data-confirm="Remove this friend?">Friends ✓</button>`;
  if (state === 'sent') return `<button class="btn ghost small" data-friend="${esc(id)}" data-act="remove">Requested · Cancel</button>`;
  if (state === 'received') return `<button class="btn small" data-friend="${esc(id)}" data-act="accept">Accept friend request</button>`;
  return `<button class="btn small" data-friend="${esc(id)}" data-act="add">Add friend</button>`;
}

const FRIENDS_JS = `document.addEventListener('click',async e=>{const b=e.target.closest('[data-friend]');if(!b)return;if(b.dataset.confirm&&!confirm(b.dataset.confirm))return;b.disabled=true;
const r=await fetch('/api/friends',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({player:b.dataset.friend,action:b.dataset.act})});
if(r.ok){location.reload();return}b.disabled=false;const j=await r.json().catch(()=>({}));const m=document.getElementById('friendMsg');if(m){m.innerHTML='<div class="note err"></div>';m.firstChild.textContent=j.error||'That didn\\'t work.'}});`;

// Steam-style profile pieces (src/social.js).
const hrs = m => m >= 60 ? `${(m / 60).toFixed(m >= 600 ? 0 : 1)} hrs` : `${Math.max(1, m)} min`;
function sinceText(t, n = Date.now()) {
  if (!t) return '';
  const s = Math.max(0, (n - t) / 1000);
  return s < 3600 ? `${Math.max(1, Math.floor(s / 60))} min ago` : s < 86400 ? `${Math.floor(s / 3600)} hr ago` : s < 30 * 86400 ? `${Math.floor(s / 86400)} day${Math.floor(s / 86400) === 1 ? '' : 's'} ago` : new Date(t).toISOString().slice(0, 10);
}
const gameThumb = g => g.cover ? `<img class="gthumb" src="${esc(g.cover)}" alt="" loading="lazy">` : `<span class="gthumb" style="background:${esc(g.color || 'var(--panel2)')}">${esc((g.title || '?').charAt(0))}</span>`;
function statusLine(st) {
  if (st.nowPlaying) return `<div class="pstatus on">Playing <a href="/play/${esc(st.nowPlaying.slug)}">${esc(st.nowPlaying.title)}</a></div>`;
  if (st.online) return '<div class="pstatus on">Online</div>';
  return st.lastSeen ? `<div class="pstatus muted">Last online ${sinceText(st.lastSeen)}</div>` : '';
}
function statStrip(st, lv) {
  const cell = (n, l, href) => `<${href ? `a href="${href}"` : 'div'} class="pstat"><b>${n}</b><span>${l}</span></${href ? 'a' : 'div'}>`;
  return `<div class="pstats">${cell(lv, 'Level')}${cell(hrs(st.totalMinutes).replace(' hrs', '').replace(' min', 'm'), st.totalMinutes >= 60 ? 'Hours played' : 'Played')}${cell(st.gameCount, st.gameCount === 1 ? 'Game' : 'Games', '#games')}${cell(st.friendCount, st.friendCount === 1 ? 'Friend' : 'Friends', '#friends')}${st.hallCount ? cell(st.hallCount, 'Hall of Fame') : ''}</div>`;
}
function mostPlayedHTML(g) {
  if (!g) return '';
  return `<h2>Most played</h2><a class="mostp" href="/play/${esc(g.slug)}">${g.cover ? `<img src="${esc(g.cover)}" alt="" loading="lazy">` : `<span class="mostp-art" style="background:${esc(g.color || 'var(--panel2)')}"></span>`}
<div><b>${esc(g.title)}</b><span>${hrs(g.minutes)} on record</span>${g.gameLevel ? `<span>Game level ${g.gameLevel}</span>` : ''}${g.best != null ? `<span>Best ${Number(g.best).toLocaleString('en-US')}</span>` : ''}<span class="muted">Last played ${sinceText(g.lastPlayed)}</span></div></a>`;
}
function recentHTML(st) {
  if (!st.recent.length) return '';
  return `<h2>Recent activity <span class="muted">${hrs(st.recentMinutes)} past 2 weeks</span></h2><ul class="glist">${st.recent.slice(0, 5).map(g => `<li><a href="/play/${esc(g.slug)}">${gameThumb(g)}<span><b>${esc(g.title)}</b><small class="muted">${hrs(g.minutes)} on record · last played ${sinceText(g.lastPlayed)}</small></span></a><span class="muted">${hrs(g.recentMinutes)} past 2 weeks</span></li>`).join('')}</ul>`;
}
function friendTiles(list, live) {
  return `<div class="ftiles">${list.map(f => `<a class="ftile${live[f.id] ? ' on' : ''}" href="/u/${esc(f.id)}" title="${esc(f.name)}">${avatar(f)}<span>${esc(f.name)}<small class="muted">${live[f.id] ? `Playing ${esc(live[f.id].title)}` : `Lv ${f.level}`}</small></span></a>`).join('')}</div>`;
}
function suggestHTML(list) {
  if (!list.length) return '';
  return `<section id="suggested" class="panel" style="margin-top:16px"><h3 style="margin-top:0">People you may know</h3><ul class="flist">${list.map(f => `<li><a class="who" href="/u/${esc(f.id)}">${avatar(f)}<span>${esc(f.name)}<small class="muted">${esc(f.reasons.slice(0, 2).join(' · ') || `Lv ${f.level}`)}</small></span></a><span><button class="btn small" data-friend="${esc(f.id)}" data-act="add">Add friend</button> <button class="btn ghost small" data-hide="${esc(f.id)}" aria-label="Don't suggest ${esc(f.name)}">Hide</button></span></li>`).join('')}</ul></section>`;
}
function recentWithHTML(list) {
  if (!list.length) return '';
  return `<h2>Recently played with</h2><ul class="flist">${list.map(f => `<li><a class="who" href="/u/${esc(f.id)}">${avatar(f)}<span>${esc(f.name)}<small class="muted">${esc(f.game.title)} · ${sinceText(f.metAt)}</small></span></a>${f.state === 'friends' ? '<span class="muted">Friends</span>' : f.state === 'sent' ? '<span class="muted">Requested</span>' : `<button class="btn small" data-friend="${esc(f.id)}" data-act="${f.state === 'received' ? 'accept' : 'add'}">${f.state === 'received' ? 'Accept' : 'Add friend'}</button>`}</li>`).join('')}</ul>`;
}
const FIND_JS = `const fq=document.getElementById('findQ');if(fq){let ft;fq.oninput=()=>{clearTimeout(ft);ft=setTimeout(async()=>{const out=document.getElementById('findOut');out.innerHTML='';const q=fq.value.trim();if(q.length<2)return;const r=await fetch('/api/friends/search?q='+encodeURIComponent(q));const j=await r.json().catch(()=>({players:[]}));
if(!(j.players||[]).length){out.innerHTML='<li class="muted">No players found.</li>';return}for(const p of j.players){const li=document.createElement('li');const a=document.createElement('a');a.className='who';a.href='/u/'+p.id;const im=document.createElement('img');im.src=p.avatar;im.alt='';im.width=32;im.height=32;const sp=document.createElement('span');sp.textContent=p.name;const sm=document.createElement('small');sm.className='muted';sm.textContent=p.nowPlaying?'Playing '+p.nowPlaying.title:'Lv '+p.level;sp.appendChild(sm);a.append(im,sp);li.appendChild(a);
if(p.state==='none'||p.state==='received'){const b=document.createElement('button');b.className='btn small';b.dataset.friend=p.id;b.dataset.act=p.state==='received'?'accept':'add';b.textContent=p.state==='received'?'Accept':'Add friend';li.appendChild(b)}else{const s=document.createElement('span');s.className='muted';s.textContent=p.state==='friends'?'Friends':'Requested';li.appendChild(s)}out.appendChild(li)}},250)}}
document.addEventListener('click',async e=>{const b=e.target.closest('[data-hide]');if(!b)return;b.disabled=true;const r=await fetch('/api/friends/hide',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({player:b.dataset.hide})});if(r.ok)b.closest('li').remove();else b.disabled=false});`;

// The friends hub, Steam style: requests, friends by presence, what friends did lately, and finding
// new ones (search, People you may know, Recently played with). Same list as every game's rg.friends.
const ACTIVITY_LINE = i => {
  const g = i.game && i.game.title ? `<a href="/play/${esc(i.game.slug)}">${esc(i.game.title)}</a>` : '';
  if (i.kind === 'played') return `played ${g} <span class="muted">· ${hrs(i.minutes)}</span>`;
  if (i.kind === 'rated') return `rated ${g} <b>${i.score}/10</b>${i.score >= 7 ? ' <span class="muted">GG</span>' : ''}`;
  if (i.kind === 'title') return `earned the title <b>${esc(i.title)}</b>`;
  if (i.kind === 'friended') return `is now friends with <a href="/u/${esc(i.other.id)}">${esc(i.other.name)}</a>`;
  return '';
};
async function friendsPage(DB, req, env) {
  const me = await viewer(DB, req);
  if (!me) return Response.redirect(new URL('/signin?next=/friends', req.url).toString(), 302);
  const [groups, requests, sent, activity, suggested, recent] = await Promise.all([
    friendsPresence(DB, me.id), incomingRequests(DB, me.id), sentRequests(DB, me.id),
    friendActivity(DB, me.id), suggestFriends(DB, me.id, { limit: 10 }), recentlyPlayedWith(DB, me.id, { limit: 10 }),
  ]);
  const who = (f, sub, live) => `<a class="who" href="/u/${esc(f.id)}">${avatar(f)}<span>${esc(f.name)}<small class="${live ? 'pstatus on' : 'muted'}">${sub}</small></span></a>`;
  const group = (title, list, sub, live) => list.length ? `<h3 class="fgroup">${title} <span class="muted">${list.length}</span></h3><ul class="flist">${list.map(f => `<li>${who(f, sub(f), live)}<span><a class="btn ghost small" href="/u/${esc(f.id)}">Profile</a> <button class="btn ghost small" data-friend="${esc(f.id)}" data-act="remove" data-confirm="Remove ${esc(f.name)} from your friends?">Remove</button></span></li>`).join('')}</ul>` : '';
  const addBtn = f => f.state === 'friends' ? '<span class="muted">Friends</span>' : f.state === 'sent' ? '<span class="muted">Requested</span>' : `<button class="btn small" data-friend="${esc(f.id)}" data-act="${f.state === 'received' ? 'accept' : 'add'}">${f.state === 'received' ? 'Accept' : 'Add friend'}</button>`;
  const body = `<div class="fhub"><div class="fmain">
<h1 style="margin-bottom:4px">Friends</h1><p class="muted" style="margin-top:0">One friends list for every game on RookieGamers, on the portal and on games' own sites.</p>
${requests.length ? `<section class="panel"><h3 style="margin-top:0">Friend requests <span class="badge">${requests.length}</span></h3><ul class="flist">${requests.map(f => `<li>${who(f, `Lv ${f.level}`)}<span><button class="btn small" data-friend="${esc(f.id)}" data-act="accept">Accept</button> <button class="btn ghost small" data-friend="${esc(f.id)}" data-act="remove">Decline</button></span></li>`).join('')}</ul></section>` : ''}
<section id="list"><h2>Your friends <span class="muted">${groups.count}</span></h2>
${groups.count ? group('In game', groups.inGame, f => `Playing ${esc(f.nowPlaying.title)}`, true) + group('Online', groups.online, () => 'Online', true) + group('Offline', groups.offline, f => f.lastSeen ? `Last online ${sinceText(f.lastSeen)}` : `Lv ${f.level}`) : '<p class="muted">No friends yet. Search below, add people you may know, or send your invite link: anyone who joins through it becomes your friend straight away.</p>'}
${sent.length ? `<details class="fsent"><summary class="muted">Sent requests (${sent.length})</summary><ul class="flist">${sent.map(f => `<li>${who(f, `Asked ${sinceText(f.askedAt)}`)}<button class="btn ghost small" data-friend="${esc(f.id)}" data-act="remove">Cancel</button></li>`).join('')}</ul></details>` : ''}
</section>
<section id="activity"><h2>Friend activity <span class="muted">past week</span></h2>${activity.length ? `<ul class="feed">${activity.map(i => `<li><a href="/u/${esc(i.player.id)}">${avatar(i.player)}</a><span><a href="/u/${esc(i.player.id)}"><b>${esc(i.player.name)}</b></a> ${ACTIVITY_LINE(i)}</span><time class="muted">${sinceText(i.at)}</time></li>`).join('')}</ul>` : '<p class="muted">Nothing yet this week. When friends play, rate games or earn titles, it shows here.</p>'}</section>
</div><aside class="fside">
<section class="panel"><h3 style="margin-top:0">Find players</h3><div class="find" style="margin-top:0"><input id="findQ" type="text" placeholder="Name or profile link" aria-label="Find players by name or profile link" autocomplete="off"><ul class="flist" id="findOut"></ul></div></section>
${suggested.length ? `<section class="panel"><h3 style="margin-top:0">People you may know</h3><ul class="flist">${suggested.map(f => `<li>${who(f, esc(f.reasons.slice(0, 2).join(' · ') || `Lv ${f.level}`), f.online)}<span>${addBtn(f)} <button class="btn ghost small" data-hide="${esc(f.id)}" aria-label="Don't suggest ${esc(f.name)}">Hide</button></span></li>`).join('')}</ul></section>` : ''}
${recent.length ? `<section class="panel"><h3 style="margin-top:0">Recently played with</h3><ul class="flist">${recent.map(f => `<li>${who(f, `${esc(f.game.title)} · ${sinceText(f.metAt)}`)}${addBtn(f)}</li>`).join('')}</ul></section>` : ''}
<section class="panel"><h3 style="margin-top:0">Invite friends</h3><p class="muted" style="margin-top:0">Anyone who joins through your link becomes your friend, and you both get gems.</p><a class="btn small" href="/u/${esc(me.id)}#gems">Get your invite link</a></section>
<div id="friendMsg"></div></aside></div>`;
  return html(layout({ title: 'Friends', desc: 'Your RookieGamers friends, who is online and in game, and players you may know.', me, active: '/friends', body, scripts: `<script>${FRIENDS_JS}${FIND_JS}</script>`, robots: 'noindex' }));
}

async function profilePage(DB, req, env, id) {
  const me = await viewer(DB, req);
  const p = await getPlayer(DB, id);
  if (!p) return notFound(me, 'No player here.');
  const pub = publicPlayer(p);
  const lv = pub.level, floor = 50 * lv * (lv - 1), next = 50 * (lv + 1) * lv;
  const [titles, st, ss] = await Promise.all([
    DB.prepare('SELECT title FROM titles WHERE player_id = ? ORDER BY at DESC').bind(id).all(),
    profileStats(DB, id),
    scenespotOf(DB, id),
  ]);
  const mine = me && me.id === id;
  const growth = mine ? await myGrowth(DB, env, p) : '';
  const passes = mine ? passesHTML(await myPasses(DB, id)) : '';
  const g = await progress(DB, p, { hall: st.hallCount, games: st.gameCount });
  if (mine) { await claimEarned(DB, p); await claimFrames(DB, p, g); }
  const hall = await hallTrophies(DB, id);
  const trophies = trophyCase(hall, g, mine);
  const inventory = mine ? await inventoryHTML(DB, p, pub, trophies) : '';
  const allFriends = await listFriends(DB, id);
  const live = await nowPlaying(DB, allFriends.map(f => f.id));
  const friends = mine ? friendsHTML(allFriends, await incomingRequests(DB, id), live) : '';
  const fbtn = me && !mine ? friendButton(id, await friendState(DB, me.id, id)) : '';
  const mutual = me && !mine ? await mutualFriends(DB, me.id, id, 8) : { count: 0, players: [] };
  const suggested = mine ? suggestHTML(await suggestFriends(DB, id, { limit: 8 })) : '';
  const recentWith = mine ? recentWithHTML(await recentlyPlayedWith(DB, id, { limit: 8 })) : '';
  // Someone else's profile: their friends, mutual friends first (Steam shows friends publicly).
  const mutualIds = new Set(mutual.players.map(f => f.id));
  const theirFriends = mine ? '' : allFriends.length ? `<section id="friends"><h2>Friends <span class="muted">${allFriends.length}${mutual.count ? ` · ${mutual.count} mutual` : ''}</span></h2>${friendTiles([...allFriends.filter(f => mutualIds.has(f.id)), ...allFriends.filter(f => !mutualIds.has(f.id))].slice(0, 12), live)}</section>` : '';
  const anyLevel = st.games.some(r => r.gameLevel);
  const onStudios = await playerStudios(DB, id);
  const body = `<div class="prof">${mine ? `<a href="#inventory" title="Change your icon and frame">${avatar(pub)}</a>` : avatar(pub)}<div><h1 style="margin:0">${esc(pub.name)}</h1>${pub.title ? `<div style="color:var(--violet);font-weight:600">${esc(pub.title)}</div>` : ''}
<div class="muted">Level ${lv} · ${pub.xp.toLocaleString('en-US')} XP</div><div class="xp" style="margin-top:6px"><i style="width:${Math.min(100, Math.round((pub.xp - floor) / Math.max(1, next - floor) * 100))}%"></i></div>${statusLine(st)}${ss ? `<div class="ssbadge" title="Linked SceneSpot account">SceneSpot${ss.handle ? ` · @${esc(ss.handle)}` : ' ✓'}</div>` : ''}${mutual.count ? `<div class="muted" style="margin-top:4px">${mutual.count} mutual friend${mutual.count === 1 ? '' : 's'}</div>` : ''}${fbtn ? `<div style="margin-top:10px">${fbtn}</div><div id="friendMsg"></div>` : ''}</div></div>
${statStrip(st, lv)}
${mostPlayedHTML(st.mostPlayed)}
${recentHTML(st)}
${inventory}
${friends}
${suggested}
${recentWith}
${theirFriends}
${mine ? `<h2>Your profile</h2><form class="form" id="profForm"><input name="name" maxlength="18" value="${esc(pub.name)}" aria-label="Display name">
${titles.results.length ? `<select name="title" style="padding:10px;border-radius:12px;background:var(--panel2);color:var(--text);border:1px solid var(--line)"><option value="">No title</option>${titles.results.map(t => `<option${t.title === pub.title ? ' selected' : ''}>${esc(t.title)}</option>`).join('')}</select>` : ''}
<label class="chk muted"><input type="checkbox" name="discoverable"${p.discoverable === 0 ? '' : ' checked'}> Show me in Find players on multiplayer games (friends always see you)</label>
<div style="display:flex;gap:8px"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" id="signOut">Sign out</button></div><div id="profMsg"></div></form>${passes}${growth}
<details class="danger" style="margin-top:28px"><summary class="muted">Delete my account</summary><p class="muted">This removes your profile, linked sign-ins, scores, gems and play history for good. See <a href="/data-deletion">data deletion</a>.</p>
<form class="form" id="delForm"><input name="confirm" placeholder="Type DELETE" aria-label="Type DELETE to confirm" autocomplete="off"><button class="btn ghost" type="submit">Delete my account</button><div id="delMsg"></div></form></details>` : ''}
<h2 id="games">Games played <span class="muted">${st.games.length}</span></h2>${st.games.length ? `<table class="t"><tr><th>Game</th>${anyLevel ? '<th>Level</th>' : ''}<th>Best</th><th>Played</th></tr>${st.games.map(r => `<tr><td><a href="/play/${esc(r.slug)}">${esc(r.title)}</a></td>${anyLevel ? `<td>${r.gameLevel ? r.gameLevel : '<span class="muted">-</span>'}</td>` : ''}<td>${r.best == null ? '<span class="muted">-</span>' : `${r.best.toLocaleString('en-US')} <span class="muted">${esc(r.scoreLabel.toLowerCase())}</span>`}</td><td>${hrs(r.minutes)}</td></tr>`).join('')}</table>` : '<p class="muted">No games yet.</p>'}
${onStudios.length ? `<h2>Studios</h2><div class="steam">${onStudios.map(st => `<div class="smem"><a href="/studio/${esc(st.slug)}">${studioLogo(st)}<b>${esc(st.name)}</b></a>${st.role ? `<span>${esc(st.role)}</span>` : ''}${mine ? `<button class="btn ghost small" type="button" data-leave="${esc(st.slug)}">Leave team</button>` : ''}</div>`).join('')}</div>` : ''}
${mine ? '' : `<h2>Trophies</h2>${trophies}`}
${titles.results.length ? `<h2>Titles</h2><ul>${titles.results.map(t => `<li>${esc(t.title)}</li>`).join('')}</ul>` : ''}`;
  const script = mine ? `<script>${INVENTORY_JS}${FRIENDS_JS}${FIND_JS}
document.getElementById('profForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);const r=await fetch('/api/me',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:f.get('name'),title:f.has('title')?f.get('title'):undefined,discoverable:f.has('discoverable')})});document.getElementById('profMsg').innerHTML=r.ok?'<div class="note ok">Saved.</div>':'<div class="note err">Couldn\\'t save.</div>';if(r.ok)setTimeout(()=>location.reload(),500)};
document.getElementById('delForm').onsubmit=async e=>{e.preventDefault();const c=new FormData(e.target).get('confirm');const r=await fetch('/api/me/delete',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirm:c})});const j=await r.json().catch(()=>({}));if(r.ok){location.href='/data-deletion?done=1';return}document.getElementById('delMsg').innerHTML='<div class="note err"></div>';document.getElementById('delMsg').firstChild.textContent=j.error||'Could not delete.'};
document.querySelectorAll('[data-leave]').forEach(b=>b.onclick=async()=>{if(!confirm('Leave this studio\\'s team?'))return;const r=await fetch('/api/studios/leave',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({studio:b.dataset.leave})});if(r.ok)location.reload()});
document.querySelectorAll('[data-pass]').forEach(b=>b.onclick=async()=>{const c=b.dataset.act==='cancel';if(c&&!confirm('Cancel this pass? It keeps working until the end of the month you paid for, then stops. You will not be charged again.'))return;b.disabled=true;const r=await fetch('/api/me/passes/'+b.dataset.pass+'/'+b.dataset.act,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});const j=await r.json().catch(()=>({}));if(r.ok)location.reload();else{b.disabled=false;b.nextElementSibling.textContent=j.error||'Try again.'}});
document.getElementById('signOut').onclick=async()=>{await fetch('/api/auth/signout',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});location.href='/'};
const ic=document.getElementById('inviteCopy');if(ic)ic.onclick=async()=>{const i=document.getElementById('inviteUrl');i.select();try{await navigator.clipboard.writeText(i.value)}catch(e){document.execCommand('copy')}ic.textContent='Copied'};
const is=document.getElementById('inviteShare');if(is&&navigator.share)is.hidden=false;if(is)is.onclick=()=>navigator.share({title:'RookieGamers',text:'Play free games with me on RookieGamers.',url:document.getElementById('inviteUrl').value}).catch(()=>{});
</script>` : fbtn ? `<script>${FRIENDS_JS}</script>` : '';
  return html(layout({ title: pub.name, desc: `${pub.name} on RookieGamers: level ${pub.level}${pub.title ? `, ${pub.title}` : ''}. Trophies, Hall of Fame finishes and games played.`, me, body, scripts: script, url: siteURL(env) + '/u/' + pub.id, canonicalPath: '/u/' + pub.id, og: { type: 'profile' } }));
}

// Shown wherever a player signs in to, links an account for, or plays a game with socialAccounts on.
const SOCIAL_NOTE = 'This game uses the handles of the social accounts you link.';

// The game a sign-in is for: ?game=, or the game in a /sdk/connect or /sdk/link next link.
function signinGame(url, next) {
  let slug = url.searchParams.get('game');
  if (!slug && /^\/sdk\/(connect|link)\?/.test(next)) slug = new URL(next, url.origin).searchParams.get('game');
  return /^[a-z0-9-]{1,32}$/.test(slug || '') ? slug : null;
}

async function signinPage(DB, env, me, url) {
  const p = providers(env);
  const next = safeNext(url.searchParams.get('next'));
  const gameSlug = signinGame(url, next);
  const forGame = gameSlug ? await getGame(DB, gameSlug) : null;
  const popup = url.searchParams.get('popup') === '1';
  const msg = url.searchParams.has('expired') ? '<div class="note err">That link expired or was already used. Send a new one.</div>'
    : url.searchParams.has('age') ? '<div class="note err">Tick "I\'m 13 or older" first, then pick how to sign in.</div>'
    : url.searchParams.has('failed') ? '<div class="note err">Sign-in didn\'t go through. Try again.</div>' : '';
  const after = popup ? '/auth/done' : next;
  const featured = p.social.find(x => x.id === 'scenespot'), others = p.social.filter(x => x !== featured);
  const body = `<h1>Sign in</h1><p class="lede">One account for every game on RookieGamers: your level, scores, titles and gems follow you everywhere.</p>${msg}
${forGame && forGame.social_accounts ? `<div class="note">${esc(forGame.title)}: ${SOCIAL_NOTE}</div>` : ''}
${me ? `<div class="note ok">You're signed in as ${esc(me.name)}. <a href="${esc(next)}">Continue</a></div>` : ''}
<p class="muted">By signing in you agree to the <a href="/terms">Terms of Service</a> and <a href="/privacy">Privacy Policy</a>.</p>
<div class="form"><label class="check"><input type="checkbox" id="age"> I'm 13 or older.</label>
${featured ? `<div class="scenespot"><span class="x2">Double gems</span><a class="btn gold social" data-net="${esc(featured.id)}" href="/auth/${esc(featured.route)}?next=${encodeURIComponent(after)}">Continue with ${esc(featured.name)}</a><p class="small">Sign in with ${esc(featured.name)} and get <b>${GEMS.scenespot} gems</b>, double any other network.</p></div>${others.length || p.email ? '<div class="muted" style="text-align:center">or</div>' : ''}` : ''}
${others.length ? `<div class="socials">${others.map(x => `<a class="btn ghost social" data-net="${esc(x.id)}" href="/auth/${esc(x.route)}?next=${encodeURIComponent(after)}">Continue with ${esc(x.name)}</a>`).join('')}</div>${p.email ? '<div class="muted" style="text-align:center">or</div>' : ''}` : ''}
${p.email ? `<form class="form" id="emailForm"><input type="email" name="email" required placeholder="you@example.com" autocomplete="email" aria-label="Email">
<button class="btn" type="submit">Email me a sign-in link</button><div id="emailMsg"></div></form>` : (p.social.length ? '' : '<div class="note">Sign-in isn\'t switched on yet.</div>')}
<p class="muted small">Every social account you sign in with or link earns you ${GEMS.link} gems, once${featured ? ` (${GEMS.scenespot} for ${esc(featured.name)})` : ''}.</p></div>`;
  const script = `<script>
const age=document.getElementById('age');
document.querySelectorAll('a.social').forEach(a=>a.onclick=e=>{if(age.checked){a.href+=(a.href.includes('?')?'&':'?')+'age=1'}});
const f=document.getElementById('emailForm');if(f)f.onsubmit=async e=>{e.preventDefault();const d=new FormData(f);const b=f.querySelector('button');b.disabled=true;
const r=await fetch('/api/auth/email',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:d.get('email'),age:age.checked,next:${data(after)}})});const j=await r.json().catch(()=>({}));b.disabled=false;
document.getElementById('emailMsg').innerHTML=r.ok?'<div class="note ok">Check your inbox for a sign-in link. '+(j.devLink?'<a href="'+j.devLink+'" id="devLink">Dev sign-in link</a>':'')+'</div>':'<div class="note err"></div>';if(!r.ok)document.querySelector('#emailMsg .err').textContent=j.error||'Something went wrong.'};
</script>`;
  return html(layout({ title: 'Sign in', me, body, scripts: script, robots: 'noindex,follow', analytics: false }));
}

// After a sign-in that started in a popup, tell the page that opened it, then close.
function authDone() {
  return html(`<!doctype html><meta charset="utf-8"><title>Signed in</title><body style="background:#0f0d16;color:#fff;font:16px system-ui;display:grid;place-items:center;height:100vh">
<p>You're signed in. You can close this window.</p><script>try{if(window.opener)window.opener.postMessage({rg:1,type:'signed-in'},location.origin)}catch(e){}setTimeout(()=>window.close(),300)</script>`);
}

// The sign-in popup a game on its own site opens. It hands a token only to an origin that game lists.
async function connect(DB, req, env, url) {
  const me = await viewer(DB, req);
  const g = await getGame(DB, String(url.searchParams.get('game') || ''));
  const origin = String(url.searchParams.get('origin') || '');
  const back = url.searchParams.get('return');
  const origins = g ? safeJSON(g.origins, []) : [];
  const devOrigin = env.DEV_LOGIN === '1' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (!g || !(origins.includes(origin) || devOrigin)) return html(layout({ me, title: 'Sign in', body: '<h1>Can\'t sign in here</h1><p class="lede">This game isn\'t set up for RookieGamers sign-in from that site.</p>', analytics: false }), 400);
  if (!me) return Response.redirect(`${url.origin}/signin?next=${encodeURIComponent(url.pathname + url.search)}`, 302);
  if (url.searchParams.get('ok') !== '1') {
    const body = `<h1>Play ${esc(g.title)} as ${esc(me.name)}?</h1><p class="lede">${esc(g.title)} will see your RookieGamers name, level and title, and can save your scores. It never sees your email or password.</p>${g.social_accounts ? `<p class="note">${SOCIAL_NOTE}</p>` : ''}
<div style="display:flex;gap:8px"><a class="btn" href="${esc(url.pathname + url.search)}&ok=1">Continue</a><button class="btn ghost" type="button" onclick="window.close()">Cancel</button></div>`;
    return html(layout({ me, title: 'Sign in', body, analytics: false }));
  }
  const auth = await mintFor(DB, env, me.id, g.slug);
  const payload = { ...auth, game: g.slug };
  if (back) {
    let b; try { b = new URL(back); } catch { b = null; }
    if (b && b.origin === origin) {
      const frag = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_');
      return Response.redirect(`${b.origin}${b.pathname}${b.search}#rg_connect=${frag}`, 302);
    }
  }
  return html(`<!doctype html><meta charset="utf-8"><title>Signed in</title><body style="background:#0f0d16;color:#fff;font:16px system-ui;display:grid;place-items:center;height:100vh"><p>Signed in. Back to ${esc(g.title)}...</p>
<script>window.opener&&window.opener.postMessage({rg:1,type:'connect',data:${data(payload)}},${data(origin)});setTimeout(()=>window.close(),300)</script>`);
}

// Linking one social network for a game built on social accounts (rg.user.link). Opened in a popup
// by the portal frame (origin = this site) or by the game on its own site (an origin it lists).
// Signs the player in first if needed, sends them through that network's sign-in, then hands back.
async function linkPage(DB, req, env, url) {
  const me = await viewer(DB, req);
  const g = await getGame(DB, String(url.searchParams.get('game') || ''));
  const origin = String(url.searchParams.get('origin') || '');
  const provider = String(url.searchParams.get('provider') || '').toLowerCase();
  const fromPortal = origin === url.origin;
  const devOrigin = env.DEV_LOGIN === '1' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const stop = msg => html(layout({ me, title: 'Link an account', body: `<h1>Can't link that here</h1><p class="lede">${msg}</p><button class="btn ghost" type="button" onclick="window.close()">Close</button>`, analytics: false }), 400);
  if (!g || !(fromPortal || safeJSON(g.origins, []).includes(origin) || devOrigin)) return stop('This game isn\'t set up for RookieGamers sign-in from that site.');
  if (!g.social_accounts) return stop(`${esc(g.title)} doesn't use social accounts.`);
  const net = providers(env).social.find(x => x.id === provider);
  if (!net) return stop('That network isn\'t available to link yet.');
  const here = url.pathname + url.search.replace(/&tried=1/g, '');
  if (!me) return Response.redirect(`${url.origin}/signin?game=${encodeURIComponent(g.slug)}&next=${encodeURIComponent(here)}`, 302);
  const linked = await DB.prepare('SELECT 1 FROM identities WHERE player_id = ? AND provider = ?').bind(me.id, net.id).first();
  if (!linked) {
    const tried = url.searchParams.get('tried') === '1';
    const body = `<h1>Link your ${esc(net.name)} account</h1><p class="lede">${esc(g.title)} plays as your ${esc(net.name)} account. Link it to your RookieGamers account to continue.</p>
${tried ? `<div class="note err">${esc(net.name)} didn't link. Try again.</div>` : ''}<p class="note">${SOCIAL_NOTE}</p>
<div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href="/auth/${esc(net.route)}?next=${encodeURIComponent(here + '&tried=1')}">Link ${esc(net.name)}</a><button class="btn ghost" type="button" onclick="window.close()">Cancel</button></div>`;
    return html(layout({ me, title: 'Link an account', body, robots: 'noindex', analytics: false }));
  }
  const done = msg => `<!doctype html><meta charset="utf-8"><title>Linked</title><body style="background:#0f0d16;color:#fff;font:16px system-ui;display:grid;place-items:center;height:100vh"><p>${esc(net.name)} is linked. Back to ${esc(g.title)}...</p><script>${msg};setTimeout(()=>window.close(),300)</script>`;
  if (fromPortal) return html(done(`window.opener&&window.opener.postMessage({rg:1,type:'linked'},location.origin)`));
  const payload = { ...await mintFor(DB, env, me.id, g.slug), game: g.slug };
  const back = url.searchParams.get('return');
  if (back) {
    let b; try { b = new URL(back); } catch { b = null; }
    if (b && b.origin === origin) return Response.redirect(`${b.origin}${b.pathname}${b.search}#rg_connect=${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_')}`, 302);
  }
  return html(done(`window.opener&&window.opener.postMessage({rg:1,type:'connect',data:${data(payload)}},${data(origin)})`));
}

const PUBLISH_DESC = 'Publish your web game on RookieGamers for free: keep 70% of paid ad revenue and 90% of store sales. Get a developer key, add the SDK, and ship by hand or from your AI.';
// The top of /dev before someone is a developer: what it costs, what they earn, and the three steps.
// Terms match docs/SDK.md "Getting paid" and "Ads".
const publishIntro = btns => `<div class="pubhead"><h1>Publish your game on RookieGamers</h1>
<p class="lede">Every game here shares one player base: your players find other games, and their players find yours. Made with AI or without it, all web games are welcome.</p>
<div class="btns">${btns}</div><p class="free">Free to publish. No upfront cost, no listing fee.</p></div>
<div class="terms">
<div class="panel"><b>70%</b><p>of paid ad revenue in your game is yours, once it's approved for paid ads. Until then your game swaps free clip ads with other games.</p></div>
<div class="panel"><b>90%</b><p>of every store sale is yours, after Stripe's fee and any sales tax.</p></div>
<div class="panel"><b>Monthly</b><p>payouts on the 1st by Stripe, once $10 has cleared. Stripe handles your ID and tax forms.</p></div>
</div>
<h2>How to publish</h2>
<ol class="steps">
<li class="panel"><h3>Get a developer key</h3><p class="muted">Sign in with your RookieGamers account and become a developer. Keys are made on this page.</p></li>
<li class="panel"><h3>Add the SDK or link your game</h3><p class="muted">One script tag gives your game sign-in, scores, saves and the Hall of Fame. See the <a href="/docs">SDK docs</a>.</p></li>
<li class="panel"><h3>Publish</h3><p class="muted">Your first game gets a quick review, then it's live on RookieGamers. After that, publishing is instant.</p></li>
</ol>
<h2>Two ways to bring a game</h2>
<div class="agents">
<div class="panel"><h3>Hosted here</h3><p class="muted">Upload your build and RookieGamers serves it, with its own origin so saves and browser storage just work.</p></div>
<div class="panel"><h3>Linked</h3><p class="muted">Keep the game on your own site, Vercel or anywhere else, and RookieGamers plays it in a frame on its game page.</p></div>
</div>`;

async function devPage(DB, req, env, url, ctx = null) {
  const me = await viewer(DB, req);
  const site = siteURL(env);
  const invite = url.searchParams.get('invite') || '';
  const agents = `<h2 id="ai">Publish from your AI</h2><p class="lede">Your agent reads the SDK docs, writes the game, tests it, and publishes it, all through one MCP server: <code>${esc(site)}/mcp</code>. Add it to your AI app and sign in with your RookieGamers account when it asks. Tools that can't open a sign-in page use an API key from this page instead.</p>
<div class="agents"><div class="panel"><h3>Claude, ChatGPT and Grok apps</h3><p class="muted">Add a custom connector with this URL, then sign in:</p><pre><code>${esc(site)}/mcp</code></pre></div>
<div class="panel"><h3>Claude Code</h3><pre><code>/plugin marketplace add ecoay/rookiegamers
/plugin install rookiegamers@rookiegamers</code></pre><p class="muted">Or just the MCP server (then run <code>/mcp</code> to sign in):</p><pre><code>claude mcp add --transport http rookiegamers ${esc(site)}/mcp</code></pre></div>
<div class="panel"><h3>Codex</h3><p class="muted">In <code>~/.codex/config.toml</code>:</p><pre><code>[mcp_servers.rookiegamers]
url = "${esc(site)}/mcp"
bearer_token_env_var = "ROOKIEGAMERS_API_KEY"</code></pre></div>
<div class="panel"><h3>xAI API (Grok)</h3><p class="muted">Add a remote MCP tool to an xAI API call:</p><pre><code>{ "type": "mcp",
  "server_url": "${esc(site)}/mcp",
  "server_label": "rookiegamers",
  "authorization": "Bearer rgk_..." }</code></pre></div>
<div class="panel"><h3>CLI</h3><pre><code>curl -O ${esc(site)}/rg.mjs
node rg.mjs init my-game
node rg.mjs deploy ./my-game --game my-game</code></pre></div></div>`;
  if (!me) return html(layout({ title: 'Publish', desc: PUBLISH_DESC, me, active: '/dev', body: publishIntro(`<a class="btn" href="/signin?next=${encodeURIComponent('/dev' + (invite ? '?invite=' + invite : ''))}">Get your developer key</a><a class="btn ghost" href="/docs">Read the SDK docs</a>`) + agents, canonicalPath: '/dev', jsonld: DEV_JSONLD }));
  const isDev = await isDeveloper(DB, me.id);
  if (!isDev) {
    // Developers get payout and welcome emails: ask for an address when sign-in didn't give one.
    const needEmail = !(await DB.prepare('SELECT email FROM players WHERE id = ?').bind(me.id).first())?.email;
    const body = publishIntro(`<a class="btn" href="#join">Get your developer key</a><a class="btn ghost" href="/docs">Read the SDK docs</a>`) + `
<h2 id="join">Get your developer key</h2><p class="muted">One click makes you a developer, then you can make keys and publish games here. Have a developer invite code? Add it to skip the first-game review.</p>
<form class="form" id="joinForm">${needEmail ? '<input name="email" type="email" required placeholder="Your email, for payouts and your welcome guide" aria-label="Your email">' : ''}<input name="invite" value="${esc(invite)}" placeholder="Invite code (optional)" aria-label="Invite code (optional)"><button class="btn" type="submit">Become a developer</button><div id="joinMsg"></div></form>${agents}`;
    return html(layout({ title: 'Publish', desc: PUBLISH_DESC, me, active: '/dev', body, canonicalPath: '/dev', jsonld: DEV_JSONLD, scripts: `<script>document.getElementById('joinForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);const r=await fetch('/api/dev/join',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({invite:f.get('invite'),email:f.get('email')||undefined})});const j=await r.json();if(r.ok)location.href=j.next||'/dev';else{const m=document.getElementById('joinMsg');m.innerHTML='<div class="note err"></div>';m.firstChild.textContent=j.error}}</script>` }));
  }
  const [games, keys, studios] = await Promise.all([myGames(DB, me.id), listKeys(DB, me.id), listStudios(DB, me.id)]);
  const cash = await devMoneySection(DB, env, me.id, games);
  // Plays in the last 30 days, per game, for the list and each game's panel (reuses edge-cached engagement).
  const plays = {};
  if (games.length) {
    const stats = await engagement(DB, ctx);
    for (const g of games) if (stats[g.slug]?.plays) plays[g.slug] = stats[g.slug].plays;
  }
  const isAdmin = String(env.ADMIN_PLAYERS || '').split(',').map(s => s.trim()).includes(me.id);
  const scripts = cash.script + ADMIN_CSS + `<script src="/crop.js"></script><script>
${helpersJS('/api/dev')}
${STUDIO_JS}
</script>`;
  const studiosHTML = studiosSection(studios, 'Give your studio a name, icon and bio, list your games on other sites, and pick your team from RookieGamers players. Then pick the studio on each game: game pages show the studio icon and link to its studio page.');
  // Hackathons taking entries, and where this developer's games are already entered.
  const hacks = await openHackathons(DB);
  const entered = {};
  if (games.length) for (const r of (await DB.prepare(`SELECT e.game, e.status, h.slug, h.title FROM hackathon_entries e JOIN hackathons h ON h.slug = e.hackathon WHERE e.game IN (${games.map(() => '?').join(',')})`).bind(...games.map(g => g.slug)).all()).results) (entered[r.game] ||= []).push(r);
  // Player bug reports and feedback (the inbox sheet) and each game's Rookie Score.
  const [box, scores] = await Promise.all([inbox(DB, me.id, { limit: 150 }), Promise.all(games.map(g => reviewSummary(DB, g.slug)))]);
  const ratings = Object.fromEntries(games.map((g, i) => [g.slug, scores[i]]));
  return html(devHomePage({ me, site, isAdmin, games, keys, studios, plays, cash, agents, studiosHTML, scripts, hacks, entered, inbox: box, ratings }));
}

// Just enough Markdown for docs/SDK.md: headings, paragraphs, lists, tables, code.
// Countries a developer can be paid in through Stripe Express (US accounts sell; elsewhere they're
// recipients). Stripe answers on the welcome page if a country isn't supported.
const PAYOUT_COUNTRIES = 'US CA GB IE AU NZ DE FR ES IT NL BE AT CH SE NO DK FI PL PT CZ GR HU RO BG HR SI SK EE LV LT LU MT CY LI IS JP KR TW SG HK MY TH ID PH VN IN PK BD LK AE SA IL TR EG MA NG KE GH ZA MX BR AR CL CO PE UY CR DO JM'.split(' ');

// After joining: set up payouts with Stripe, what plays while the game is paired with advertisers,
// tags, then on to the developer page. The welcome email (src/email.js) links back here.
async function devWelcome(DB, req, env, url) {
  const me = await viewer(DB, req);
  if (!me) return Response.redirect(`${url.origin}/signin?next=/dev/welcome`, 302);
  if (!await isDeveloper(DB, me.id)) return Response.redirect(`${url.origin}/dev#join`, 302);
  const [pay, mail] = await Promise.all([payoutStatus(DB, me.id, env), developerEmail(DB, me.id)]);
  const err = url.searchParams.get('err');
  let names = null;
  try { names = new Intl.DisplayNames(['en'], { type: 'region' }); } catch {}
  const here = String(req.cf?.country || 'US').toUpperCase();
  const opts = PAYOUT_COUNTRIES.map(c => [c, names?.of(c) || c]).sort((a, b) => a[1].localeCompare(b[1]))
    .map(([c, n]) => `<option value="${c}"${c === here ? ' selected' : ''}>${esc(n)}</option>`).join('');
  const usd = c => '$' + (c / 100).toFixed(0);
  const payBox = pay.owner ? '<p class="note ok">You own the site. Your games\' sales go straight into its Stripe account.</p>'
    : !env.STRIPE_SECRET_KEY ? '<p class="muted">Payout setup opens soon. We\'ll email you when it does, and you can still publish games now.</p>'
    : pay.ready ? '<p class="note ok">Payouts are on. You\'re all set.</p>'
    : pay.connected ? '<p>You started your Stripe setup. Finish it to get paid.</p><p><a class="btn" href="/dev/payouts/connect">Finish Stripe setup</a></p>'
    : `<form class="form" method="get" action="/dev/payouts/connect" style="max-width:420px"><label>Where you live<select name="country">${opts}</select></label><button class="btn" type="submit">Set up payouts with Stripe</button></form>
<p class="muted small">Stripe asks for your ID and tax details; RookieGamers never sees your bank details. You can also do this later from Money on your developer page.</p>`;
  const body = `<h1>Welcome, developer</h1>
<p class="lede">You're in. Three quick things, then add your first game.${mail.welcomed && mail.to ? ` We sent this guide to <b>${esc(mail.to)}</b> too.` : ''}</p>
${err ? `<div class="note err">${esc(err)}</div>` : ''}
<div class="panel" id="payouts"><h2>1. Get paid with Stripe</h2>
<p class="muted">You keep ${SPLIT.store * 100}% of store sales after Stripe's fee and tax, and ${SPLIT.ads * 100}% of ad revenue. Payouts go out on the 1st of each month once you have ${usd(PAYOUT_MIN_CENTS)} cleared.</p>${payBox}</div>
<div class="panel"><h2>2. Video ads take a moment to pair</h2>
<p class="muted">If you allow video ads in your game, it takes a little while to pair your game with the right advertisers. Until then, the default ads are clips of other games on RookieGamers (cross-promotion), and your game's clips play in theirs, so you pick up players while paid ads are lined up. Add a gameplay clip to your game to join the rotation.</p></div>
<div class="panel"><h2>3. Tag every game</h2><p class="muted">${esc(TAGS_MESSAGE.replace(/^Add/, 'Each game needs'))}</p></div>
<p><a class="btn" href="/dev">Go to your developer page</a><a class="btn ghost" href="/docs">Read the SDK docs</a></p>`;
  return html(layout({ title: 'Welcome, developer', me, active: '/dev', body, canonicalPath: '/dev/welcome', robots: 'noindex' }));
}

export function markdown(md) {
  const inline = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\)/g, '<a href="$2">$1</a>');
  const slug = s => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const out = [], lines = md.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('```')) { const code = []; while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i]); out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) { const n = h[1].length; out.push(`<h${n} id="${slug(h[2])}">${inline(h[2])}</h${n}>`); continue; }
    if (l.startsWith('|')) {
      const rows = []; while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]); i--;
      const cells = r => r.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim());
      out.push(`<table><tr>${cells(rows[0]).map(c => `<th>${inline(c)}</th>`).join('')}</tr>${rows.slice(2).map(r => `<tr>${cells(r).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    if (/^(- |\d+\. )/.test(l)) {
      const ordered = /^\d/.test(l), items = [];
      while (i < lines.length && /^(- |\d+\. )/.test(lines[i])) items.push(lines[i++].replace(/^(- |\d+\. )/, '')); i--;
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map(t => `<li>${inline(t)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (l.trim()) { const para = [l]; while (i + 1 < lines.length && lines[i + 1].trim() && !/^(#|```|\||- |\d+\. )/.test(lines[i + 1])) para.push(lines[++i]); out.push(`<p>${inline(para.join(' '))}</p>`); }
  }
  return out.join('\n');
}

async function docs(DB, req, env) {
  const me = await viewer(DB, req);
  const md = SDK_DOCS.replaceAll('https://rookiegamers.com', siteURL(env));
  return html(layout({ title: 'SDK docs', desc: 'RookieGamers SDK v1 reference: one script tag adds sign-in, leaderboards, the Hall of Fame, cloud saves and play-next cards to a web game.', me, active: '/docs', body: `<article class="doc">${markdown(md)}</article>`, url: siteURL(env) + '/docs', canonicalPath: '/docs', jsonld: DOCS_JSONLD }));
}

// The Diamond Shop: spend gems on platform icons. Icons are bought here or earned; social media
// pictures are never used as platform icons.
async function shopPage(DB, req, env) {
  const me = await viewer(DB, req);
  let owned = {}, equipped = null, pickable = {}, frames = {}, frameOn = null;
  if (me) {
    const p = await getPlayer(DB, me.id);
    await claimEarned(DB, p);
    await claimFrames(DB, p);
    frames = await ownedFrames(DB, me.id);
    frameOn = p.frame || null;
    owned = await ownedIcons(DB, me.id);
    equipped = p.icon || null;
    pickable = canPick(p, owned);
  }
  const card = i => {
    const has = !!owned[i.id], on = equipped === i.id;
    const action = !me ? (i.earn ? `<span class="muted small">${esc(EARN[i.earn])}</span>` : `<a class="btn small" href="/signin?next=%2Fshop">${GEM}${i.price.toLocaleString('en-US')}</a>`)
      : has ? (on ? '<span class="tag">Wearing</span>' : `<button class="btn small" data-equip="${esc(i.id)}">Wear</button>`)
      : i.pick && pickable[i.pick] ? `<button class="btn small" data-pick="${esc(i.id)}">Pick this one</button>`
      : i.price ? `<button class="btn small" data-buy="${esc(i.id)}"${me.gems < i.price ? ' disabled' : ''}>${GEM}${i.price.toLocaleString('en-US')}</button>`
      : `<span class="muted small">${esc(EARN[i.earn])}</span>`;
    return `<div class="icon-card${has ? ' owned' : ''}"><img src="${esc(iconURI(i))}" alt="" width="112" height="112" loading="lazy"><b>${esc(i.name)}</b>${i.earn ? '<span class="muted small">Earned</span>' : ''}${action}</div>`;
  };
  const shop = SHOWN.filter(i => i.price), earned = SHOWN.filter(i => i.earn);
  const preview = me ? me.avatar : iconURI('rookie');
  const frameCard = f => {
    const has = !!frames[f.id];
    const action = has ? (frameOn === f.id ? '<span class="tag">Wearing</span>' : `<button class="btn small" data-wear-frame="${esc(f.id)}">Wear</button>`)
      : f.earn ? `<span class="muted small">${esc(FRAME_EARN[f.earn])}</span>`
      : !me ? `<a class="btn small" href="/signin?next=%2Fshop">${GEM}${f.price.toLocaleString('en-US')}</a>`
      : `<button class="btn small" data-buy-frame="${esc(f.id)}"${me.gems < f.price ? ' disabled' : ''}>${GEM}${f.price.toLocaleString('en-US')}</button>`;
    return `<div class="icon-card${has ? ' owned' : ''}"><span class="av big fr-${esc(f.id)}"><img src="${esc(preview)}" alt=""></span><b>${esc(f.name)}</b>${f.earn ? '<span class="muted small">Earned</span>' : ''}${action}</div>`;
  };
  const body = `<style>.icon-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px;margin:12px 0 28px}.icon-card{display:flex;flex-direction:column;align-items:center;gap:8px;padding:16px 10px;border:1px solid var(--line);border-radius:16px;background:var(--panel);text-align:center}.icon-card.owned{border-color:var(--violet)}.icon-card img{object-fit:contain;filter:drop-shadow(0 4px 10px rgba(0,0,0,.35))}.icon-card .tag{font-size:13px;font-weight:600;color:var(--violet)}.icon-card button[disabled]{opacity:.45;cursor:not-allowed}.icon-card .gem{width:14px;height:14px;vertical-align:-2px;margin-right:4px}</style>
<h1>Diamond Shop</h1><p class="lede">Spend the gems you earn on icons that show next to your name across RookieGamers.${me ? ` You have ${gemCount(me.gems)}.` : ''}</p>
<p class="muted">Earn gems by playing any game (${PLAY_GEMS.amount} gems for every ${PLAY_GEMS.every / 60000} minutes, up to ${PLAY_GEMS.amount * PLAY_GEMS.perDay} a day), linking a social network (${GEMS.link} each, ${GEMS.scenespot} for SceneSpot) and inviting friends (${GEMS.referrer}). Gems have no cash value.</p>
<div id="shopMsg"></div>
<h2>Icons for gems</h2><div class="icon-grid">${shop.map(card).join('')}</div>
<h2>Earned icons</h2><p class="muted">Everyone starts with their letter. These can't be bought: hit the milestone and they're yours. At level 5 you pick one Rookie Gamer, and that pick is for keeps.</p><div class="icon-grid">${earned.map(card).join('')}</div>
<h2 id="frames">Frames</h2><p class="muted">A frame goes around your icon everywhere it shows. Wear one from here or from your <a href="${me ? `/u/${esc(me.id)}#inventory` : '/signin?next=%2Fshop'}">inventory</a>.</p><div class="icon-grid">${FRAMES.map(frameCard).join('')}</div>
<h2>Minted icons</h2><p class="muted">Minted icons arrive with wallets, for players 18 and up. They're not live yet.</p>
${me && equipped ? '<p><button class="btn ghost small" data-equip="">Go back to my letter icon</button></p>' : ''}`;
  const script = me ? `<script>
const msg=t=>{const m=document.getElementById('shopMsg');m.innerHTML='<div class="note err"></div>';m.firstChild.textContent=t};
const post=(u,b)=>fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(async r=>({ok:r.ok,j:await r.json().catch(()=>({}))}));
document.addEventListener('click',async e=>{const f=e.target.closest('[data-buy-frame],[data-wear-frame]');if(f){f.disabled=true;const id=f.dataset.buyFrame||f.dataset.wearFrame;
if(f.dataset.buyFrame){const r=await post('/api/shop/buy',{frame:id});if(!r.ok){f.disabled=false;return msg(r.j.error||'That didn\\'t work.')}}
await post('/api/shop/equip',{frame:id});location.reload();return}
const b=e.target.closest('[data-buy],[data-equip],[data-pick]');if(!b)return;
if(b.dataset.pick!==undefined&&!confirm('Pick this Rookie Gamer? You only get to pick one.'))return;b.disabled=true;
const r=b.dataset.buy!==undefined?await post('/api/shop/buy',{icon:b.dataset.buy}):b.dataset.pick!==undefined?await post('/api/shop/pick',{icon:b.dataset.pick}):await post('/api/shop/equip',{icon:b.dataset.equip});
if(!r.ok){b.disabled=false;return msg(r.j.error||'That didn\'t work.')}
if(b.dataset.buy!==undefined)await post('/api/shop/equip',{icon:b.dataset.buy});location.reload()});
</script>` : '';
  return html(layout({ title: 'Diamond Shop', desc: 'Spend the gems you earn playing RookieGamers games on profile icons.', me, active: '/shop', body, scripts: script, url: siteURL(env) + '/shop', canonicalPath: '/shop' }));
}

function notFound(me, msg = 'Nothing here.') {
  return html(layout({ me, title: 'Not found', robots: 'noindex', body: `<div class="lost"><h1>${esc(msg)}</h1><p class="lede">This page wandered off. Search for a game, or jump to one of these.</p>
<form class="lostq" action="/" method="get" role="search"><input type="search" name="q" placeholder="Search games, creators, tags..." aria-label="Search games"><button class="btn" type="submit">Search</button></form>
<div class="btns"><a class="btn" href="/">Play games</a><a class="btn ghost" href="/studios">Studios</a><a class="btn ghost" href="/hackathons">Hackathons</a><a class="btn ghost" href="/hall-of-fame">Hall of Fame</a><a class="btn ghost" href="/dev">Publish a game</a></div></div>` }), 404);
}

// /about, /creators, /ai, /faq: ordinary static pages, copy and JSON-LD from seo/copy.js.
async function staticPage(DB, req, env, path) {
  const page = NEW_PAGES[path];
  const me = await viewer(DB, req);
  const q = new URL(req.url).searchParams;
  const code = (q.get('code') || '').replace(/[^a-z0-9]/g, '').slice(0, 24);
  const note = path !== '/data-deletion' ? '' : q.has('done') ? '<div class="note ok">Your RookieGamers account and its data were deleted.</div>'
    : code ? `<div class="note ok">Deletion request <code>${esc(code)}</code> is complete: we removed the Facebook link and the profile details it shared.</div>` : '';
  const body = `<article class="doc"><h1>${esc(page.h1)}</h1>${note}${markdown(page.body)}</article>`;
  return html(layout({ titleFull: page.title, desc: page.description, me, active: path, body,
    url: siteURL(env) + path, canonicalPath: path, jsonld: page.jsonld }));
}

export async function page(path, url, env, DB, req, ctx = null) {
  const res = await route(path, url, env, DB, req, ctx);
  // An invite link (?via=<player>) is remembered for 30 days, for visitors who aren't signed in.
  const via = validVia(url.searchParams.get('via'));
  if (res && via && !isBot(req.headers.get('user-agent')) && !await sessionPlayer(DB, req)) res.headers.append('set-cookie', setCookie(req, VIA_COOKIE, via, VIA_DAYS * 86400));
  return res;
}

async function route(path, url, env, DB, req, ctx = null) {
  let m;
  if (path === '/') return home(DB, req, env, ctx);
  if ((m = path.match(/^\/s\/(s[a-f0-9]{12})$/))) return sharePage(DB, req, env, m[1]);
  if ((m = path.match(/^\/play\/([a-z0-9-]{1,32})\/?$/))) return play(DB, req, env, url, m[1], ctx);
  if ((m = path.match(/^\/play\/([a-z0-9-]{1,32})\/popout\/?$/))) return popout(DB, req, env, url, m[1]);
  if ((m = path.match(/^\/studio\/([a-z0-9-]{1,32})\/?$/)) && STUDIO_SLUG_RE.test(m[1])) return studioPage(DB, req, env, m[1], { ctx });
  if (path === '/hall-of-fame') return hallOfFame(DB, req, env);
  if (path === '/studios' || path === '/studios/' || path === '/studio' || path === '/studio/') return studiosPage(DB, req, env, ctx);
  if (path === '/shop') return shopPage(DB, req, env);
  if (path === '/friends' || path === '/friends/') return friendsPage(DB, req, env);
  if ((m = path.match(/^\/u\/(p[a-f0-9]{20})$/))) return profilePage(DB, req, env, m[1]);
  if (path === '/signin') return signinPage(DB, env, await viewer(DB, req), url);
  if (path === '/auth/done') return authDone();
  if (path === '/sdk/connect') return connect(DB, req, env, url);
  if (path === '/sdk/link') return linkPage(DB, req, env, url);
  if (path === '/dev') return devPage(DB, req, env, url, ctx);
  if (path === '/dev/welcome') return devWelcome(DB, req, env, url);
  if (path === '/docs') return docs(DB, req, env);
  if (NEW_PAGES[path]) return staticPage(DB, req, env, path);
  return null;
}

export const notFoundPage = async (DB, req) => notFound(DB ? await viewer(DB, req) : null);
export const SDK_MARKDOWN = SDK_DOCS;
export { levelFor };
