// Home page behaviour: search, category chips, play-type filter, the More menu and the wallet
// dialog filter the cards already on the page. The only server call is the featured streamers
// list (/api/featured-streams), which fills the two featured streamer slots in the hero.
(() => {
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const aliases = (window.RG_HOME && window.RG_HOME.aliases) || {};
  const cards = $$('#grid .gc');
  const q = $('#q');
  const empty = $('#empty');
  const params = new URLSearchParams(location.search);
  const state = { q: '', cat: 'all', pt: null, fresh: params.get('sort') === 'new' };

  const tagsFor = cat => aliases[cat] || [cat];

  function apply() {
    const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
    const want = state.cat === 'all' || state.cat === 'featured' ? null : tagsFor(state.cat);
    let shown = 0;
    for (const c of cards) {
      const tags = (c.dataset.tags || '').split('|');
      const ok = words.every(w => (c.dataset.q || '').includes(w))
        && (!want || want.some(t => tags.includes(t)))
        && (state.cat !== 'featured' || c.dataset.featured === '1')
        && (!state.pt || c.dataset.wallet === state.pt)
        && (!state.fresh || c.dataset.new === '1');
      c.hidden = !ok;
      if (ok) shown++;
    }
    if (empty) empty.hidden = shown > 0;
    // Read out by screen readers (role=status) when the filter or search changes.
    const count = $('#count');
    if (count) count.textContent = shown === 1 ? '1 game' : `${shown} games`;
    sync();
  }

  // Keep the search, category and play type in the link and the tab title, so Back and shared
  // links come back to the same list. replaceState: typing doesn't flood the history.
  const baseTitle = document.title;
  let ready = false;
  function sync() {
    if (!ready) return;
    const p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.cat !== 'all') p.set('cat', state.cat);
    if (state.pt) p.set('pt', state.pt);
    if (state.fresh) p.set('sort', 'new');
    const qs = p.toString();
    history.replaceState(history.state, '', (qs ? '/?' + qs : '/') + location.hash);
    const chip = $(`.chips [data-cat="${CSS.escape(state.cat)}"]`);
    const label = state.cat !== 'all' && chip ? chip.textContent.trim() : '';
    document.title = state.q ? `"${state.q}" · RookieGamers` : label ? `${label} games · RookieGamers` : state.fresh ? 'New games · RookieGamers' : baseTitle;
  }

  function setCat(cat) {
    state.cat = cat;
    for (const b of $$('[data-cat]')) {
      const on = b.dataset.cat === cat;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
    }
    apply();
  }

  function setPT(pt) {
    state.pt = state.pt === pt ? null : pt;
    for (const b of $$('[data-pt]')) b.setAttribute('aria-pressed', b.dataset.pt === state.pt);
    apply();
  }

  // Search, with ⌘K / Ctrl+K and "/" to jump to it.
  q?.addEventListener('input', () => { state.q = q.value.trim(); apply(); });
  q?.addEventListener('keydown', e => { if (e.key === 'Enter') $('#trending')?.scrollIntoView({ block: 'start' }); });
  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) { e.preventDefault(); q?.focus(); q?.select(); }
  });
  const kbd = $('.search kbd');
  if (kbd && !/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) kbd.textContent = 'Ctrl K';

  // Category chips, including the ones in the More menu.
  const moreBtn = $('#moreBtn'), moreList = $('#moreList');
  document.addEventListener('click', e => {
    const chip = e.target.closest('[data-cat]');
    if (chip) {
      setCat(chip.dataset.cat === state.cat && chip.dataset.cat !== 'all' ? 'all' : chip.dataset.cat);
      if (moreList && moreList.contains(chip)) closeMore();
      return;
    }
    if (moreList && !moreList.hidden && !e.target.closest('.more')) closeMore();
  });
  function closeMore() { moreList.hidden = true; moreBtn.setAttribute('aria-expanded', 'false'); }
  moreBtn?.addEventListener('click', () => {
    const open = moreList.hidden;
    moreList.hidden = !open;
    moreBtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && moreList && !moreList.hidden) closeMore(); });

  // Play type: one at a time, click again to clear.
  for (const b of $$('[data-pt]')) b.addEventListener('click', () => setPT(b.dataset.pt));

  // See All Trending clears every filter.
  $('#seeAll')?.addEventListener('click', () => {
    state.q = ''; state.fresh = false; if (q) q.value = '';
    state.pt = null; for (const b of $$('[data-pt]')) b.setAttribute('aria-pressed', 'false');
    setCat('all');
  });

  // Explore Web3: show onchain games (wallet required, or optional if none require one).
  for (const a of $$('[data-goto="web3"]')) a.addEventListener('click', () => {
    const any = cards.some(c => c.dataset.wallet === 'required');
    state.pt = null;
    setPT(any ? 'required' : 'optional');
  });

  // Wallets aren't live yet: explain instead of pretending to connect.
  const dlg = $('#walletDlg');
  $('#walletBtn')?.addEventListener('click', () => (dlg?.showModal ? dlg.showModal() : alert(dlg?.querySelector('p')?.textContent)));
  $('#walletOk')?.addEventListener('click', () => dlg.close());
  dlg?.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  // Deep links: the rail's /?cat=multiplayer and /?sort=new, and any shared /?q=...&cat=...&pt=...
  const cat = (params.get('cat') || '').toLowerCase();
  const pq = (params.get('q') || '').slice(0, 80).trim();
  const ppt = params.get('pt');
  if (pq && q) { q.value = pq; state.q = pq; }
  if (ppt && $$('[data-pt]').some(b => b.dataset.pt === ppt)) setPT(ppt);
  ready = true;
  if (cat && $$('[data-cat]').some(b => b.dataset.cat === cat)) setCat(cat);
  else apply();
  if (pq || ppt) $('#trending')?.scrollIntoView({ block: 'start' });
  if (cat || state.fresh) {
    for (const a of $$('.rail a')) {
      const h = a.getAttribute('href');
      const on = (state.fresh && h === '/?sort=new') || (cat && h === `/?cat=${cat}`);
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    $('#trending')?.scrollIntoView({ block: 'start' });
  }
  // Featured streamers: up to two live Buy Your Friends streams over the hero posters, rotating
  // through everyone live when there are more than two. An empty slot shows the poster.
  const box = $('#streams');
  if (box && window.fetch) {
    let slots = [...box.children];
    const blank = slots.map(a => a.cloneNode(true));
    const poster = a => { const i = slots.indexOf(a), n = blank[i].cloneNode(true); slots[i] = n; return n; };
    let list = [], at = 0, timer = 0;
    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    const fill = (a, s) => {
      a.replaceChildren();
      if (!s) { a.replaceWith(poster(a)); return; }
      a.className = a.className.replace(/\s*slot\b/, '');
      a.target = '_blank'; a.rel = 'noopener';
      a.href = s.url;
      a.setAttribute('aria-label', `${s.name} is live playing Buy Your Friends on Twitch`);
      const pic = el('span', 'pic');
      if (s.thumb) pic.style.backgroundImage = `url("${s.thumb}?t=${Math.floor(Date.now() / 60000)}")`;
      pic.append(el('span', 'live', 'LIVE'));
      if (s.viewers) pic.append(el('span', 'vw', `${s.viewers.toLocaleString()} watching`));
      const tx = el('span', 'tx');
      const go = el('span', 'go', 'Buy Your Friends');
      go.append(el('b', '', 'Watch'));
      tx.append(el('span', 'nm', s.name), el('span', 'tt', s.title), go);
      a.append(pic, tx);
    };
    const show = () => {
      const pick = list.length <= 2 ? list : [list[at % list.length], list[(at + 1) % list.length]];
      [...slots].forEach((a, i) => fill(a, pick[i]));
    };
    const rotate = () => {
      slots.forEach(a => a.classList.add('fade'));
      setTimeout(() => { at = (at + 2) % list.length; show(); slots.forEach(a => a.classList.remove('fade')); }, 450);
    };
    const load = () => fetch('/api/featured-streams').then(r => r.ok ? r.json() : { streams: [] }).then(d => {
      list = Array.isArray(d.streams) ? d.streams.filter(s => s && s.url) : [];
      if (at >= list.length) at = 0;
      show();
      clearInterval(timer);
      if (list.length > 2) timer = setInterval(() => { if (!document.hidden) rotate(); }, 9000);
    }).catch(() => {});
    load();
    setInterval(() => { if (!document.hidden) load(); }, 90000);
  }
})();
