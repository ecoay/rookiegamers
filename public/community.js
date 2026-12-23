/* The community parts of a game page (src/community-pages.js): rating 1-10, reviews and comments,
   the bug report and feedback dialog (also opened by games with rg.feedback.open()), and Find
   players on multiplayer games: match invites, players looking for a match, friends here, playing
   now and regulars. */
(function () {
  const B = window.RG_PLAY;
  if (!B) return;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = '/api/games/' + B.game;
  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    return Object.assign({ ok: r.ok }, j);
  }
  const say = (el, text, ok) => { if (!el) return; el.innerHTML = text ? '<div class="note ' + (ok ? 'ok' : 'err') + '"></div>' : ''; if (text) el.firstChild.textContent = text; };
  const av = p => '<span class="av' + (p.frame ? ' fr-' + esc(p.frame) : '') + '"><img src="' + esc(p.avatar) + '" alt=""></span>';
  const day = t => new Date(t).toISOString().slice(0, 10);

  /* ---------- tabs ---------- */
  document.querySelectorAll('.ctabs [data-tab]').forEach(b => b.onclick = () => {
    document.querySelectorAll('.ctabs [data-tab]').forEach(x => x.setAttribute('aria-selected', String(x === b)));
    document.querySelectorAll('.cmty [data-pane]').forEach(p => { p.hidden = p.dataset.pane !== b.dataset.tab; });
  });
  if (location.hash === '#comments') { const t = document.querySelector('.ctabs [data-tab="comments"]'); if (t) t.click(); }

  /* ---------- rating ---------- */
  const rf = $('#rateForm');
  if (rf) {
    const on = rf.querySelector('[aria-checked="true"]');
    let score = on ? Number(on.dataset.s) : 0;
    rf.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { score = Number(b.dataset.s); rf.querySelectorAll('[data-s]').forEach(x => x.setAttribute('aria-checked', String(x === b))); });
    rf.onsubmit = async e => {
      e.preventDefault();
      if (!score) return say(rf.querySelector('.msg'), 'Pick a score from 1 to 10.');
      const r = await post(base + '/review', { score, text: rf.elements.text.value });
      if (r.ok) { say(rf.querySelector('.msg'), 'Thanks! Your rating counts now.', true); setTimeout(() => location.reload(), 700); } else say(rf.querySelector('.msg'), r.error || 'Couldn\'t save.');
    };
    const del = $('#rateDel');
    if (del) del.onclick = async () => { if (!confirm('Remove your rating?')) return; const r = await post(base + '/review', { remove: true }); if (r.ok) location.reload(); };
  }
  document.addEventListener('click', async e => {
    const h = e.target.closest('[data-hide-review]');
    if (h) { if (!confirm('Hide this review? It stops counting toward the score.')) return; const r = await post(base + '/reviews/' + h.dataset.hideReview + '/hide', { hidden: true }); if (r.ok) h.closest('li').remove(); else alert(r.error || 'Couldn\'t hide it.'); }
  });
  const more = $('#rvMore');
  if (more) more.onclick = async () => {
    const list = $('#rvList'); more.disabled = true;
    const r = await fetch(base + '/reviews?offset=' + list.children.length).then(x => x.json()).catch(() => ({}));
    for (const v of r.reviews || []) {
      const li = document.createElement('li'); li.className = 'rv';
      li.innerHTML = '<a class="cwho" href="/u/' + esc(v.player.id) + '">' + av(v.player) + '<b>' + esc(v.player.name) + '</b><small class="muted">Lv ' + v.player.level + '</small></a><span class="rsc ' + (v.gg ? 'gg' : 'mid') + '">' + v.score + '/10 · ' + (v.gg ? 'GG' : 'Mid') + '</span>' + (v.text ? '<p>' + esc(v.text) + '</p>' : '') + '<small class="muted">' + day(v.at) + '</small>';
      list.append(li);
    }
    more.disabled = false; if (!r.reviews || r.reviews.length < 20) more.remove();
  };

  /* ---------- comments ---------- */
  const cf = $('#cForm');
  if (cf) {
    const replying = cf.querySelector('.replying');
    cf.onsubmit = async e => {
      e.preventDefault();
      const btn = cf.querySelector('button[type=submit]'); btn.disabled = true;
      const r = await post(base + '/comments', { text: cf.elements.text.value, parent: cf.elements.parent.value || undefined });
      btn.disabled = false;
      if (r.ok) location.reload(); else say(cf.querySelector('.msg'), r.error || 'Couldn\'t post.');
    };
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-reply]');
      if (!b) return;
      cf.elements.parent.value = b.dataset.reply;
      const name = b.closest('li').querySelector('.cwho b');
      replying.hidden = false; replying.innerHTML = 'Replying to ' + esc(name ? name.textContent : 'comment') + ' <button class="lnk" type="button">Cancel</button>';
      replying.querySelector('button').onclick = () => { cf.elements.parent.value = ''; replying.hidden = true; };
      cf.elements.text.focus();
    });
  }
  document.addEventListener('click', async e => {
    const d = e.target.closest('[data-del-c],[data-hide-c]');
    if (!d) return;
    const id = d.dataset.delC || d.dataset.hideC;
    if (!confirm(d.dataset.delC ? 'Delete your comment?' : 'Hide this comment?')) return;
    const r = await post('/api/comments/' + id + '/remove');
    if (r.ok) d.closest('li').remove(); else alert(r.error || 'That didn\'t work.');
  });
  const cmore = $('#cMore');
  if (cmore) cmore.onclick = () => { location.href = location.pathname + '#comments'; };

  /* ---------- bug reports and feedback ---------- */
  const dlg = $('#fbDlg');
  let pending = null;
  async function showMine() {
    const box = $('#fbMine');
    if (!box || !B.signedIn) return;
    const r = await fetch(base + '/feedback').then(x => x.json()).catch(() => ({}));
    const list = r.reports || [];
    box.innerHTML = list.length ? '<h4>Your reports</h4><ul class="fbmine">' + list.map(f => '<li><span class="pill">' + esc(f.status) + '</span> <b>' + esc(f.kind) + '</b> <small class="muted">' + day(f.at) + '</small><p>' + esc(f.text.length > 160 ? f.text.slice(0, 160) + '...' : f.text) + '</p>' + (f.reply ? '<p class="reply"><b>Developer:</b> ' + esc(f.reply) + '</p>' : '') + '</li>').join('') + '</ul>' : '';
  }
  function open(o) {
    o = o || {};
    if (!dlg) return Promise.resolve({ ok: false });
    const form = $('#fbForm');
    if (form) {
      const k = form.querySelector('input[name=kind][value="' + (o.kind || 'bug') + '"]'); if (k) k.checked = true;
      form.dataset.extra = o.data ? JSON.stringify(o.data).slice(0, 4000) : '';
      say(form.querySelector('.msg'), '');
    }
    showMine();
    if (!dlg.open) dlg.showModal();
    return new Promise(res => { pending = res; });
  }
  function finish(v) { if (pending) { pending(v); pending = null; } }
  if (dlg) {
    dlg.addEventListener('close', () => finish({ ok: true, sent: false }));
    const close = $('#fbClose'); if (close) close.onclick = () => dlg.close();
    const form = $('#fbForm');
    if (form) form.onsubmit = async e => {
      e.preventDefault();
      const context = { url: location.href.slice(0, 300), ua: navigator.userAgent.slice(0, 300), screen: screen.width + 'x' + screen.height, viewport: innerWidth + 'x' + innerHeight, from: 'game page' };
      if (form.dataset.extra) { try { context.data = JSON.parse(form.dataset.extra); } catch (err) { /* ignore */ } }
      const r = await post(base + '/feedback', { kind: form.elements.kind.value, text: form.elements.text.value, context });
      if (r.ok) { form.elements.text.value = ''; say(form.querySelector('.msg'), r.message || 'Sent. Thanks!', true); const res = pending; pending = null; if (res) res({ ok: true, sent: true, id: r.id }); showMine(); }
      else say(form.querySelector('.msg'), r.error || 'Couldn\'t send.');
    };
    const btn = $('#fbBtn'); if (btn) btn.onclick = () => open();
    if (location.hash === '#feedback') open();
  }
  window.RGFeedback = { open };

  /* ---------- Find players ---------- */
  const fp = $('#fpBody');
  if (!fp) return;
  const stateBtn = p => {
    if (p.me) return '';
    if (p.friend) return '<button class="btn small" type="button" data-inv="' + esc(p.id) + '">Invite</button>';
    if (p.state === 'sent') return '<span class="muted small">Requested</span>';
    if (p.state === 'received') return '<button class="btn small" type="button" data-fr="' + esc(p.id) + '" data-act="accept">Accept</button>';
    return B.signedIn ? '<button class="btn ghost small" type="button" data-fr="' + esc(p.id) + '" data-act="add">Add friend</button>' : '';
  };
  const row = (p, sub, extra, noState) => '<li>' + '<a class="who" href="/u/' + esc(p.id) + '">' + av(p) + '<span><b>' + (p.online ? '<i class="dot" title="Online"></i> ' : '') + esc(p.name) + '</b><small class="muted">' + sub + '</small></span></a><span class="fpa">' + (extra || '') + (noState ? '' : stateBtn(p)) + '</span></li>';
  const joinLink = room => '<a class="btn small" href="/play/' + esc(B.game) + '?room=' + encodeURIComponent(room) + '">Join</a> ';
  const section = (title, items) => items.length ? '<h4>' + title + '</h4><ul class="flist">' + items.join('') + '</ul>' : '';
  const mins = t => Math.max(1, Math.round((t - Date.now()) / 60000));
  async function load() {
    const d = await fetch(base + '/players').then(x => x.json()).catch(() => null);
    if (!d || d.error) { fp.innerHTML = '<p class="muted small">Couldn\'t load players.</p>'; return; }
    const mineLooking = d.me && d.me.looking;
    let h = '';
    h += section('Invites for you', (d.invites || []).map(i => row(i.from, 'wants to play' + (i.text ? ': ' + esc(i.text) : ''), '<button class="btn small" type="button" data-acc="' + esc(i.id) + '">Join</button> <button class="btn ghost small" type="button" data-dec="' + esc(i.id) + '">No thanks</button>', true)));
    h += section('Looking for a match', d.looking.map(p => row(p, (p.me ? 'You · ' : '') + (p.note ? esc(p.note) + ' · ' : '') + mins(p.until) + ' min left' + (p.mutual ? ' · ' + p.mutual + ' mutual' : ''), !p.me && p.room ? joinLink(p.room) : '')));
    const friendsHere = (d.friends || []).filter(f => f.online || f.plays);
    h += section('Your friends', friendsHere.map(f => row(f, f.playingNow ? 'Playing now' : f.online ? 'Online' : 'Plays this')));
    // Each player shows once: looking beats playing now, which beats regulars.
    const shown = new Set(d.looking.map(p => p.id));
    const online = d.online.filter(p => !p.friend && !shown.has(p.id)).slice(0, 8);
    online.forEach(p => shown.add(p.id));
    h += section('Playing now', online.map(p => row(p, 'In the game' + (p.mutual ? ' · ' + p.mutual + ' mutual' : ''))));
    h += section('Regulars', d.regulars.filter(p => !shown.has(p.id)).slice(0, 6).map(p => row(p, p.minutes + ' min this month' + (p.mutual ? ' · ' + p.mutual + ' mutual' : ''))));
    if (!h) h = '<p class="muted small">Nobody here yet. Post that you\'re looking and players who open this game will see you.</p>';
    if (B.signedIn) {
      h += '<form class="lfg" id="lfgForm"><h4>' + (mineLooking ? 'You\'re looking for players' : 'Looking for players?') + '</h4>' +
        '<input name="note" maxlength="80" placeholder="Like: need one more for 2v2" value="' + esc(mineLooking ? mineLooking.note : '') + '">' +
        '<div class="acts"><select name="minutes" aria-label="For how long"><option value="15">15 min</option><option value="30" selected>30 min</option><option value="60">1 hour</option><option value="120">2 hours</option></select>' +
        '<button class="btn small" type="submit">' + (mineLooking ? 'Update' : 'Post') + '</button>' + (mineLooking ? '<button class="btn ghost small" type="button" id="lfgOff">Stop</button>' : '') + '</div>' +
        '<label class="chk small muted"><input type="checkbox" id="fpShow"' + (d.me && d.me.discoverable ? ' checked' : '') + '> Show me in Find players</label><div class="msg"></div></form>';
    } else h += '<p class="muted small"><a href="/signin?next=' + encodeURIComponent('/play/' + B.game) + '">Sign in</a> to find friends to play with.</p>';
    fp.innerHTML = h;
    const lf = $('#lfgForm');
    if (lf) {
      lf.onsubmit = async e => { e.preventDefault(); const r = await post(base + '/looking', { note: lf.elements.note.value, minutes: Number(lf.elements.minutes.value) }); if (r.ok) load(); else say(lf.querySelector('.msg'), r.error); };
      const off = $('#lfgOff'); if (off) off.onclick = async () => { await post(base + '/looking', { off: true }); load(); };
      $('#fpShow').onchange = async e => { await post('/api/me', { discoverable: e.target.checked }); };
    }
  }
  fp.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    b.disabled = true;
    let r;
    if (b.dataset.fr) r = await post('/api/friends', { player: b.dataset.fr, action: b.dataset.act });
    else if (b.dataset.inv) { r = await post(base + '/invites', { player: b.dataset.inv }); if (r.ok) { b.textContent = 'Invited'; return; } }
    else if (b.dataset.acc) { r = await post('/api/invites/' + b.dataset.acc, { action: 'accept' }); if (r.ok) { location.href = '/play/' + B.game + (r.room ? '?room=' + encodeURIComponent(r.room) : ''); return; } }
    else if (b.dataset.dec) r = await post('/api/invites/' + b.dataset.dec, { action: 'decline' });
    else { b.disabled = false; return; }
    if (r && !r.ok) { alert(r.error || 'That didn\'t work.'); b.disabled = false; return; }
    load();
  });
  const rf2 = $('#fpRefresh'); if (rf2) rf2.onclick = load;
  load();
  if (B.signedIn) setInterval(() => { if (document.visibilityState === 'visible') load(); }, 120000);
})();
