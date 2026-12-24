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
    const named = { ai: 'keys', keys: 'keys', money: 'money', studios: 'studios', add: 'add', inbox: 'inbox' }[h];
    if (named) return sheet(named);
    const ib = /^inbox=([a-z0-9-]+)$/.exec(h);
    if (ib) { const gs = $('#fbGame'); if (gs) { gs.value = ib[1]; fbApply(); } return sheet('inbox'); }
    const m = /^g=([a-z0-9-]+)(&publish)?/.exec(h);
    if (m && rows.some(r => r.dataset.g === m[1])) {
      pick(m[1], scroll);
      const n = m[2] && $(`.gp[data-g="${m[1]}"] [data-next]`);
      if (n) { n.classList.add('flash'); setTimeout(() => n.classList.remove('flash'), 1400); }
    }
  };
  // Player reports: filter by game, kind and status; save a report's status and reply.
  function fbApply() {
    const g = ($('#fbGame') || {}).value || '', k = ($('#fbKind') || {}).value || '', st = ($('#fbStatus') || {}).value || '';
    let shown = 0;
    $$('.fbi').forEach(li => {
      const on = (!g || li.dataset.game === g) && (!k || li.dataset.kind === k) && (!st || (st === 'open' ? li.dataset.status === 'new' || li.dataset.status === 'seen' : li.dataset.status === st));
      li.hidden = !on; if (on) shown++;
    });
    const none = $('#fbNone'); if (none) none.hidden = shown > 0;
  }
  ['#fbGame', '#fbKind', '#fbStatus'].forEach(id => { const el = $(id); if (el) el.onchange = fbApply; });
  fbApply();
  $$('.fbi [data-fb-save]').forEach(b => b.onclick = async () => {
    const li = b.closest('.fbi'), msg = $('.msg', li), status = $('select', li).value;
    try { await api('POST', '/inbox/' + li.dataset.fb, { status, reply: $('input', li).value }); li.dataset.status = status; const d = $('.newdot', li); if (d && status !== 'new') d.remove(); say(msg, 'Saved'); }
    catch (err) { say(msg, err.message, true); }
  });
  // Opening a new report marks it seen.
  $$('.fbi').forEach(li => li.addEventListener('click', e => {
    if (li.dataset.status !== 'new' || e.target.closest('select,input,button')) return;
    li.dataset.status = 'seen'; $('select', li).value = 'seen'; const d = $('.newdot', li); if (d) d.remove();
    api('POST', '/inbox/' + li.dataset.fb, { status: 'seen' }).catch(() => {});
  }));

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

  // Enter a hackathon (stays off the main site).
  $$('[data-hk-enter]').forEach(b => b.onclick = async () => {
    const m = msgOf(b), hk = $('[data-hk-for="' + b.dataset.hkEnter + '"]').value; b.disabled = true; say(m, 'Entering...');
    try {
      const r = await fetch('/api/hackathons/' + hk + '/enter', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ game: b.dataset.hkEnter }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'That did not work.');
      say(m, 'Sent. It shows in the hackathon once it is approved.'); setTimeout(() => { location.hash = 'g=' + b.dataset.hkEnter; location.reload(); }, 1500); return;
    } catch (err) { say(m, err.message, 1); }
    b.disabled = false;
  });

  $$('[data-hk-out]').forEach(b => b.onclick = async () => {
    if (!confirm('Take this game out of the hackathon? Its votes are deleted. The game itself stays unpublished.')) return;
    const m = msgOf(b); say(m, 'Withdrawing...');
    try {
      const r = await fetch('/api/hackathons/' + b.dataset.hkOut + '/withdraw', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ game: b.dataset.game }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'That did not work.');
      location.hash = 'g=' + b.dataset.game; location.reload();
    } catch (err) { say(m, err.message, 1); }
  });

  // Studio per game.
  $$('[data-studio-for]').forEach(sel => sel.onchange = async () => {
    try { await api('PATCH', '/games/' + sel.dataset.studioFor, { studio: sel.value || null }); location.reload(); } catch (err) { alert(err.message); }
  });

  // Edit details: crop and upload new key art (16:9, 1280x720), then save the fields.
  const ART = { aspect: 16 / 9, width: 1280, height: 720, title: 'Crop your key art (16:9)' };
  const sendArt = (slug, file) => api('PUT', '/games/' + slug + '/cover', file, file.type || 'application/octet-stream');
  $$('[data-cover]').forEach(inp => inp.onchange = async () => {
    const f0 = inp.files[0]; inp.value = ''; if (!f0) return;
    try { const c = await rgCrop(f0, ART); if (!c) return; await sendArt(inp.dataset.cover, c); location.hash = 'g=' + inp.dataset.cover; location.reload(); } catch (err) { alert(err.message); }
  });
  $$('form[data-edit]').forEach(form => {
    const slug = form.dataset.edit, f = form.elements, msg = $('.msg', form), prev = $('.prev', form);
    cropInto(f.coverFile, ART, u => { prev.innerHTML = '<img alt="New key art">'; prev.firstChild.src = u; say(msg, 'New art ready. Press Save.'); });
    f.coin.onchange = () => { $('[data-payout]', form).hidden = !f.coin.checked; };
    // Where it runs: show the link fields for linked games, and say what switching does.
    f.kind.onchange = () => { $('[data-linkf]', form).hidden = f.kind.value !== 'linked'; $('[data-kind-note]', form).hidden = f.kind.value === form.dataset.kind; };
    const list = v => v.split(',').map(x => x.trim()).filter(Boolean);
    form.onsubmit = async e => {
      e.preventDefault(); say(msg, 'Saving...');
      const b = { title: f.title.value, blurb: f.blurb.value, tags: list(f.tags.value), color: f.color.value, devices: f.devices.value, wallet: f.wallet.value,
        scoreLabel: f.scoreLabel.value, scoreOrder: f.scoreOrder.value, multiplayer: f.multiplayer.checked, coin: f.coin.checked, socialAccounts: f.socialAccounts.checked };
      if (f.coin.checked) b.payoutWallet = f.payoutWallet.value.trim();
      if (f.kind.value !== form.dataset.kind) {
        if (f.kind.value === 'linked' && !/^https?:\/\//.test(f.url.value.trim())) { say(msg, 'Add the game link (https://...) for a linked game.', 1); f.url.focus(); return; }
        const row = $(`.row[data-g="${slug}"]`);
        if (row && row.dataset.live === '1' && !confirm('Switching takes the game down until you publish it again. Switch?')) { say(msg, ''); return; }
        b.kind = f.kind.value;
      }
      if (f.kind.value === 'linked') { b.url = f.url.value.trim(); b.origins = list(f.origins.value); if (!b.origins.length && /^https?:\/\//.test(b.url)) b.origins = [new URL(b.url).origin]; }
      try {
        if (form._img) { await sendArt(slug, form._img); form._img = null; }
        else b.cover = f.cover.value.trim();
        await api('PATCH', '/games/' + slug, b);
        location.hash = 'g=' + slug; location.reload();
      } catch (err) { say(msg, err.message, 1); }
    };
  });

  // Delete a game: the button unlocks once the slug is typed.
  $$('[data-del-confirm]').forEach(inp => {
    const b = $(`[data-del-game="${inp.dataset.delConfirm}"]`), m = $('.msg', b.parentNode);
    inp.oninput = () => { b.disabled = inp.value.trim() !== inp.dataset.delConfirm; };
    b.onclick = async () => {
      b.disabled = true; say(m, 'Deleting...');
      try { await api('DELETE', '/games/' + b.dataset.delGame, { confirm: inp.value.trim() }); location.hash = ''; location.reload(); }
      catch (err) { say(m, err.message, 1); b.disabled = false; }
    };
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
      const b = { slug: f.slug.value, title: f.title.value, kind: f.kind.value, tags: f.tags.value.split(',').map(x => x.trim()).filter(Boolean) };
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
