import { now, cleanText, publicPlayer, coverSrc } from './db.js';
import { sessionPlayer } from './auth.js';
import { searchPlayers } from './dev.js';
import { layout, html, esc, viewer } from './pages.js';

// Hackathons (/hackathons, /hackathon/<slug>). An admin sets one up on /admin: a title, a voting
// window and the games entered. Two tracks vote on every entry, 1 to 5 stars, and are tallied
// apart: judges (test players the admin picks, who can leave feedback only admins see) and the
// audience (every other signed-in player). A player must have played an entry before voting on
// it, can change their vote until voting closes, and results go public once it closes.

export const HACK_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]?$/;
const NOTE_MAX = 500;

export async function getHackathon(DB, slug) {
  return DB.prepare('SELECT * FROM hackathons WHERE slug = ?').bind(slug).first();
}

export function phase(h, t = now()) {
  if (h.vote_open && t < h.vote_open) return 'upcoming';
  if (h.vote_close && t >= h.vote_close) return 'closed';
  return 'voting';
}

export async function entries(DB, slug) {
  return (await DB.prepare('SELECT g.*, e.added_at FROM hackathon_entries e JOIN games g ON g.slug = e.game WHERE e.hackathon = ? ORDER BY e.added_at, g.title').bind(slug).all()).results;
}

export async function judges(DB, slug) {
  return (await DB.prepare('SELECT p.* FROM hackathon_judges j JOIN players p ON p.id = j.player_id WHERE j.hackathon = ? ORDER BY j.added_at').bind(slug).all()).results.map(publicPlayer);
}

// Average stars and vote counts per entry and track, ranked: most stars, then most votes.
export async function tally(DB, slug) {
  const rows = (await DB.prepare('SELECT game, track, COUNT(*) AS votes, AVG(stars) AS avg FROM hackathon_votes WHERE hackathon = ? GROUP BY game, track').bind(slug).all()).results;
  const out = { judge: [], audience: [] };
  for (const r of rows) if (out[r.track]) out[r.track].push({ game: r.game, votes: r.votes, avg: Math.round(r.avg * 100) / 100 });
  for (const k of Object.keys(out)) out[k].sort((a, b) => b.avg - a.avg || b.votes - a.votes);
  return out;
}

