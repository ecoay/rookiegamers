import { sessionPlayer } from './auth.js';
import { coverSrc } from './db.js';
import { devGameView, reviewQueue, listStudios, welcomeExisting } from './dev.js';
import { layout, html, esc, viewer } from './pages.js';
import { adminHackathonsSection, adminHackathonQueue, HACK_ADMIN_JS, openHackathons, hackApproveControl } from './hackathons.js';

// The admin page (/admin): the portal owner edits any game, uploads covers, publishes and
// features games, works the first-game review queue and makes developer invites, all while signed
// in. Admins are the player ids listed in ADMIN_PLAYERS (wrangler.jsonc vars, comma separated).
// The page calls the same /api/admin routes as the ADMIN_TOKEN, with the session cookie.

export const isAdmin = (env, pid) => !!pid && String(env.ADMIN_PLAYERS || '').split(',').map(s => s.trim()).filter(Boolean).includes(pid);

// A signed-in admin on /api/admin. Like the /dev page, it only takes GETs, file PUTs and JSON
// bodies, which a browser won't send cross-site without a CORS preflight this API never grants.
export async function adminSession(DB, env, req) {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && req.method !== 'GET') return false;
  const ok = req.method === 'GET' || req.method === 'PUT' || (req.headers.get('content-type') || '').includes('application/json');
  return ok && isAdmin(env, await sessionPlayer(DB, req));
}

const ago = t => t ? new Date(t).toISOString().slice(0, 10) : '';
const STATUS = { live: 'Live', pending: 'Waiting for review', rejected: 'Not approved', draft: 'Not published' };

