import { now, cleanText, publicPlayer, coverSrc } from './db.js';
import { sessionPlayer } from './auth.js';
import { searchPlayers } from './dev.js';
import { grantGems } from './growth.js';
import { esc } from './pages.js';

// Hackathons (/hackathons, /hackathon/<slug>). An admin sets one up on /admin: a title, a voting
// window and the games entered. Two tracks vote on every entry, 1 to 5 stars, and are tallied
// apart: judges (test players the admin picks) and the audience (every other signed-in player).
// Any voter can add a short comment for the developer, shown on the entry. A player must have played an entry before voting on
// it, can change their vote until voting closes, and results go public once it closes.

export const HACK_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]?$/;
export const NOTE_MAX = 280;

export async function getHackathon(DB, slug) {
  return DB.prepare('SELECT * FROM hackathons WHERE slug = ?').bind(slug).first();
}

// Developers can enter games until submit_close (or, with none set, until voting closes).
export const submissionsOpen = (h, t = now()) => phase(h, t) !== 'closed' && !(h.submit_close && t >= h.submit_close);

export function phase(h, t = now()) {
  if (h.vote_open && t < h.vote_open) return 'upcoming';
  if (h.vote_close && t >= h.vote_close) return 'closed';
  return 'voting';
}

export async function entries(DB, slug) {
  return (await DB.prepare("SELECT g.*, e.added_at, e.place FROM hackathon_entries e JOIN games g ON g.slug = e.game WHERE e.hackathon = ? AND e.status = 'approved' ORDER BY e.added_at, g.title").bind(slug).all()).results;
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

// Playtesters earn gems: 20 for the first vote on each entry, 10 more for real feedback (20+
// characters), never for their own games, and at most 100 a day from hackathons.
export const TEST_GEMS = { vote: 20, note: 10, day: 100 };
async function testGems(DB, pid, slug, game, note) {
  const g = await DB.prepare('SELECT owner_id FROM games WHERE slug = ?').bind(game).first();
  if (!g || g.owner_id === pid) return 0;
  const since = now() - 86400e3;
  const today = (await DB.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM gems WHERE player_id = ? AND reason IN ('hack_vote', 'hack_note') AND at > ?").bind(pid, since).first()).n;
  let got = 0, room = TEST_GEMS.day - today;
  const ref = `${slug}/${game}`;
  if (room >= TEST_GEMS.vote && await grantGems(DB, pid, TEST_GEMS.vote, 'hack_vote', ref)) { got += TEST_GEMS.vote; room -= TEST_GEMS.vote; }
  if (note.length >= 20 && room >= TEST_GEMS.note && await grantGems(DB, pid, TEST_GEMS.note, 'hack_note', ref)) got += TEST_GEMS.note;
  return got;
}

export async function castVote(DB, pid, slug, body) {
  const h = await getHackathon(DB, slug);
  if (!h || !h.published) return { status: 404, error: 'Unknown hackathon.' };
  const p = phase(h);
  if (p === 'upcoming') return { status: 403, error: 'Voting hasn\'t opened yet.' };
  if (p === 'closed') return { status: 403, error: 'Voting has closed.' };
  const game = String(body.game || '');
  const entered = await DB.prepare("SELECT 1 FROM hackathon_entries WHERE hackathon = ? AND game = ? AND status = 'approved'").bind(slug, game).first();
  if (!entered) return { status: 404, error: 'That game isn\'t in this hackathon.' };
  const stars = Number(body.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { status: 400, error: 'Pick 1 to 5 stars.' };
  const played = await DB.prepare('SELECT 1 FROM plays WHERE player_id = ? AND game = ? LIMIT 1').bind(pid, game).first();
  if (!played) return { status: 403, error: 'Play it first, then vote.', play: true };
  const judge = !!await DB.prepare('SELECT 1 FROM hackathon_judges WHERE hackathon = ? AND player_id = ?').bind(slug, pid).first();
  const track = judge ? 'judge' : 'audience';
  const note = String(body.note ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, NOTE_MAX);
  await DB.prepare(`INSERT INTO hackathon_votes (hackathon, game, player_id, track, stars, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (hackathon, game, player_id) DO UPDATE SET track = excluded.track, stars = excluded.stars, note = excluded.note, at = excluded.at`)
    .bind(slug, game, pid, track, stars, note, now()).run();
  const gems = await testGems(DB, pid, slug, game, note);
  return { status: 200, ok: true, track, stars, gems };
}

/* ---------- the vote box (hackathon page and the entry's play page) ---------- */

// One vote per player per entry. Pick stars, add a comment, press Submit; the box then folds to
// "Your vote" with an Edit button. btn is the page's button class.
export function voteBox(e, h, me, { open, hint, btn = 'b lime sm' }) {
  if (!open || !me) return `<div class="vbx"><p class="vhint">${hint}</p></div>`;
  const m = e.mine, st = n => '★'.repeat(n) + '☆'.repeat(5 - n);
  return `<div class="vbx" data-hk="${esc(h.slug)}" data-game="${esc(e.slug)}"${m ? ` data-cur="${m.stars}"` : ''}>
<div class="vdone"${m ? '' : ' hidden'}><span class="vok">✓ Your vote</span><span class="vst">${m ? st(m.stars) : ''}</span><q class="vq"${m && m.note ? '' : ' hidden'}>${esc(m?.note || '')}</q><button type="button" class="vedit" data-edit>Edit</button><span class="vgem" hidden></span></div>
<div class="vform"${m ? ' hidden' : ''}><div class="stars" role="group" aria-label="Your vote for ${esc(e.title)}">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-s="${n}" aria-label="${n} star${n > 1 ? 's' : ''}"${m && m.stars >= n ? ' class="on"' : ''}>★</button>`).join('')}</div>
<textarea rows="2" maxlength="${NOTE_MAX}" placeholder="Tell the developer what worked and what broke (20+ characters earns 10 more gems)" aria-label="Comment">${esc(m?.note || '')}</textarea>
<div class="vrow"><button class="${btn}" type="button" data-send${m ? '' : ' disabled'}>${m ? 'Update vote' : 'Submit vote'}</button><span class="vhint">${m ? 'Change your stars or comment, then update.' : `Play it, pick your stars, then submit. Earn ${TEST_GEMS.vote} gems for testing.`}</span></div></div></div>`;
}

// On /play/<slug> for a hackathon entry: which hackathon, its votes, back to the hackathon, and
// the vote box right under the game.
export async function playHackPanel(DB, game, me) {
  const rows = (await DB.prepare("SELECT h.* FROM hackathon_entries e JOIN hackathons h ON h.slug = e.hackathon WHERE e.game = ? AND e.status = 'approved' AND h.published = 1 ORDER BY h.vote_close DESC").bind(game.slug).all()).results;
  if (!rows.length) return '';
  const out = [];
  for (const h of rows) {
    const p = phase(h);
    const [v, mine] = await Promise.all([
      DB.prepare('SELECT COUNT(*) AS n, AVG(stars) AS avg FROM hackathon_votes WHERE hackathon = ? AND game = ?').bind(h.slug, game.slug).first(),
      me ? DB.prepare('SELECT stars, note FROM hackathon_votes WHERE hackathon = ? AND game = ? AND player_id = ?').bind(h.slug, game.slug, me.id).first() : null]);
    const e = { slug: game.slug, title: game.title, mine };
    const hint = p === 'upcoming' ? 'Voting opens soon. Play it now.' : p === 'closed' ? 'Voting has closed.' : `<a href="/signin?next=${encodeURIComponent('/play/' + game.slug)}">Sign in</a> to vote and earn ${TEST_GEMS.vote} gems.`;
    out.push(`<div class="panel hkp"><div class="hkph"><span class="hkpt">🏆 Hackathon entry in <a href="/hackathon/${esc(h.slug)}">${esc(h.title)}</a></span><span class="hkps">${v.n} ${v.n === 1 ? 'vote' : 'votes'}${v.avg ? ` · ${Number(v.avg).toFixed(1)}★` : ''}</span><a class="btn ghost small" href="/hackathon/${esc(h.slug)}#e-${esc(game.slug)}">Back to the hackathon</a></div>
${p === 'voting' && me && game.owner_id === me.id ? '<p class="vhint">This is your entry. Share it to get votes from the hackathon page.</p>' : voteBox(e, h, me, { open: p === 'voting' && game.owner_id !== me?.id, hint, btn: 'btn small' })}</div>`);
  }
  return VOTE_CSS + `<style>.hkp{margin:12px 0;border:1.5px solid var(--good)}.hkph{display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap}.hkpt{font-weight:800;flex:1 1 auto}.hkpt a{color:var(--good)}.hkps{color:var(--dim);font-size:14px}</style>` + out.join('') + VOTE_JS;
}

export const VOTE_CSS = `<style>
.vbx [hidden]{display:none!important}
.vbx{grid-column:1/-1;border-top:1px solid var(--line);padding-top:10px;margin-top:4px}
.vbx .stars{display:flex;gap:2px}.vbx .stars button{background:none;border:0;padding:0 2px;font-size:30px;line-height:1;color:#3c3c3c;cursor:pointer}
.vbx .stars button.on{color:var(--gold,#f5b82e)}
.vform{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px}
.vform textarea{flex:1 1 260px;min-height:40px;background:var(--panel2);border:1px solid var(--line2,var(--line));border-radius:8px;padding:8px 10px;color:inherit;font:13.5px inherit;resize:vertical}
.vrow{display:flex;align-items:center;gap:10px;flex-basis:100%;flex-wrap:wrap}
.vhint{margin:0;font-size:13px;color:var(--muted,var(--dim))}.vhint a{color:var(--lime,var(--good));text-decoration:underline}
.vdone{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap}
.vok{font-weight:800;color:var(--lime,var(--good))}.vst{color:var(--gold,#f5b82e);font-size:20px;letter-spacing:1px}
.vq{font-style:italic;color:var(--muted,var(--dim));font-size:13.5px;flex:1 1 200px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vedit{background:none;border:1px solid var(--line2,var(--line));color:inherit;border-radius:8px;padding:3px 10px;font-size:13px;cursor:pointer}
.vgem{font-weight:800;color:var(--lime,var(--good));animation:vpop .6s ease-out}
@keyframes vpop{0%{transform:scale(.6);opacity:0}60%{transform:scale(1.25);opacity:1}100%{transform:scale(1)}}
</style>`;

export const VOTE_JS = `<script>document.querySelectorAll('.vbx[data-game]').forEach(x=>{const q=s=>x.querySelector(s),bs=[...x.querySelectorAll('.stars button')],send=q('[data-send]'),hint=q('.vform .vhint'),note=q('textarea');let cur=+(x.dataset.cur||0);
 const st=n=>'★'.repeat(n)+'☆'.repeat(5-n),show=done=>{q('.vdone').hidden=!done;q('.vform').hidden=done};
 bs.forEach(b=>b.onclick=()=>{cur=+b.dataset.s;bs.forEach(o=>o.classList.toggle('on',+o.dataset.s<=cur));send.disabled=false});
 q('[data-edit]').onclick=()=>show(false);
 send.onclick=async()=>{if(!cur)return;send.disabled=true;hint.textContent='Sending...';try{const r=await fetch('/api/hackathons/'+x.dataset.hk+'/vote',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({game:x.dataset.game,stars:cur,note:note.value})});const j=await r.json().catch(()=>({}));
  if(!r.ok){hint.textContent=j.play?'Play the game for a bit first, then vote.':(j.error||'Could not save.');send.disabled=false;return}
  q('.vst').textContent=st(cur);const v=q('.vq');v.textContent=note.value.trim();v.hidden=!note.value.trim();const g=q('.vgem');g.hidden=!j.gems;if(j.gems)g.textContent='+'+j.gems+' gems!';
  send.textContent='Update vote';send.disabled=false;hint.textContent='Change your stars or comment, then update.';show(true)}catch(err){hint.textContent='Could not save. Try again.';send.disabled=false}}});</script>`;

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
  if (sub === 'entries' && !id && method === 'POST') {
    const want = [...new Set((Array.isArray(b.games) ? b.games : []).map(String))].slice(0, 200);
    const known = want.length ? (await DB.prepare(`SELECT slug FROM games WHERE slug IN (${want.map(() => '?').join(',')})`).bind(...want).all()).results.map(r => r.slug) : [];
    const t = now();
    const keep = new Set(known);
    const rows = (await DB.prepare('SELECT game, status FROM hackathon_entries WHERE hackathon = ?').bind(slug).all()).results;
    const had = rows.filter(r => r.status === 'approved').map(r => r.game), waiting = rows.filter(r => r.status !== 'approved').map(r => r.game);
    // Unticking removes an entry; ticking a game that was waiting for approval approves it.
    const stmts = had.filter(g => !keep.has(g)).map(g => DB.prepare('DELETE FROM hackathon_entries WHERE hackathon = ? AND game = ?').bind(slug, g))
      .concat(known.filter(g => waiting.includes(g)).map(g => DB.prepare("UPDATE hackathon_entries SET status = 'approved', added_at = ? WHERE hackathon = ? AND game = ?").bind(t, slug, g)))
      .concat(known.filter(g => !had.includes(g) && !waiting.includes(g)).map(g => DB.prepare('INSERT INTO hackathon_entries (hackathon, game, added_at) VALUES (?, ?, ?)').bind(slug, g, t)));
    if (stmts.length) await DB.batch(stmts);
    return { ok: true, entries: known };
  }
  // A hackathon a player proposed: approve (it goes up on /hackathons) or reject with a reason.
  if (sub === 'review' && method === 'POST') {
    if (b.status === 'approved') await DB.prepare("UPDATE hackathons SET review = 'approved', review_note = NULL, published = 1 WHERE slug = ?").bind(slug).run();
    else if (b.status === 'rejected') await DB.prepare("UPDATE hackathons SET review = 'rejected', review_note = ?, published = 0 WHERE slug = ?").bind(cleanText(b.note, 300) || null, slug).run();
    else return { status: 400, error: 'Approve or reject.' };
    return { ok: true };
  }
  // An entry a developer sent in: approve it, or reject (removes the request).
  if (sub === 'entries' && id && method === 'POST') {
    if (b.status === 'approved') await DB.batch([DB.prepare("UPDATE hackathon_entries SET status = 'approved', added_at = ? WHERE hackathon = ? AND game = ?").bind(now(), slug, id), leaveMainReview(DB, id)]);
    else if (b.status === 'rejected') await DB.prepare("DELETE FROM hackathon_entries WHERE hackathon = ? AND game = ? AND status != 'approved'").bind(slug, id).run();
    else return { status: 400, error: 'Approve or reject.' };
    return { ok: true };
  }
  // From the main review queue: approve a game for this hackathon only (not the main site).
  if (sub === 'add' && id && method === 'POST') {
    const g = await DB.prepare('SELECT slug, owner_id FROM games WHERE slug = ?').bind(id).first();
    if (!g) return { status: 404, error: 'Unknown game.' };
    await DB.batch([DB.prepare("INSERT INTO hackathon_entries (hackathon, game, added_at, status, submitted_by) VALUES (?, ?, ?, 'approved', ?) ON CONFLICT (hackathon, game) DO UPDATE SET status = 'approved'").bind(slug, g.slug, now(), g.owner_id || null), leaveMainReview(DB, g.slug)]);
    return { ok: true };
  }
  // Pick the winner and runners-up: { place: 1 | 2 | 3 | 4 | null }. One winner per hackathon.
  if (sub === 'place' && id && method === 'POST') {
    const place = b.place == null || b.place === '' ? null : Number(b.place);
    if (place !== null && ![1, 2, 3, 4].includes(place)) return { status: 400, error: 'Pick winner, 2nd, 3rd, honorable mention or none.' };
    const stmts = [DB.prepare("UPDATE hackathon_entries SET place = ? WHERE hackathon = ? AND game = ? AND status = 'approved'").bind(place, slug, id)];
    if (place === 1) stmts.unshift(DB.prepare('UPDATE hackathon_entries SET place = NULL WHERE hackathon = ? AND place = 1 AND game != ?').bind(slug, id));
    await DB.batch(stmts);
    return { ok: true };
  }
  if (sub === 'entries' && id && method === 'DELETE') { await removeEntry(DB, slug, id); return { ok: true }; }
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
    await DB.prepare("UPDATE hackathon_votes SET track = 'audience' WHERE hackathon = ? AND player_id = ?").bind(slug, id).run();
    return { ok: true };
  }
  return { status: 404, error: 'Not found.' };
}

// The three dates: start (voting and entries open), entries close, voting closes. Null = not set.
function dates(b, needClose) {
  const open = toTime(b.voteOpen), sub = toTime(b.submitClose), close = toTime(b.voteClose);
  if (open === undefined || sub === undefined || close === undefined) return { error: 'Pick valid dates.' };
  if (needClose && !close) return { error: 'Pick when voting closes.' };
  if (needClose && !sub) return { error: 'Pick when entries close.' };
  if (open && close && close <= open) return { error: 'Voting has to close after it opens.' };
  if (open && sub && sub <= open) return { error: 'Entries have to close after the hackathon starts.' };
  if (sub && close && sub > close) return { error: 'Entries have to close before voting does.' };
  return { open, sub, close };
}

async function saveHackathon(DB, b) {
  const slug = String(b.slug || '').toLowerCase();
  if (!HACK_SLUG_RE.test(slug)) return { status: 400, error: 'Link name: lowercase letters, numbers and dashes, up to 32.' };
  const title = cleanText(b.title, 80);
  if (!title) return { status: 400, error: 'Give it a title.' };
  const d = dates(b, false);
  if (d.error) return { status: 400, error: d.error };
  const { open, sub, close } = d;
  const blurb = String(b.blurb ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 2000);
  const prize = cleanText(b.prize, 200);
  const t = now();
  await DB.prepare(`INSERT INTO hackathons (slug, title, blurb, prize, vote_open, submit_close, vote_close, published, keep_open, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (slug) DO UPDATE SET title = excluded.title, blurb = excluded.blurb, prize = excluded.prize, vote_open = excluded.vote_open, submit_close = excluded.submit_close, vote_close = excluded.vote_close, published = excluded.published, keep_open = excluded.keep_open,
      review = CASE WHEN excluded.published = 1 AND hackathons.review = 'pending' THEN 'approved' ELSE hackathons.review END`)
    .bind(slug, title, blurb, prize, open, sub, close, b.published ? 1 : 0, b.keepOpen ? 1 : 0, t).run();
  return { ok: true, slug };
}

const MAX_PENDING = 3, MAX_ENTRIES = 3;

// A signed-in player proposes a hackathon. It waits, unpublished, for an admin to approve it.
export async function proposeHackathon(DB, pid, b) {
  const title = cleanText(b.title, 80);
  if (title.length < 3) return { status: 400, error: 'Give it a title.' };
  const blurb = String(b.blurb ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 2000);
  if (blurb.length < 10) return { status: 400, error: 'Tell people the theme and rules.' };
  const d = dates(b, true);
  if (d.error) return { status: 400, error: d.error };
  const { open, sub, close } = d;
  if (sub <= now()) return { status: 400, error: 'Entries have to close in the future.' };
  const waiting = await DB.prepare("SELECT COUNT(*) AS n FROM hackathons WHERE submitted_by = ? AND review = 'pending'").bind(pid).first();
  if (waiting.n >= MAX_PENDING) return { status: 429, error: 'You have 3 hackathons waiting for review. Wait for those first.' };
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 26) || 'jam';
  let slug = base;
  for (let i = 2; await getHackathon(DB, slug); i++) slug = `${base}-${i}`;
  await DB.prepare(`INSERT INTO hackathons (slug, title, blurb, prize, vote_open, submit_close, vote_close, published, keep_open, submitted_by, review, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 'pending', ?)`).bind(slug, title, blurb, cleanText(b.prize, 200), open, sub, close, pid, now()).run();
  return { status: 200, ok: true, slug };
}

// A developer enters one of their own games; it shows once an admin approves it.
export async function enterGame(DB, pid, slug, b) {
  const h = await getHackathon(DB, slug);
  if (!h || !h.published) return { status: 404, error: 'Unknown hackathon.' };
  if (!submissionsOpen(h)) return { status: 403, error: 'Entries are closed for this hackathon.' };
  const g = await DB.prepare('SELECT slug, owner_id FROM games WHERE slug = ?').bind(String(b.game || '')).first();
  if (!g || g.owner_id !== pid) return { status: 403, error: 'You can only enter your own games.' };
  if (await DB.prepare('SELECT 1 FROM hackathon_entries WHERE hackathon = ? AND game = ?').bind(slug, g.slug).first()) return { status: 409, error: 'That game is already entered.' };
  const mine = await DB.prepare('SELECT COUNT(*) AS n FROM hackathon_entries WHERE hackathon = ? AND submitted_by = ?').bind(slug, pid).first();
  if (mine.n >= MAX_ENTRIES) return { status: 429, error: 'You can enter up to 3 games per hackathon.' };
  await DB.prepare("INSERT INTO hackathon_entries (hackathon, game, added_at, status, submitted_by) VALUES (?, ?, ?, 'pending', ?)").bind(slug, g.slug, now(), pid).run();
  return { status: 200, ok: true, pending: true };
}

// Hackathons a developer can enter a game into right now.
export async function openHackathons(DB, t = now()) {
  return (await DB.prepare('SELECT * FROM hackathons WHERE published = 1 ORDER BY vote_close').all()).results.filter(h => submissionsOpen(h, t));
}

// A game going into a hackathon leaves the main-site review queue: it stays off the catalog and
// plays from the hackathon. The admin can publish it to the main site later (after voting).
const leaveMainReview = (DB, game) => DB.prepare("UPDATE games SET review = NULL, review_version = NULL, review_note = NULL WHERE slug = ? AND live = 0 AND review = 'pending'").bind(game);

// For the developer API, MCP and CLI: hackathons taking entries, and where the developer's games are entered.
export async function devHackathons(DB, pid, site = '') {
  const open = (await openHackathons(DB)).map(h => ({ slug: h.slug, title: h.title, about: h.blurb || '', prize: h.prize || null, entriesClose: h.submit_close || h.vote_close || null, votingCloses: h.vote_close || null, url: `${site}/hackathon/${h.slug}` }));
  const mine = (await DB.prepare("SELECT e.hackathon, e.game, e.status FROM hackathon_entries e JOIN games g ON g.slug = e.game WHERE g.owner_id = ?").bind(pid).all()).results;
  return { open, entries: mine.map(e => ({ hackathon: e.hackathon, game: e.game, status: e.status === 'approved' ? 'entered' : 'waiting for approval', shareUrl: e.status === 'approved' ? `${site}/hackathon/${e.hackathon}/e/${e.game}` : null })) };
}

// A developer takes their game back out of a hackathon (wrong game, not ready). Its votes go too;
// the game itself stays as it was (an unpublished draft stays a draft).
export async function withdrawEntry(DB, pid, slug, b) {
  const g = await DB.prepare('SELECT slug, owner_id FROM games WHERE slug = ?').bind(String(b.game || '')).first();
  if (!g || g.owner_id !== pid) return { status: 403, error: 'You can only withdraw your own games.' };
  if (!await DB.prepare('SELECT 1 FROM hackathon_entries WHERE hackathon = ? AND game = ?').bind(slug, g.slug).first()) return { status: 404, error: 'That game isn\'t entered in this hackathon.' };
  await removeEntry(DB, slug, g.slug);
  return { status: 200, ok: true };
}
const removeEntry = (DB, slug, game) => DB.batch(['hackathon_votes', 'hackathon_entries'].map(t => DB.prepare(`DELETE FROM ${t} WHERE hackathon = ? AND game = ?`).bind(slug, game)));

// /api/hackathons (propose), /api/hackathons/<slug>/vote, /enter and /withdraw.
export async function hackathonPlayerApi(req, DB, path) {
  const res = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  const m = path.match(/^\/api\/hackathons(?:\/([a-z0-9-]{1,32})\/(vote|enter|withdraw))?$/);
  if (!m) return res({ error: 'Not found.' }, 404);
  if (req.method !== 'POST') return res({ error: 'Not allowed.' }, 405);
  // Browsers only send JSON cross-site after a CORS preflight we never grant, so this blocks CSRF.
  if (!(req.headers.get('content-type') || '').includes('application/json')) return res({ error: 'Send JSON.' }, 415);
  const pid = await sessionPlayer(DB, req);
  if (!pid) return res({ error: 'Sign in first.', signin: true }, 401);
  const body = await req.json().catch(() => ({}));
  const { status, ...r } = !m[1] ? await proposeHackathon(DB, pid, body) : m[2] === 'vote' ? await castVote(DB, pid, m[1], body) : m[2] === 'withdraw' ? await withdrawEntry(DB, pid, m[1], body) : await enterGame(DB, pid, m[1], body);
  return res(r, status);
}

/* ---------- admin section on /admin ---------- */

const PLACES = [['', 'No place'], [1, 'Winner'], [2, '2nd place'], [3, '3rd place'], [4, 'Honorable mention']];
const hackForm = (h, games, chosen, jury, t, title) => {
  const tr = (track, label) => `<p class="small"><b>${label}:</b> ${t[track].length ? t[track].map(r => `${esc(title[r.game] || r.game)} ${r.avg.toFixed(2)}★ (${r.votes})`).join(' · ') : 'no votes yet'}</p>`;
  const isNew = !h;
  h = h || {};
  const score = slug => ['judge', 'audience'].map(k => { const r = t[k].find(x => x.game === slug); const rank = t[k].indexOf(r) + 1; return r ? `${k === 'judge' ? 'Judges' : 'Audience'} #${rank} (${r.avg.toFixed(2)}★, ${r.votes})` : ''; }).filter(Boolean).join(' · ') || 'no votes';
  return `<details class="panel adm hk-form"${isNew ? ' open' : ''} data-hk="${esc(h.slug || '')}"><summary><b>${isNew ? 'New hackathon' : esc(h.title)}</b>${isNew ? '' : ` <span class="muted">/hackathon/${esc(h.slug)}</span> ${h.published ? `<span class="st st-live">${phase(h) === 'voting' ? 'Voting' : phase(h) === 'closed' ? 'Closed' : 'Upcoming'}</span>` : h.review === 'pending' ? '<span class="st st-pending">Waiting for review</span>' : h.review === 'rejected' ? '<span class="st st-rejected">Not approved</span>' : '<span class="st">Not published</span>'}`}</summary>
<form class="form gf">
<label>Title<input name="title" required maxlength="80" value="${esc(h.title || '')}" placeholder="Like Winter Jam 2026"></label>
${isNew ? '<label>Link name (rookiegamers.com/hackathon/...)<input name="slug" required pattern="[a-z0-9][a-z0-9-]{0,30}[a-z0-9]?" placeholder="winter-jam-2026"></label>' : ''}
<label>About (theme, rules)<textarea name="blurb" rows="4" maxlength="2000">${esc(h.blurb || '')}</textarea></label>
<label>Prize (optional)<input name="prize" maxlength="200" value="${esc(h.prize || '')}"></label>
<div class="acts"><label>Starts (entries and voting open)<input type="date" name="voteOpen" data-ms="${h.vote_open || ''}"></label><label>Entries close (end of day)<input type="date" name="submitClose" data-ms="${h.submit_close || ''}"></label><label>Voting closes (end of day)<input type="date" name="voteClose" data-ms="${h.vote_close || ''}"></label></div>
<label class="chk"><input type="checkbox" name="published"${h.published ? ' checked' : ''}> Published (shows on /hackathons)</label>
<label class="chk"><input type="checkbox" name="keepOpen"${h.keep_open ? ' checked' : ''}> Keep unpublished entries playable after voting closes (off: they close with the voting, and only the ones you publish stay up)</label>
${isNew ? '' : `<fieldset class="box"><legend>Entries</legend><p class="muted">Tick the games in this hackathon. Unpublished games can be played from the hackathon while voting is open, and stay off the rest of the site until you publish them.</p>
<div class="hk-games">${games.map(g => `<label class="chk"><input type="checkbox" value="${esc(g.slug)}"${chosen.has(g.slug) ? ' checked' : ''}> ${esc(g.title)}${g.live ? '' : ' <span class="muted">(not published)</span>'}</label>`).join('')}</div></fieldset>`}
<div class="acts"><button class="btn" type="submit">${isNew ? 'Make hackathon' : 'Save'}</button>${isNew ? '' : `<a class="btn ghost" href="/hackathon/${esc(h.slug)}" target="_blank">View</a><button class="btn ghost" type="button" data-del>Delete</button>`}<span class="msg"></span></div>
</form>
${isNew ? '' : `<div class="team gf"><h3>Judges (test players)</h3><p class="muted">Their votes go on the judges' board. Everyone else who votes is the audience. Changes here save right away.</p>
${jury.length ? jury.map(j => `<div class="mem"><img src="${esc(j.avatar)}" alt=""><a href="/u/${esc(j.id)}" target="_blank">${esc(j.name)}</a><button class="btn ghost small" type="button" data-out="${esc(j.id)}">Remove</button></div>`).join('') : '<p class="muted">No judges yet.</p>'}
<div class="acts"><input data-q placeholder="Find a player by name, or paste their profile link" aria-label="Find a player"></div><div class="found acts"></div><span class="tmsg"></span>
<h3>Entries: winners, publish or take down</h3><p class="muted">Once voting closes, pick the Winner, 2nd and 3rd place (and honorable mentions): the hackathon page shows the winner biggest, then the runners-up, then everyone else. Publish puts a game on RookieGamers for good (like the winners). Take down makes it unpublished again.${h.keep_open ? '' : ' Unpublished entries stop being playable when voting closes.'}</p>
${t.entries.length ? t.entries.map(g => `<div class="mem" data-entry="${esc(g.slug)}"><a href="/play/${esc(g.slug)}" target="_blank">${esc(g.title)}</a><span class="st ${g.live ? 'st-live' : ''}">${g.live ? 'Published' : 'Not published'}</span><span class="muted small">${score(g.slug)}</span><select data-place aria-label="Place for ${esc(g.title)}">${PLACES.map(([v, l]) => `<option value="${v}"${(g.place || '') == v ? ' selected' : ''}>${l}</option>`).join('')}</select>${g.live ? '<button class="btn ghost small" type="button" data-entry-act="unpublish">Take down</button>' : '<button class="btn small" type="button" data-entry-act="publish">Publish</button>'}<button class="btn ghost small" type="button" data-entry-act="remove" title="Take it out of this hackathon (its votes go too)">Remove from hackathon</button><span class="emsg small"></span></div>`).join('') : '<p class="muted">No entries yet.</p>'}
<h3>Votes so far</h3>${tr('judge', 'Judges')}${tr('audience', 'Audience')}
${t.notes.length ? `<h3>Comments</h3>${t.notes.map(n => `<p class="small"><b>${esc(n.name)}</b> on ${esc(title[n.game] || n.game)} (${n.stars}★): ${esc(n.note)}</p>`).join('')}` : ''}</div>`}
</details>`;
};

export async function adminHackathonsSection(DB, games) {
  const list = (await DB.prepare('SELECT * FROM hackathons ORDER BY created_at DESC').all()).results;
  const title = Object.fromEntries(games.map(g => [g.slug, g.title]));
  const forms = await Promise.all(list.map(async h => {
    const [ents, jury, t, notes] = await Promise.all([entries(DB, h.slug), judges(DB, h.slug), tally(DB, h.slug),
      DB.prepare("SELECT v.game, v.stars, v.note, p.name FROM hackathon_votes v JOIN players p ON p.id = v.player_id WHERE v.hackathon = ? AND v.note != '' ORDER BY v.at DESC LIMIT 100").bind(h.slug).all().then(r => r.results)]);
    t.notes = notes; t.entries = ents;
    return hackForm(h, games, new Set(ents.map(g => g.slug)), jury, t, title);
  }));
  return `<style>.hk-form input[type=date]{background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:10px 12px;color:var(--text);font:15px system-ui,sans-serif;color-scheme:dark}.hk-games{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:4px 12px;width:100%}</style><h2>Hackathons</h2><p class="muted">Set up a hackathon, tick its games and pick judges. Judges and the audience vote separately; results go public on <a href="/hackathons" target="_blank">/hackathons</a> when voting closes. Hackathons players pitch, and games developers enter, wait under Hackathon requests at the top of this page.</p>
${forms.join('')}${hackForm(null, games, new Set(), [], { judge: [], audience: [], notes: [], entries: [] }, title)}`;
}

// Hackathons players pitched and games developers entered, waiting for an admin (top of /admin).
export async function adminHackathonQueue(DB) {
  const [props, ents] = await Promise.all([
    DB.prepare("SELECT h.*, p.name AS by_name FROM hackathons h LEFT JOIN players p ON p.id = h.submitted_by WHERE h.review = 'pending' ORDER BY h.created_at").all().then(r => r.results),
    DB.prepare("SELECT e.hackathon, e.game, e.added_at, g.title, g.live, g.kind, g.url, h.title AS htitle, p.name AS by_name FROM hackathon_entries e JOIN games g ON g.slug = e.game JOIN hackathons h ON h.slug = e.hackathon LEFT JOIN players p ON p.id = e.submitted_by WHERE e.status = 'pending' ORDER BY e.added_at").all().then(r => r.results)]);
  const day = ms => ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'not set';
  return `<h2>Hackathon requests</h2>${props.length || ents.length ? '' : '<p class="muted">Nothing waiting. Hackathons players pitch, and games developers enter, show up here.</p>'}
${props.map(h => `<div class="panel q hk-q" data-hk="${esc(h.slug)}"><b>Hackathon: ${esc(h.title)}</b> <span class="muted">pitched by ${esc(h.by_name || 'a player')} · starts ${esc(day(h.vote_open))} · entries close ${esc(day(h.submit_close))} · voting closes ${esc(day(h.vote_close))}${h.prize ? ` · prize: ${esc(h.prize)}` : ''}</span>
<p style="white-space:pre-line">${esc(h.blurb)}</p><div class="acts"><button class="btn" type="button" data-review="approved">Approve and publish</button><a class="btn ghost" href="/hackathon/${esc(h.slug)}" target="_blank">View</a><input placeholder="Why it isn't approved (they see this)" aria-label="Reason"><button class="btn ghost" type="button" data-review="rejected">Reject</button><span class="msg"></span></div></div>`).join('')}
${ents.map(e => `<div class="panel q hk-eq" data-hk="${esc(e.hackathon)}" data-game="${esc(e.game)}"><b>Entry: ${esc(e.title)}</b> <span class="muted">into ${esc(e.htitle)} · by ${esc(e.by_name || 'a developer')}${e.live ? '' : ' · not published'}</span>
<div class="acts">${e.live ? `<a class="btn ghost" href="/play/${esc(e.game)}" target="_blank">Play it</a>` : e.kind === 'linked' && /^https:\/\//.test(e.url || '') ? `<a class="btn ghost" href="${esc(e.url)}" target="_blank" rel="noopener">Play it</a>` : '<span class="muted small">Uploaded build: playable here once approved</span>'}<button class="btn" type="button" data-review="approved">Approve</button><button class="btn ghost" type="button" data-review="rejected">Reject</button><span class="msg"></span></div></div>`).join('')}`;
}

// The "Approve for hackathon" control on a main review-queue item.
export const hackApproveControl = open => open.length ? `<div class="acts hk-add"><select aria-label="Hackathon">${open.map(h => `<option value="${esc(h.slug)}">${esc(h.title)}</option>`).join('')}</select><button class="btn" type="button" data-hk-add>Approve for hackathon only</button><span class="muted small">Stays off the main site; publish it after voting.</span></div>` : '';

// Needs helpersJS (api, say) first. Dates are typed in the admin's own time zone.
export const HACK_ADMIN_JS = `document.querySelectorAll('[data-hk-add]').forEach(b=>b.onclick=async()=>{const q=b.closest('[data-slug]'),m=q.querySelector('.msg'),hk=b.parentNode.querySelector('select').value;say(m,'Working...');
 try{await api('POST','/hackathons/'+hk+'/add/'+q.dataset.slug,{});location.reload()}catch(err){say(m,err.message,1)}});
document.querySelectorAll('.hk-q,.hk-eq').forEach(q=>q.querySelectorAll('[data-review]').forEach(b=>b.onclick=async()=>{const m=q.querySelector('.msg'),st=b.dataset.review,i=q.querySelector('input');say(m,'Working...');
 try{await api('POST','/hackathons/'+q.dataset.hk+(q.dataset.game?'/entries/'+q.dataset.game:'/review'),{status:st,note:i?i.value:''});location.reload()}catch(err){say(m,err.message,1)}}));
document.querySelectorAll('.hk-form').forEach(d=>{const slug=d.dataset.hk,f=d.querySelector('form'),msg=f.querySelector('.msg');
 const pad=n=>String(n).padStart(2,'0'),loc=ms=>{const t=new Date(+ms);return t.getFullYear()+'-'+pad(t.getMonth()+1)+'-'+pad(t.getDate())};
 f.querySelectorAll('[data-ms]').forEach(i=>{if(i.dataset.ms)i.value=loc(i.dataset.ms)});
 const day0=v=>v?new Date(v+'T00:00:00').getTime():null,day1=v=>v?new Date(v+'T23:59:59').getTime():null;
 f.onsubmit=async e=>{e.preventDefault();const x=new FormData(f);say(msg,'Saving...');try{
  const s=slug||x.get('slug');await api('POST','/hackathons',{slug:s,title:x.get('title'),blurb:x.get('blurb'),prize:x.get('prize'),voteOpen:day0(x.get('voteOpen')),submitClose:day1(x.get('submitClose')),voteClose:day1(x.get('voteClose')),published:!!x.get('published'),keepOpen:!!x.get('keepOpen')});
  if(slug)await api('POST','/hackathons/'+slug+'/entries',{games:[...f.querySelectorAll('.hk-games input:checked')].map(i=>i.value)});
  location.reload()}catch(err){say(msg,err.message,1)}};
 if(!slug)return;
 f.querySelector('[data-del]').onclick=async()=>{if(!confirm('Delete this hackathon and all its votes?'))return;try{await api('DELETE','/hackathons/'+slug);location.reload()}catch(err){say(msg,err.message,1)}};
 d.querySelectorAll('[data-place]').forEach(sel=>sel.onchange=async()=>{const row=sel.closest('[data-entry]'),m=row.querySelector('.emsg');say(m,'Saving...');try{await api('POST','/hackathons/'+slug+'/place/'+row.dataset.entry,{place:sel.value||null});location.reload()}catch(err){say(m,err.message,1)}});
 d.querySelectorAll('[data-entry-act]').forEach(b=>b.onclick=async()=>{const row=b.closest('[data-entry]'),m=row.querySelector('.emsg'),act=b.dataset.entryAct;
  if(act==='unpublish'&&!confirm('Take this game down? It goes back to unpublished.'))return;if(act==='remove'&&!confirm('Remove this game from the hackathon? Its votes are deleted too.'))return;say(m,'Working...');
  try{if(act==='remove'){await api('DELETE','/hackathons/'+slug+'/entries/'+row.dataset.entry);location.reload();return}const r=await api('POST','/games/'+row.dataset.entry+'/'+act,{});if(r.live===false&&r.problems&&r.problems.length)say(m,r.problems.join(' '),1);else location.reload()}catch(err){say(m,err.message,1)}});
 const tm=d.querySelector('.team'),tmsg=tm.querySelector('.tmsg'),q=tm.querySelector('[data-q]'),found=tm.querySelector('.found');
 tm.querySelectorAll('[data-out]').forEach(b=>b.onclick=async()=>{try{await api('DELETE','/hackathons/'+slug+'/judges/'+b.dataset.out);location.reload()}catch(err){say(tmsg,err.message,1)}});
 let t;q.oninput=()=>{clearTimeout(t);t=setTimeout(async()=>{found.innerHTML='';if(q.value.trim().length<2)return;try{const r=await api('GET','/hackathons/players?q='+encodeURIComponent(q.value.trim()));
  if(!r.players.length){found.textContent='No players found.';return}
  for(const p of r.players){const b=document.createElement('button');b.type='button';b.className='btn ghost small';b.innerHTML='<img alt="">';b.querySelector('img').src=p.avatar;b.append(p.name+' (Lv '+p.level+')');
   b.onclick=async()=>{say(tmsg,'Adding...');try{await api('POST','/hackathons/'+slug+'/judges',{player:p.id});location.reload()}catch(err){say(tmsg,err.message,1)}};found.append(b)}}catch(err){say(tmsg,err.message,1)}},250)};
});`;
