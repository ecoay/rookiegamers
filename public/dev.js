/* The developer page (/dev): pick a game from the list to open its panel, filter and search the list,
   open the sheets in the top strip, and the publish, take down, studio, key and add-a-game actions.
   api() and say() come from the inline helpers (src/admin.js helpersJS). */
(() => {
  const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const rows = $$('.row'), panes = $$('.gp');
  let filter = 'all', q = '';

  // Sheets: Add a game, keys and AI, studios, money. One open at a time.
  const closeAll = () => { $$('.sheet').forEach(s => s.hidden = true); $$('[data-sheet]').forEach(b => b.setAttribute('aria-expanded', 'false')); };
  const sheet = (id, toggle) => {
    const el = $('#sheet-' + id);
    if (!el) return;
    const open = toggle ? el.hidden : true;
    closeAll();
    if (!open) return;
    el.hidden = false;
    $$(`[data-sheet="${id}"]`).forEach(b => b.setAttribute('aria-expanded', 'true'));
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (id === 'add') { const f = $('input', el); if (f) f.focus(); }
  };
  $$('[data-sheet]').forEach(b => b.onclick = () => sheet(b.dataset.sheet, true));
  $$('[data-close]').forEach(b => b.onclick = closeAll);

  // The game panel. #g=<slug> opens it; "&publish" also highlights the publish step.
  const pick = (slug, scroll) => {
    rows.forEach(r => r.classList.toggle('on', r.dataset.g === slug));
    panes.forEach(p => p.hidden = p.dataset.g !== slug);
    const p = panes.find(x => x.dataset.g === slug);
    if (p && scroll && !matchMedia('(min-width: 1100px)').matches) p.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const visible = () => rows.filter(r => !r.hidden);
  const apply = () => {
    rows.forEach(r => r.hidden = !((filter === 'all' || (filter === 'live') === (r.dataset.live === '1')) && (!q || r.dataset.q.includes(q))));
    const none = $('#none'); if (none) none.hidden = visible().length > 0;
    const cur = rows.find(r => r.classList.contains('on'));
    if (!cur || cur.hidden) { const v = visible()[0]; if (v) pick(v.dataset.g); else panes.forEach(p => p.hidden = true); }
  };
  $$('[data-f]').forEach(b => b.onclick = () => {
    filter = b.dataset.f;
    $$('[data-f]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
    apply();
  });
  const qi = $('#q'); if (qi) qi.oninput = () => { q = qi.value.trim().toLowerCase(); apply(); };

  const route = scroll => {
    const h = decodeURIComponent(location.hash.slice(1));
    const named = { ai: 'keys', keys: 'keys', money: 'money', studios: 'studios', add: 'add' }[h];
    if (named) return sheet(named);
    const m = /^g=([a-z0-9-]+)(&publish)?/.exec(h);
    if (m && rows.some(r => r.dataset.g === m[1])) {
      pick(m[1], scroll);
      const n = m[2] && $(`.gp[data-g="${m[1]}"] [data-next]`);
      if (n) { n.classList.add('flash'); setTimeout(() => n.classList.remove('flash'), 1400); }
    }
  };
  addEventListener('hashchange', () => route(true));
  if (rows.length) pick(rows[0].dataset.g);
  route(false);

  // Publish and take down.
  const msgOf = b => $('.msg', b.closest('[data-next]'));
  $$('[data-pub]').forEach(b => b.onclick = async () => {
    const m = msgOf(b); b.disabled = true; say(m, 'Publishing...');
    try {
      const r = await api('POST', '/games/' + b.dataset.pub + '/publish', {});
      if (r.live) { say(m, 'Live!'); location.hash = 'g=' + b.dataset.pub; location.reload(); return; }
      if (r.pending) { say(m, r.message || 'Sent for review.'); setTimeout(() => location.reload(), 1800); return; }
      say(m, (r.problems || []).join(' ') || r.error || 'It did not pass the checks.', 1);
    } catch (err) { say(m, err.message, 1); }
    b.disabled = false;
  });
  $$('[data-unpub]').forEach(b => b.onclick = async () => {
    if (!confirm('Take this game down? Players can no longer open it until you publish again.')) return;
    try { await api('POST', '/games/' + b.dataset.unpub + '/unpublish', {}); location.reload(); } catch (err) { say(msgOf(b), err.message, 1); }
  });

  // Studio per game.
  $$('[data-studio-for]').forEach(sel => sel.onchange = async () => {
    try { await api('PATCH', '/games/' + sel.dataset.studioFor, { studio: sel.value || null }); location.reload(); } catch (err) { alert(err.message); }
  });

  // Add a game.
  const add = $('#addForm');
  if (add) {
    const f = add.elements, msg = $('.msg', add), urlRow = $('[data-url]', add);
    f.title.oninput = () => { if (!f.slug.dataset.touched) f.slug.value = f.title.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32); };
    f.slug.oninput = () => f.slug.dataset.touched = 1;
    const kind = () => { urlRow.hidden = f.kind.value !== 'linked'; f.url.required = f.kind.value === 'linked'; };
    f.kind.onchange = kind; kind();
    add.onsubmit = async e => {
      e.preventDefault(); say(msg, 'Adding...');
      const b = { slug: f.slug.value, title: f.title.value, kind: f.kind.value };
      if (f.kind.value === 'linked') b.url = f.url.value;
      try { const r = await api('POST', '/games', b); location.hash = 'g=' + r.game.slug; location.reload(); } catch (err) { say(msg, err.message, 1); }
    };
  }

  // API keys.
  const kf = $('#keyForm');
  if (kf) kf.onsubmit = async e => {
    e.preventDefault();
    const r = await fetch('/api/dev/keys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: kf.elements.label.value }) });
    const j = await r.json(), m = $('#keyMsg');
    m.innerHTML = r.ok ? '<div class="note ok">Your new key (shown once, keep it secret): <code id="newKey"></code></div>' : '<div class="note err"></div>';
    if (r.ok) $('#newKey').textContent = j.key; else m.firstChild.textContent = j.error;
  };
  $$('#sheet-keys [data-del]').forEach(b => b.onclick = async () => {
    await fetch('/api/dev/keys', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefix: b.dataset.del }) });
    location.hash = 'keys'; location.reload();
  });
})();