function gameForm(g, studios) {
  const v = devGameView(g), img = coverSrc(g);
  const field = (name, label, value, attrs = '') => `<label>${label}<input name="${name}" value="${esc(value ?? '')}" ${attrs}></label>`;
  return `<details class="panel adm" data-slug="${esc(g.slug)}"><summary><span class="thumb" style="--c:${esc(g.color || '#8f6bff')}">${img ? `<img src="${esc(img)}" alt="">` : esc((g.title || '?').charAt(0))}</span>
<b>${esc(g.title)}</b> <span class="muted">${esc(g.slug)} · ${esc(g.kind)}</span> <span class="st st-${v.status}">${STATUS[v.status]}</span>${v.featured ? ' <span class="st st-live">Featured</span>' : ''}</summary>
<form class="form gf">
${field('title', 'Title', g.title)}${field('developer', 'Developer name', g.developer)}
<label>Blurb<textarea name="blurb" rows="2">${esc(g.blurb)}</textarea></label>
${field('tags', 'Tags (comma separated)', v.tags.join(', '))}
${g.kind === 'linked' ? field('url', 'Game URL', g.url) + field('origins', 'Allowed origins (comma separated)', v.origins.join(', ')) : ''}
<div class="cov"><div class="prev" style="--c:${esc(g.color || '#8f6bff')}">${img ? `<img src="${esc(img)}" alt="Cover">` : '<span>No cover</span>'}</div>
<div>${field('cover', 'Cover image (https URL, or a file in the build like cover.png)', g.cover)}
<label class="up">Or upload an image (you crop it to 16:9 next)<input type="file" name="coverFile" accept="image/png,image/jpeg,image/webp,image/gif,image/avif"></label></div></div>
<label>Game studio<select name="studio"><option value="">None (shows the developer name)</option>${studios.map(s => `<option value="${esc(s.slug)}"${g.studio === s.slug ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
${field('color', 'Color', g.color || '#8f6bff', 'type="color"')}
<label>Devices<select name="devices">${['both', 'desktop', 'mobile'].map(d => `<option${g.devices === d ? ' selected' : ''}>${d}</option>`).join('')}</select></label>
<label class="chk"><input type="checkbox" name="featured"${v.featured ? ' checked' : ''}> Featured at the top of the home page</label>
<label class="chk"><input type="checkbox" name="socialAccounts"${v.socialAccounts ? ' checked' : ''}> Built on players' social accounts (the game gets the ids and handles of the networks they link)</label>
<div class="acts"><button class="btn" type="submit">Save</button>
<button class="btn ghost" type="button" data-key>${v.hasServerKey ? 'New server key' : 'Make server key'}</button>
${g.live ? `<a class="btn ghost" href="/play/${esc(g.slug)}" target="_blank">View</a><button class="btn ghost" type="button" data-act="unpublish">Take down</button>` : `<button class="btn ghost" type="button" data-act="publish">Publish</button>`}
<span class="msg"></span></div><div class="keyOut"></div>
${v.status === 'rejected' && v.review?.note ? `<p class="muted">Turned down: ${esc(v.review.note)}</p>` : ''}
<p class="muted small">${g.kind === 'hosted' ? `Live build: ${esc(g.version || 'none')}. ` : ''}Created ${ago(g.created_at)}.</p>
</form></details>`;
}

// Studio forms, shared by /admin (every studio) and /dev (a developer's own). The page script
// needs helpersJS first; STUDIO_JS wires up the forms.
export const ADMIN_CSS = `<style>
.adm{margin:10px 0;padding:0}.adm>summary{display:flex;align-items:center;gap:10px;padding:12px 14px;cursor:pointer;flex-wrap:wrap}.adm form{padding:0 14px 16px}
.thumb{width:44px;height:30px;border-radius:6px;overflow:hidden;display:inline-flex;align-items:center;justify-content:center;background:var(--c);font-weight:800}.thumb img,.prev img{width:100%;height:100%;object-fit:cover}
.st{font-size:12px;padding:2px 8px;border-radius:999px;background:var(--panel2)}.st-live{background:rgba(61,220,151,.15);color:#a8f0cf}.st-pending{background:rgba(245,184,46,.18);color:#ffe08a}.st-rejected{background:rgba(255,92,57,.15);color:#ffb4a3}
.gf label{display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--dim)}.gf textarea,.gf select{background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:10px 12px;color:var(--text);font:15px system-ui,sans-serif}
.gf .chk{flex-direction:row;align-items:center;gap:8px}.gf input[type=color]{width:60px;height:36px;padding:2px;background:var(--panel2);border:1px solid var(--line);border-radius:8px}
.cov{display:grid;grid-template-columns:200px 1fr;gap:14px;align-items:start}.prev{aspect-ratio:16/9;border-radius:10px;overflow:hidden;background:var(--c);display:flex;align-items:center;justify-content:center}
.slogo{width:44px;height:44px;border-radius:10px;object-fit:cover;display:inline-grid;place-items:center;background:var(--panel2);font-weight:800}.slogo.big{width:120px;height:120px;border-radius:20px;font-size:44px}
.acts{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.box{border:1px solid var(--line);border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;align-items:flex-start}.box legend{font-size:13px;color:var(--dim);padding:0 4px}.box p{margin:0}
.st-form .form{max-width:760px}.lk{display:grid;grid-template-columns:1fr 1.3fr 1.6fr auto;gap:6px;width:100%}.team{padding:0 14px 16px;max-width:760px}.team h3{margin:6px 0 2px}
.mem{display:flex;align-items:center;gap:8px;margin:6px 0;flex-wrap:wrap}.mem img,.found img{width:28px;height:28px;border-radius:50%}.mem a{min-width:120px;font-weight:600}.mem input,.team .acts input{flex:1;min-width:160px}
@media (max-width:640px){.lk{grid-template-columns:1fr}}.q{padding:14px;margin:10px 0}.q .acts input{flex:1;min-width:200px}
@media (max-width:640px){.cov{grid-template-columns:1fr}}</style>`;

export const helpersJS = base => `const api=(m,p,b,raw)=>fetch('${base}'+p,{method:m,headers:raw?{'content-type':raw}:{'content-type':'application/json'},body:raw?b:b?JSON.stringify(b):undefined}).then(async r=>{const j=await r.json().catch(()=>({}));if(!r.ok&&r.status!==422)throw new Error(j.error||('Failed ('+r.status+')'));return j});
const say=(el,t,bad)=>{el.textContent=t;el.style.color=bad?'#ffb4a3':'#a8f0cf'};
const cropInto=(input,opts,show)=>input.onchange=async()=>{const f0=input.files[0];if(!f0)return;try{const c=await rgCrop(f0,opts);input.value='';if(!c)return;input.form._img=c;show(URL.createObjectURL(c))}catch(err){alert(err.message)}};`;
export const STUDIO_JS = `document.querySelectorAll('.st-form').forEach(d=>{const slug=d.dataset.studio,f=d.querySelector('form'),msg=f.querySelector('.msg');
 cropInto(f.logoFile,{aspect:1,width:512,height:512,alpha:true,title:'Crop the logo (square)'},u=>{f.querySelector('.lprev').innerHTML='<img class="slogo big" alt="Logo">';f.querySelector('.lprev img').src=u;say(msg,'New logo ready. Press Save.')});
 const links=f.querySelector('.links'),tpl=f.querySelector('.lk-tpl');
 const wire=row=>row.querySelector('[data-rm]').onclick=()=>row.remove();links.querySelectorAll('.lk').forEach(wire);
 f.querySelector('[data-addlink]').onclick=()=>{const row=tpl.content.firstElementChild.cloneNode(true);links.append(row);wire(row);row.querySelector('input').focus()};
 f.onsubmit=async e=>{e.preventDefault();const x=new FormData(f);say(msg,'Saving...');try{
  if(f._img){await api('PUT','/studios/'+slug+'/logo',f._img,f._img.type);f._img=null}
  const b={slug,name:x.get('name'),url:x.get('url'),bio:x.get('bio'),links:[...links.querySelectorAll('.lk')].map(r=>({title:r.querySelector('[data-f=title]').value,url:r.querySelector('[data-f=url]').value,blurb:r.querySelector('[data-f=blurb]').value}))};
  if(f.domain)b.domain=x.get('domain');
  await api('POST','/studios',b);location.reload()}catch(err){say(msg,err.message,1)}};
 d.querySelectorAll('[data-mod]').forEach(b=>b.onclick=async()=>{try{await api('POST','/studios/'+slug+'/moderate',JSON.parse(b.dataset.mod));location.reload()}catch(err){say(msg,err.message,1)}});
 f.querySelector('[data-del]').onclick=async()=>{if(!confirm('Delete this studio? Its games go back to showing the developer name.'))return;try{await api('DELETE','/studios/'+slug,{});location.reload()}catch(err){say(msg,err.message,1)}};
 const tm=d.querySelector('.team'),tmsg=tm.querySelector('.tmsg'),q=tm.querySelector('[data-q]'),role=tm.querySelector('[data-role]'),found=tm.querySelector('.found');
 tm.querySelectorAll('[data-out]').forEach(b=>b.onclick=async()=>{try{await api('DELETE','/studios/'+slug+'/team/'+b.dataset.out);location.reload()}catch(err){say(tmsg,err.message,1)}});
 tm.querySelectorAll('[data-role-of]').forEach(i=>i.onchange=async()=>{try{await api('POST','/studios/'+slug+'/team',{player:i.dataset.roleOf,role:i.value});say(tmsg,'Role saved.')}catch(err){say(tmsg,err.message,1)}});
 let t;q.oninput=()=>{clearTimeout(t);t=setTimeout(async()=>{found.innerHTML='';if(q.value.trim().length<2)return;try{const r=await api('GET','/studios/players?q='+encodeURIComponent(q.value.trim()));
  if(!r.players.length){found.textContent='No players found.';return}
  for(const p of r.players){const b=document.createElement('button');b.type='button';b.className='btn ghost small';b.innerHTML='<img alt="">';b.querySelector('img').src=p.avatar;b.append(p.name+' (Lv '+p.level+')');
   b.onclick=async()=>{say(tmsg,'Adding...');try{await api('POST','/studios/'+slug+'/team',{player:p.id,role:role.value});location.reload()}catch(err){say(tmsg,err.message,1)}};found.append(b)}}catch(err){say(tmsg,err.message,1)}},250)};
});
{const f=document.getElementById('newStudio'),msg=f.querySelector('.msg'),nm=f.querySelector('[name=name]'),sl=f.querySelector('[name=slug]');
 nm.oninput=()=>{if(!sl.dataset.touched)sl.value=nm.value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,32)};sl.oninput=()=>sl.dataset.touched=1;
 f.onsubmit=async e=>{e.preventDefault();say(msg,'Saving...');try{await api('POST','/studios',{slug:sl.value,name:nm.value});location.reload()}catch(err){say(msg,err.message,1)}}}`;
// admin: the form also sets the studio's own domain (only once it is attached to the Worker).
export const studiosSection = (studios, intro, admin = false) => `<p class="muted">${intro}</p>
${studios.map(st => studioForm(st, admin)).join('')}
<details class="panel adm" open><summary><b>New studio</b></summary><form class="form gf" id="newStudio">
<label>Studio name<input name="name" required placeholder="Like Tenacie Games"></label>
<label>Link name (rookiegamers.com/studio/...)<input name="slug" required pattern="[a-z0-9][a-z0-9-]{0,30}[a-z0-9]?" placeholder="tenacie-games"></label>
<div class="acts"><button class="btn" type="submit">Make studio</button><span class="msg"></span></div></form></details>`;

const linkRow = (l = {}) => `<div class="lk"><input data-f="title" maxlength="60" placeholder="Game title" value="${esc(l.title || '')}" aria-label="Game title"><input data-f="url" placeholder="https://" value="${esc(l.url || '')}" aria-label="Game link"><input data-f="blurb" maxlength="140" placeholder="One line about it (optional)" value="${esc(l.blurb || '')}" aria-label="About the game"><button class="btn ghost small" type="button" data-rm>Remove</button></div>`;

function studioForm(s, admin) {
  const logo = cls => s.logo ? `<img class="slogo${cls}" src="${esc(s.logo)}" alt="">` : `<span class="slogo${cls}">${esc(s.name.charAt(0).toUpperCase())}</span>`;
  const team = s.team || [];
  return `<details class="panel adm st-form" data-studio="${esc(s.slug)}"><summary>${logo('')}<b>${esc(s.name)}</b> <span class="muted">/studio/${esc(s.slug)}${s.domain ? ` · ${esc(s.domain)}` : ''}</span></summary>
<form class="form gf">
<label>Studio name<input name="name" value="${esc(s.name)}"></label>
<label>Website (https, optional)<input name="url" value="${esc(s.url || '')}" placeholder="https://"></label>
<label>Bio<textarea name="bio" rows="5" maxlength="1500" placeholder="Who you are, what you make, what's coming next">${esc(s.bio)}</textarea></label>
<div class="cov" style="grid-template-columns:120px 1fr"><div class="lprev">${logo(' big')}</div>
<label class="up">Studio icon (you crop it square next)<input type="file" name="logoFile" accept="image/png,image/jpeg,image/webp,image/gif,image/avif"></label></div>
<fieldset class="box"><legend>Games outside RookieGamers</legend><p class="muted">Shown on your studio page once this studio has a live game on RookieGamers. Link to Steam, Epic Games Store, Xbox, Microsoft Store, PlayStation Store, Nintendo eShop, App Store or Google Play, or to your own studio website once RookieGamers approves it. Links to other game sites aren't allowed (<a href="/terms#studio-pages" target="_blank">studio rules</a>).</p>
${!s.liveGames ? '<p class="note">Locked: publish a game under this studio first.</p>' : ''}${s.url && !s.siteOk ? '<p class="note">Your website is waiting for approval. Until then it isn\'t shown and games can\'t link to it.</p>' : ''}
<div class="links">${(s.links || []).map(linkRow).join('')}</div><template class="lk-tpl">${linkRow()}</template>
<button class="btn ghost small" type="button" data-addlink>Add a game link</button></fieldset>
${admin ? `<label>Own domain (like fishtart.com). Attach it to the rookiegamers Worker in Cloudflare first; then it shows this studio page.<input name="domain" value="${esc(s.domain || '')}" placeholder="fishtart.com"></label>`
    : s.domain ? `<p class="muted">Your domain <b>${esc(s.domain)}</b> shows this studio page.</p>` : '<p class="muted">Want your own domain (like yourstudio.com) to show this page? Ask RookieGamers support.</p>'}
${admin ? `<fieldset class="box"><legend>Admin</legend><p>${s.hidden ? '<b>Page taken down.</b> ' : ''}Live games: ${s.liveGames || 0}. Website ${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a> ${s.siteOk ? 'approved' : '<b>not approved</b>'}` : 'none'}.</p>
<div class="acts">${s.url ? `<button class="btn ghost small" type="button" data-mod='${s.siteOk ? '{"siteOk":false}' : '{"siteOk":true}'}'>${s.siteOk ? 'Refuse website' : 'Approve website'}</button>` : ''}<button class="btn ghost small" type="button" data-mod='${s.hidden ? '{"hidden":false}' : '{"hidden":true}'}'>${s.hidden ? 'Put page back' : 'Take page down'}</button></div></fieldset>` : ''}
<div class="acts"><button class="btn" type="submit">Save</button><a class="btn ghost" href="/studio/${esc(s.slug)}" target="_blank">View</a><button class="btn ghost" type="button" data-del>Delete</button><span class="msg"></span></div>
</form>
<div class="team gf"><h3>Team</h3><p class="muted">RookieGamers players on your team. They show on your studio page and their profiles. Changes here save right away.</p>
${team.length ? `<div class="members">${team.map(t => `<div class="mem"><img src="${esc(t.player.avatar)}" alt=""><a href="/u/${esc(t.player.id)}" target="_blank">${esc(t.player.name)}</a><input data-role-of="${esc(t.player.id)}" value="${esc(t.role)}" maxlength="40" placeholder="Role, like Lead artist" aria-label="Role for ${esc(t.player.name)}"><button class="btn ghost small" type="button" data-out="${esc(t.player.id)}">Remove</button></div>`).join('')}</div>` : '<p class="muted">No one yet.</p>'}
<div class="acts"><input data-q placeholder="Find a player by name, or paste their profile link" aria-label="Find a player"><input data-role maxlength="40" placeholder="Their role (optional)" aria-label="Role"></div>
<div class="found acts"></div><span class="tmsg"></span></div>
</details>`;
}

// One-time payouts email for developers who joined before email worked (dev.welcomeExisting).
async function payoutsEmailSection(DB, env) {
  const { recipients, noEmail, preview, canSend } = await welcomeExisting(DB, env);
  if (!recipients.length && !noEmail.length) return '';
  const who = recipients.map(r => `${esc(r.name)} <span class="muted">${esc(r.to)}</span>`).join('<br>');
  return `<h2>Payouts email to existing developers</h2><p class="muted">Developers who joined before the welcome email worked never got it. This sends each one, once, the Stripe payouts email below. New developers get the welcome email by themselves.</p>
<div class="panel"><p><b>Goes to ${recipients.length}:</b><br>${who || '<span class="muted">Nobody</span>'}</p>${noEmail.length ? `<p class="note">No email on file, message them yourself: ${noEmail.map(r => esc(r.name)).join(', ')}</p>` : ''}
<details><summary>Preview: ${esc(preview.subject)}</summary><iframe title="Email preview" sandbox style="width:100%;height:900px;border:0;margin-top:10px;background:#0b0b0b" srcdoc="${esc(preview.html)}"></iframe></details>
<div class="acts">${!recipients.length ? '' : canSend ? `<button class="btn" type="button" id="payoutsSend" data-n="${recipients.length}">Send to ${recipients.length} developers</button>` : '<span class="note err">Email is off until RESEND_API_KEY is set in Cloudflare.</span>'}<span class="msg" id="payoutsMsg"></span></div></div>`;
}

export async function adminPage(DB, env, req) {
  const me = await viewer(DB, req);
  if (!me) return Response.redirect(new URL('/signin?next=/admin', req.url).href, 302);
  if (!isAdmin(env, me.id)) return html(layout({ title: 'Admin', me, robots: 'noindex', body: '<h1>Admin</h1><p class="lede">This page is for the RookieGamers team.</p>', analytics: false }), 403);
  const [queue, games, studios, openHacks] = await Promise.all([reviewQueue(DB, env), DB.prepare('SELECT * FROM games ORDER BY live DESC, featured_at IS NULL, title').all().then(r => r.results), listStudios(DB, null, true), openHackathons(DB)]);
  const body = `${ADMIN_CSS}
<h1>Admin</h1><p class="lede">Edit any game, upload covers, publish and feature games, run hackathons, review first games and invite developers.</p>
<h2>Review queue</h2><p class="muted">Approve puts a game on the main site. Approve for hackathon only keeps it off the main site and plays it from the hackathon.</p>${queue.length ? queue.map(q => `<div class="panel q" data-slug="${esc(q.slug)}"><b>${esc(q.title)}</b> <span class="muted">${esc(q.slug)} · ${esc(q.kind)} · by ${esc(q.developer)}${q.ownerEmail ? ` (${esc(q.ownerEmail)})` : ''} · sent ${ago(q.submittedAt)}</span>
<p>${esc(q.blurb)}</p>${(q.warnings || []).map(w => `<p class="note">${esc(w)}</p>`).join('')}
<p>${q.previewUrl ? `<a href="${esc(q.previewUrl)}" target="_blank" rel="noopener">Play build ${esc(q.version)}</a>` : q.url ? `<a href="${esc(q.url)}" target="_blank" rel="noopener">Open ${esc(q.url)}</a>` : ''}</p>
<div class="acts"><button class="btn" type="button" data-review="approved">Approve</button><input placeholder="Why it isn't approved (the developer sees this)" aria-label="Reason"><button class="btn ghost" type="button" data-review="rejected">Reject</button><span class="msg"></span></div>${hackApproveControl(openHacks)}</div>`).join('') : '<p class="muted">Nothing waiting. A new developer\'s first game shows up here when they publish it.</p>'}
${await adminHackathonQueue(DB)}
<h2>Games</h2>${games.map(g => gameForm(g, studios)).join('')}
${await adminHackathonsSection(DB, games)}
<h2>Game studios</h2>${studiosSection(studios, 'A studio has a name, icon, bio, outside game links and a team. Pick it on a game above and the game page shows the studio\'s icon and links to its studio page.', true)}
${await payoutsEmailSection(DB, env)}
<h2>Developer invites</h2><form class="form" id="invForm" style="flex-direction:row;max-width:620px"><input name="note" placeholder="Who it's for, like Chris" aria-label="Who it's for"><button class="btn" type="submit">Make invite</button></form><div id="invMsg" style="margin:10px 0"></div>`;
  const script = `<script>
${helpersJS('/api/admin')}
const list=s=>s.split(',').map(x=>x.trim()).filter(Boolean);
document.querySelectorAll('.adm[data-slug]').forEach(d=>{const slug=d.dataset.slug,f=d.querySelector('form'),msg=f.querySelector('.msg');
 cropInto(f.coverFile,{aspect:16/9,width:1280,height:720,title:'Crop the cover (16:9)'},u=>{f.querySelector('.prev').innerHTML='<img alt="Cover">';f.querySelector('.prev img').src=u;say(msg,'New cover ready. Press Save.')});
 f.onsubmit=async e=>{e.preventDefault();const x=new FormData(f);say(msg,'Saving...');try{
  const file=f._img;if(file){await api('PUT','/games/'+slug+'/cover',file,file.type||'application/octet-stream');f._img=null}
  const b={title:x.get('title'),developer:x.get('developer'),blurb:x.get('blurb'),tags:list(x.get('tags')||''),color:x.get('color'),devices:x.get('devices'),featured:!!x.get('featured'),socialAccounts:!!x.get('socialAccounts'),studio:x.get('studio')||null};
  if(!file)b.cover=x.get('cover')||null;if(f.url){b.url=x.get('url');b.origins=list(x.get('origins')||'')}
  await api('PATCH','/games/'+slug,b);location.reload()}catch(err){say(msg,err.message,1)}};
 f.querySelector('[data-key]').onclick=async()=>{if(!confirm('Make a new server key for '+slug+'? Any old key stops working.'))return;say(msg,'Working...');try{const r=await api('POST','/games/'+slug+'/server-key',{});const o=f.querySelector('.keyOut');o.innerHTML='<div class="note ok">Server key (shown once, put it only on the game\\'s server): <code></code></div>';o.querySelector('code').textContent=r.key;say(msg,'')}catch(err){say(msg,err.message,1)}};
 f.querySelectorAll('[data-act]').forEach(btn=>btn.onclick=async()=>{say(msg,'Working...');try{const r=await api('POST','/games/'+slug+'/'+btn.dataset.act,{});if(r.live===false&&r.problems&&r.problems.length)say(msg,r.problems.join(' '),1);else location.reload()}catch(err){say(msg,err.message,1)}});
});
document.querySelectorAll('.q').forEach(q=>q.querySelectorAll('[data-review]').forEach(btn=>btn.onclick=async()=>{const msg=q.querySelector('.msg');say(msg,'Working...');try{await api('POST','/games/'+q.dataset.slug+'/review',{status:btn.dataset.review,note:q.querySelector('input').value});location.reload()}catch(err){say(msg,err.message,1)}}));
${STUDIO_JS}
${HACK_ADMIN_JS}
const pe=document.getElementById('payoutsSend');if(pe)pe.onclick=async()=>{const m=document.getElementById('payoutsMsg');if(!confirm('Send the payouts email to '+pe.dataset.n+' developers now?'))return;say(m,'Sending...');try{const r=await api('POST','/developers/welcome',{});say(m,'Sent to '+r.sent.length+'.'+(r.failed.length?' Failed: '+r.failed.map(f=>f.name+' ('+f.reason+')').join(', '):''),r.failed.length?1:0);pe.remove()}catch(err){say(m,err.message,1)}};
document.getElementById('invForm').onsubmit=async e=>{e.preventDefault();const m=document.getElementById('invMsg');try{const r=await api('POST','/invites',{note:new FormData(e.target).get('note')});const link=r.url+r.invite;m.innerHTML='<div class="note ok">Send this link (works once): <code></code></div>';m.querySelector('code').textContent=link}catch(err){m.innerHTML='<div class="note err"></div>';m.firstChild.textContent=err.message}};
</script>`;
  return html(layout({ title: 'Admin', me, robots: 'noindex', body, scripts: '<script src="/crop.js"></script>' + script, analytics: false }));
}