export async function castVote(DB, pid, slug, body) {
  const h = await getHackathon(DB, slug);
  if (!h || !h.published) return { status: 404, error: 'Unknown hackathon.' };
  const p = phase(h);
  if (p === 'upcoming') return { status: 403, error: 'Voting hasn\'t opened yet.' };
  if (p === 'closed') return { status: 403, error: 'Voting has closed.' };
  const game = String(body.game || '');
  const entered = await DB.prepare('SELECT 1 FROM hackathon_entries WHERE hackathon = ? AND game = ?').bind(slug, game).first();
  if (!entered) return { status: 404, error: 'That game isn\'t in this hackathon.' };
  const stars = Number(body.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { status: 400, error: 'Pick 1 to 5 stars.' };
  const played = await DB.prepare('SELECT 1 FROM plays WHERE player_id = ? AND game = ? LIMIT 1').bind(pid, game).first();
  if (!played) return { status: 403, error: 'Play it first, then vote.', play: true };
  const judge = !!await DB.prepare('SELECT 1 FROM hackathon_judges WHERE hackathon = ? AND player_id = ?').bind(slug, pid).first();
  const track = judge ? 'judge' : 'audience';
  const note = judge ? String(body.note ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, NOTE_MAX) : '';
  await DB.prepare(`INSERT INTO hackathon_votes (hackathon, game, player_id, track, stars, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (hackathon, game, player_id) DO UPDATE SET track = excluded.track, stars = excluded.stars, note = excluded.note, at = excluded.at`)
    .bind(slug, game, pid, track, stars, note, now()).run();
  return { status: 200, ok: true, track, stars };
}

/* ---------- admin API (/api/admin/hackathons, behind the admin check in worker.js) ---------- */

const toTime = v => { if (v === null || v === '' || v === undefined) return null; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined; };

export async function hackathonAdmin(req, DB, url) {
  const parts = url.pathname.replace(/^\/api\/admin\/hackathons\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method;
  const body = method === 'GET' || method === 'DELETE' ? {} : await req.json().catch(() => ({}));
  const r = await adminRoute(DB, method, parts, body, url);
  const { status = 200, ...rest } = r;
  return new Response(JSON.stringify(rest), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

async function adminRoute(DB, method, [slug, sub, id], b, url) {
  if (!slug) {
    if (method === 'GET') return { hackathons: (await DB.prepare('SELECT * FROM hackathons ORDER BY created_at DESC').all()).results };
    if (method === 'POST') return saveHackathon(DB, b);
    return { status: 405, error: 'Not allowed.' };
  }
  if (slug === 'players' && method === 'GET') return { players: await searchPlayers(DB, url.searchParams.get('q')) };
  const h = await getHackathon(DB, slug);
  if (!h) return { status: 404, error: 'Unknown hackathon.' };
  if (!sub) {
    if (method === 'GET') return { hackathon: h, entries: (await entries(DB, slug)).map(g => g.slug), judges: await judges(DB, slug), tally: await tally(DB, slug) };
    if (method === 'DELETE') {
      await DB.batch(['hackathon_votes', 'hackathon_judges', 'hackathon_entries'].map(t => DB.prepare(`DELETE FROM ${t} WHERE hackathon = ?`).bind(slug)).concat(DB.prepare('DELETE FROM hackathons WHERE slug = ?').bind(slug)));
      return { ok: true };
    }
  }
  if (sub === 'entries' && method === 'POST') {
    const want = [...new Set((Array.isArray(b.games) ? b.games : []).map(String))].slice(0, 200);
    const known = want.length ? (await DB.prepare(`SELECT slug FROM games WHERE slug IN (${want.map(() => '?').join(',')})`).bind(...want).all()).results.map(r => r.slug) : [];
    const t = now();
    const keep = new Set(known);
    const had = (await DB.prepare('SELECT game FROM hackathon_entries WHERE hackathon = ?').bind(slug).all()).results.map(r => r.game);
    const stmts = had.filter(g => !keep.has(g)).map(g => DB.prepare('DELETE FROM hackathon_entries WHERE hackathon = ? AND game = ?').bind(slug, g))
      .concat(known.filter(g => !had.includes(g)).map(g => DB.prepare('INSERT INTO hackathon_entries (hackathon, game, added_at) VALUES (?, ?, ?)').bind(slug, g, t)));
    if (stmts.length) await DB.batch(stmts);
    return { ok: true, entries: known };
  }
  if (sub === 'judges' && method === 'POST') {
    const pid = String(b.player || '');
    if (!await DB.prepare('SELECT 1 FROM players WHERE id = ?').bind(pid).first()) return { status: 404, error: 'Unknown player.' };
    await DB.prepare('INSERT OR IGNORE INTO hackathon_judges (hackathon, player_id, added_at) VALUES (?, ?, ?)').bind(slug, pid, now()).run();
    // Votes they already cast as audience now count as judge votes.
    await DB.prepare("UPDATE hackathon_votes SET track = 'judge' WHERE hackathon = ? AND player_id = ?").bind(slug, pid).run();
    return { ok: true };
  }
  if (sub === 'judges' && id && method === 'DELETE') {
    await DB.prepare('DELETE FROM hackathon_judges WHERE hackathon = ? AND player_id = ?').bind(slug, id).run();
    await DB.prepare("UPDATE hackathon_votes SET track = 'audience', note = '' WHERE hackathon = ? AND player_id = ?").bind(slug, id).run();
    return { ok: true };
  }
  return { status: 404, error: 'Not found.' };
}

async function saveHackathon(DB, b) {
  const slug = String(b.slug || '').toLowerCase();
  if (!HACK_SLUG_RE.test(slug)) return { status: 400, error: 'Link name: lowercase letters, numbers and dashes, up to 32.' };
  const title = cleanText(b.title, 80);
  if (!title) return { status: 400, error: 'Give it a title.' };
  const open = toTime(b.voteOpen), close = toTime(b.voteClose);
  if (open === undefined || close === undefined) return { status: 400, error: 'Pick valid voting dates.' };
  if (open && close && close <= open) return { status: 400, error: 'Voting has to close after it opens.' };
  const blurb = String(b.blurb ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 2000);
  const prize = cleanText(b.prize, 200);
  const t = now();
  await DB.prepare(`INSERT INTO hackathons (slug, title, blurb, prize, vote_open, vote_close, published, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (slug) DO UPDATE SET title = excluded.title, blurb = excluded.blurb, prize = excluded.prize, vote_open = excluded.vote_open, vote_close = excluded.vote_close, published = excluded.published`)
    .bind(slug, title, blurb, prize, open, close, b.published ? 1 : 0, t).run();
  return { ok: true, slug };
}

/* ---------- pages ---------- */

const CSS = `<style>
.hk-list{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(280px,1fr))}.hk-list a{text-decoration:none;color:inherit}
.hk-st{display:inline-block;font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;background:var(--panel2)}.hk-voting{background:rgba(61,220,151,.15);color:#a8f0cf}.hk-upcoming{background:rgba(245,184,46,.18);color:#ffe08a}
.hk-grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));margin:12px 0 28px}
.hk-e{display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);border-radius:var(--r);overflow:hidden}
.hk-e .art{aspect-ratio:16/9;display:grid;place-items:center;font-size:30px;font-weight:800;background-size:cover;background-position:center}
.hk-e .body{padding:12px 14px 14px;display:flex;flex-direction:column;gap:8px;flex:1}.hk-e h3{margin:0;font-size:17px}.hk-e p{margin:0;color:var(--dim);font-size:14px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.stars{display:flex;gap:2px}.stars button{background:none;border:0;padding:2px;font-size:24px;line-height:1;color:#4a4366;cursor:pointer}.stars button.on{color:#f5b82e}.stars[aria-disabled=true] button{cursor:default}
.hk-e textarea{background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:8px 10px;color:var(--text);font:14px system-ui,sans-serif;resize:vertical}
.hk-res{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}.hk-res ol{margin:0;padding-left:22px}.hk-res li{margin:6px 0}
.hk-msg{font-size:13px;min-height:1em}
</style>`;

const art = g => { const c = coverSrc(g), color = /^#[0-9a-f]{6}$/i.test(g.color || '') ? g.color : '#8f6bff';
  return `<div class="art" style="background:${c ? `url('${esc(c)}') center/cover,` : ''}linear-gradient(135deg,${color},#191626)">${c ? '' : esc((g.title || '?').charAt(0).toUpperCase())}</div>`; };
// Times print in UTC on the server, then the page script rewrites them in the player's own time zone.
const when = t => t ? `<time data-t="${t}">${esc(new Date(t).toUTCString().replace(':00 GMT', ' UTC'))}</time>` : '';
const LOCAL_TIMES = `document.querySelectorAll('time[data-t]').forEach(e=>e.textContent=new Date(+e.dataset.t).toLocaleString([], {dateStyle:'medium',timeStyle:'short'}));`;
const STATUS = h => { const p = phase(h);
  return p === 'upcoming' ? `<span class="hk-st hk-upcoming">Voting opens ${when(h.vote_open)}</span>`
    : p === 'voting' ? `<span class="hk-st hk-voting">Voting open${h.vote_close ? ` until ${when(h.vote_close)}` : ''}</span>`
    : `<span class="hk-st">Voting closed ${when(h.vote_close)}</span>`; };

export async function hackathonsPage(DB, req) {
  const me = await viewer(DB, req);
  const list = (await DB.prepare('SELECT h.*, (SELECT COUNT(*) FROM hackathon_entries e WHERE e.hackathon = h.slug) AS n FROM hackathons h WHERE h.published = 1 ORDER BY COALESCE(h.vote_close, h.created_at) DESC').all()).results;
  const body = `${CSS}<h1>Hackathons</h1><p class="lede">Games made for RookieGamers hackathons. Play the entries and vote: judges and the audience each crown their own winners.</p>
${list.length ? `<div class="hk-list">${list.map(h => `<a class="panel" href="/hackathon/${esc(h.slug)}"><h3>${esc(h.title)}</h3><p class="muted">${h.n} ${h.n === 1 ? 'entry' : 'entries'}${h.prize ? ` · ${esc(h.prize)}` : ''}</p>${STATUS(h)}</a>`).join('')}</div>` : '<p class="muted">No hackathons yet. Check back soon.</p>'}`;
  return html(layout({ title: 'Hackathons', desc: 'RookieGamers hackathons: play the entries and vote for your favorites.', me, active: '/hackathons', body, canonicalPath: '/hackathons', scripts: `<script>${LOCAL_TIMES}</script>` }));
}

export async function hackathonPage(DB, req, slug, isAdmin) {
  const h = await getHackathon(DB, slug);
  const me = await viewer(DB, req);
  if (!h || (!h.published && !(me && isAdmin(me.id)))) return null;
  const p = phase(h);
  const [games, jury, t] = await Promise.all([entries(DB, slug), judges(DB, slug), tally(DB, slug)]);
  const amJudge = !!me && jury.some(j => j.id === me.id);
  const mine = me ? Object.fromEntries((await DB.prepare('SELECT game, stars, note FROM hackathon_votes WHERE hackathon = ? AND player_id = ?').bind(slug, me.id).all()).results.map(r => [r.game, r])) : {};
  const played = me && games.length ? new Set((await DB.prepare(`SELECT DISTINCT game FROM plays WHERE player_id = ? AND game IN (${games.map(() => '?').join(',')})`).bind(me.id, ...games.map(g => g.slug)).all()).results.map(r => r.game)) : new Set();
  const count = (track, g) => (t[track].find(r => r.game === g) || { votes: 0 }).votes;
  const title = Object.fromEntries(games.map(g => [g.slug, g.title]));
  const canVote = p === 'voting';
  const entry = g => {
    const v = mine[g.slug];
    const stars = [1, 2, 3, 4, 5].map(n => `<button type="button" data-s="${n}" aria-label="${n} star${n > 1 ? 's' : ''}"${v && v.stars >= n ? ' class="on"' : ''}${canVote ? '' : ' disabled'}>★</button>`).join('');
    const hint = !canVote ? (v ? `Your vote: ${v.stars} of 5.` : '') : !me ? `<a href="/signin?next=${encodeURIComponent('/hackathon/' + slug)}">Sign in</a> to vote.` : !played.has(g.slug) ? 'Play it first, then vote.' : v ? `Your vote: ${v.stars} of 5. You can change it until voting closes.` : 'Tap the stars to vote.';
    return `<div class="hk-e" data-game="${esc(g.slug)}">${art(g)}<div class="body"><h3>${esc(g.title)}</h3><p>${esc(g.blurb)}</p><span class="muted small">by ${esc(g.developer)} · ${count('judge', g.slug)} judge, ${count('audience', g.slug)} audience votes</span>
<a class="btn small" href="/play/${esc(g.slug)}" target="_blank" rel="noopener">Play</a>
<div class="stars" role="group" aria-label="Your vote for ${esc(g.title)}"${canVote && me ? '' : ' aria-disabled="true"'}>${stars}</div>
${amJudge && canVote ? `<textarea rows="2" maxlength="${NOTE_MAX}" placeholder="Feedback for the organizers (only admins see it)" aria-label="Feedback">${esc(v?.note || '')}</textarea>` : ''}
<span class="hk-msg muted">${hint}</span></div></div>`;
  };
  const board = (track, label) => `<div class="panel"><h3>${label}</h3>${t[track].length ? `<ol>${t[track].map(r => `<li><a href="/play/${esc(r.game)}">${esc(title[r.game] || r.game)}</a> <span class="muted">${r.avg.toFixed(2)} ★ · ${r.votes} vote${r.votes === 1 ? '' : 's'}</span></li>`).join('')}</ol>` : '<p class="muted">No votes.</p>'}</div>`;
  const body = `${CSS}<p><a href="/hackathons">All hackathons</a></p><h1>${esc(h.title)}</h1>${h.published ? '' : '<div class="note err">Not published: only admins can see this page.</div>'}
<p>${STATUS(h)}${h.prize ? ` <span class="muted">Prize: ${esc(h.prize)}</span>` : ''}</p>
${h.blurb ? `<p class="lede" style="white-space:pre-line">${esc(h.blurb)}</p>` : ''}
${amJudge ? '<div class="note ok">You\'re a judge for this hackathon. Your votes count on the judges\' board, and you can leave feedback for the organizers.</div>' : ''}
<p class="muted">Two boards: judges (test players picked by RookieGamers) and the audience (everyone else). Play an entry before you vote on it, 1 to 5 stars. ${p === 'closed' ? '' : 'Results show here when voting closes.'}</p>
${p === 'closed' ? `<h2>Results</h2><div class="hk-res">${board('judge', 'Judges\' pick')}${board('audience', 'Audience pick')}</div>` : ''}
<h2>Entries</h2>${games.length ? `<div class="hk-grid">${games.map(entry).join('')}</div>` : '<p class="muted">No entries yet.</p>'}
${jury.length ? `<h2>Judges</h2><div class="steam">${jury.map(j => `<a class="smem" href="/u/${esc(j.id)}"><span class="av"><img src="${esc(j.avatar)}" alt=""></span><b>${esc(j.name)}</b><small>Level ${j.level}</small></a>`).join('')}</div>` : ''}`;
  const script = `<script>${LOCAL_TIMES}
${canVote && me ? `document.querySelectorAll('.hk-e').forEach(e=>{const g=e.dataset.game,msg=e.querySelector('.hk-msg'),note=e.querySelector('textarea'),bs=[...e.querySelectorAll('.stars button')];let cur=bs.filter(b=>b.classList.contains('on')).length;
 const send=async n=>{msg.textContent='Saving...';try{const r=await fetch('/api/hackathons/${esc(slug)}/vote',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({game:g,stars:n,note:note?note.value:''})});const j=await r.json().catch(()=>({}));
  if(!r.ok){msg.textContent=j.error||'Could not save.';return}cur=n;bs.forEach(b=>b.classList.toggle('on',+b.dataset.s<=n));msg.textContent='Your vote: '+n+' of 5. You can change it until voting closes.'}catch(err){msg.textContent='Could not save. Try again.'}};
 bs.forEach(b=>b.onclick=()=>send(+b.dataset.s));if(note)note.onchange=()=>{if(cur)send(cur)};});` : ''}</script>`;
  return html(layout({ title: h.title, desc: cleanText(h.blurb, 160) || `Play the ${h.title} entries on RookieGamers and vote.`, me, active: '/hackathons', body, canonicalPath: '/hackathon/' + slug, robots: h.published ? undefined : 'noindex', scripts: script }));
}

export async function hackathonVoteApi(req, DB, slug) {
  const res = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  if (req.method !== 'POST') return res({ error: 'Not allowed.' }, 405);
  // Browsers only send JSON cross-site after a CORS preflight we never grant, so this blocks CSRF.
  if (!(req.headers.get('content-type') || '').includes('application/json')) return res({ error: 'Send JSON.' }, 415);
  const pid = await sessionPlayer(DB, req);
  if (!pid) return res({ error: 'Sign in first.', signin: true }, 401);
  const { status, ...r } = await castVote(DB, pid, slug, await req.json().catch(() => ({})));
  return res(r, status);
}

/* ---------- admin section on /admin ---------- */

const hackForm = (h, games, chosen, jury, t, title) => {
  const tr = (track, label) => `<p class="small"><b>${label}:</b> ${t[track].length ? t[track].map(r => `${esc(title[r.game] || r.game)} ${r.avg.toFixed(2)}★ (${r.votes})`).join(' · ') : 'no votes yet'}</p>`;
  const isNew = !h;
  h = h || {};
  return `<details class="panel adm hk-form"${isNew ? ' open' : ''} data-hk="${esc(h.slug || '')}"><summary><b>${isNew ? 'New hackathon' : esc(h.title)}</b>${isNew ? '' : ` <span class="muted">/hackathon/${esc(h.slug)}</span> ${h.published ? `<span class="st st-live">${phase(h) === 'voting' ? 'Voting' : phase(h) === 'closed' ? 'Closed' : 'Upcoming'}</span>` : '<span class="st">Not published</span>'}`}</summary>
<form class="form gf">
<label>Title<input name="title" required maxlength="80" value="${esc(h.title || '')}" placeholder="Like Winter Jam 2026"></label>
${isNew ? '<label>Link name (rookiegamers.com/hackathon/...)<input name="slug" required pattern="[a-z0-9][a-z0-9-]{0,30}[a-z0-9]?" placeholder="winter-jam-2026"></label>' : ''}
<label>About (theme, rules)<textarea name="blurb" rows="4" maxlength="2000">${esc(h.blurb || '')}</textarea></label>
<label>Prize (optional)<input name="prize" maxlength="200" value="${esc(h.prize || '')}"></label>
<div class="acts"><label>Voting opens<input type="datetime-local" name="voteOpen" data-ms="${h.vote_open || ''}"></label><label>Voting closes<input type="datetime-local" name="voteClose" data-ms="${h.vote_close || ''}"></label></div>
<label class="chk"><input type="checkbox" name="published"${h.published ? ' checked' : ''}> Published (shows on /hackathons)</label>
${isNew ? '' : `<fieldset class="box"><legend>Entries</legend><p class="muted">Tick the games in this hackathon. Players can only open games that are live.</p>
<div class="hk-games">${games.map(g => `<label class="chk"><input type="checkbox" value="${esc(g.slug)}"${chosen.has(g.slug) ? ' checked' : ''}> ${esc(g.title)}${g.live ? '' : ' <span class="muted">(not live)</span>'}</label>`).join('')}</div></fieldset>`}
<div class="acts"><button class="btn" type="submit">${isNew ? 'Make hackathon' : 'Save'}</button>${isNew ? '' : `<a class="btn ghost" href="/hackathon/${esc(h.slug)}" target="_blank">View</a><button class="btn ghost" type="button" data-del>Delete</button>`}<span class="msg"></span></div>
</form>
${isNew ? '' : `<div class="team gf"><h3>Judges (test players)</h3><p class="muted">Their votes go on the judges' board, and they can leave feedback. Everyone else who votes is the audience. Changes here save right away.</p>
${jury.length ? jury.map(j => `<div class="mem"><img src="${esc(j.avatar)}" alt=""><a href="/u/${esc(j.id)}" target="_blank">${esc(j.name)}</a><button class="btn ghost small" type="button" data-out="${esc(j.id)}">Remove</button></div>`).join('') : '<p class="muted">No judges yet.</p>'}
<div class="acts"><input data-q placeholder="Find a player by name, or paste their profile link" aria-label="Find a player"></div><div class="found acts"></div><span class="tmsg"></span>
<h3>Votes so far</h3>${tr('judge', 'Judges')}${tr('audience', 'Audience')}
${t.notes.length ? `<h3>Judge feedback</h3>${t.notes.map(n => `<p class="small"><b>${esc(n.name)}</b> on ${esc(title[n.game] || n.game)} (${n.stars}★): ${esc(n.note)}</p>`).join('')}` : ''}</div>`}
</details>`;
};

export async function adminHackathonsSection(DB, games) {
  const list = (await DB.prepare('SELECT * FROM hackathons ORDER BY created_at DESC').all()).results;
  const title = Object.fromEntries(games.map(g => [g.slug, g.title]));
  const forms = await Promise.all(list.map(async h => {
    const [ents, jury, t, notes] = await Promise.all([entries(DB, h.slug), judges(DB, h.slug), tally(DB, h.slug),
      DB.prepare("SELECT v.game, v.stars, v.note, p.name FROM hackathon_votes v JOIN players p ON p.id = v.player_id WHERE v.hackathon = ? AND v.track = 'judge' AND v.note != '' ORDER BY v.at DESC LIMIT 100").bind(h.slug).all().then(r => r.results)]);
    t.notes = notes;
    return hackForm(h, games, new Set(ents.map(g => g.slug)), jury, t, title);
  }));
  return `<style>.hk-form input[type=datetime-local]{background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:10px 12px;color:var(--text);font:15px system-ui,sans-serif;color-scheme:dark}.hk-games{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:4px 12px;width:100%}</style><h2>Hackathons</h2><p class="muted">Set up a hackathon, tick its games and pick judges. Judges and the audience vote separately; results go public on <a href="/hackathons" target="_blank">/hackathons</a> when voting closes.</p>
${forms.join('')}${hackForm(null, games, new Set(), [], { judge: [], audience: [], notes: [] }, title)}`;
}

// Needs helpersJS (api, say) first. Dates are typed in the admin's own time zone.
export const HACK_ADMIN_JS = `document.querySelectorAll('.hk-form').forEach(d=>{const slug=d.dataset.hk,f=d.querySelector('form'),msg=f.querySelector('.msg');
 const pad=n=>String(n).padStart(2,'0'),loc=ms=>{const t=new Date(+ms);return t.getFullYear()+'-'+pad(t.getMonth()+1)+'-'+pad(t.getDate())+'T'+pad(t.getHours())+':'+pad(t.getMinutes())};
 f.querySelectorAll('[data-ms]').forEach(i=>{if(i.dataset.ms)i.value=loc(i.dataset.ms)});
 const ms=v=>v?new Date(v).getTime():null;
 f.onsubmit=async e=>{e.preventDefault();const x=new FormData(f);say(msg,'Saving...');try{
  const s=slug||x.get('slug');await api('POST','/hackathons',{slug:s,title:x.get('title'),blurb:x.get('blurb'),prize:x.get('prize'),voteOpen:ms(x.get('voteOpen')),voteClose:ms(x.get('voteClose')),published:!!x.get('published')});
  if(slug)await api('POST','/hackathons/'+slug+'/entries',{games:[...f.querySelectorAll('.hk-games input:checked')].map(i=>i.value)});
  location.reload()}catch(err){say(msg,err.message,1)}};
 if(!slug)return;
 f.querySelector('[data-del]').onclick=async()=>{if(!confirm('Delete this hackathon and all its votes?'))return;try{await api('DELETE','/hackathons/'+slug);location.reload()}catch(err){say(msg,err.message,1)}};
 const tm=d.querySelector('.team'),tmsg=tm.querySelector('.tmsg'),q=tm.querySelector('[data-q]'),found=tm.querySelector('.found');
 tm.querySelectorAll('[data-out]').forEach(b=>b.onclick=async()=>{try{await api('DELETE','/hackathons/'+slug+'/judges/'+b.dataset.out);location.reload()}catch(err){say(tmsg,err.message,1)}});
 let t;q.oninput=()=>{clearTimeout(t);t=setTimeout(async()=>{found.innerHTML='';if(q.value.trim().length<2)return;try{const r=await api('GET','/hackathons/players?q='+encodeURIComponent(q.value.trim()));
  if(!r.players.length){found.textContent='No players found.';return}
  for(const p of r.players){const b=document.createElement('button');b.type='button';b.className='btn ghost small';b.innerHTML='<img alt="">';b.querySelector('img').src=p.avatar;b.append(p.name+' (Lv '+p.level+')');
   b.onclick=async()=>{say(tmsg,'Adding...');try{await api('POST','/hackathons/'+slug+'/judges',{player:p.id});location.reload()}catch(err){say(tmsg,err.message,1)}};found.append(b)}}catch(err){say(tmsg,err.message,1)}},250)};
});`;
