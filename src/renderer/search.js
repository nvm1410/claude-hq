// Search in all conversations and notes (src/search.js in main, its worker does the work). The box opens from the
// field above the board or with Ctrl+Shift+F from anywhere; Escape closes it and the focus goes back where it was.
// A result opens:
// - a note: in the Notes panel, at the match;
// - a running tab whose terminal still holds the text: that tab, scrolled to it;
// - anything else (text no longer in the terminal, a paused tab, a closed or earlier conversation): a read-only view of
//   the conversation, over the terminals. Opening a result never starts a session and never types into one: a paused
//   or closed session starts only with the view's own button.
// Enter and Escape act when the key is let go: the focus may move to a terminal, and a held key must not go on into
// Claude (Escape would interrupt it, Enter would send or answer something).
(() => {
  const T = SearchText;
  const FILTERS = [['all', 'All'], ['sessions', 'Sessions'], ['notes', 'Notes']];
  let filter = 'all', limit = 100, seq = 0, timer = null, rows = [], at = 0, shownQ = null, back = null, openQ = '';

  // ------------------------------------------------------------ the box
  const box = h('div', 'hidden'); box.id = 'search'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Search sessions and notes');
  const top = h('div', 'stop'), input = h('input'), chips = h('div', 'schips'), info = h('div', 'sinfo'), list = h('div', 'slist');
  input.type = 'text'; input.placeholder = 'Search all sessions and notes'; input.spellcheck = false; input.maxLength = 500;
  list.setAttribute('role', 'listbox');
  for (const [k, label] of FILTERS) {
    const b = h('button', 'schip' + (k === filter ? ' on' : ''), label); b.dataset.f = k;
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => { filter = k; for (const c of chips.children) c.classList.toggle('on', c.dataset.f === k); fresh(); };
    chips.append(b);
  }
  top.append(input, chips);
  box.append(top, info, list);
  document.body.append(box);

  const isOpen = () => !box.classList.contains('hidden');
  // where the focus is now, as a function that puts it back (the note editor needs its caret too)
  function place() {
    const el = document.activeElement, s = getSelection();
    const keep = el && el.isContentEditable && s.rangeCount ? [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] : null;
    return () => {
      if (!el || el === document.body || !el.isConnected || !el.offsetParent) { focusTerm(S.activeTabId); return; }
      el.focus({ preventScroll: true });
      if (keep && keep[0].isConnected && keep[2].isConnected) try { getSelection().setBaseAndExtent(...keep); } catch {}
    };
  }
  function open() {
    if (!S || document.querySelector('.modal-back')) return;
    hideMenu();
    if (!isOpen()) {
      if (!box.contains(document.activeElement) && !convo.contains(document.activeElement)) back = place();
      box.classList.remove('hidden');
    }
    input.focus(); input.select();
    fresh(); // with nothing typed yet too: the reading starts now, not at the first letter
  }
  function close(refocus) {
    if (!isOpen()) return;
    box.classList.add('hidden'); clearTimeout(timer); seq++;
    if (!refocus) return;
    if (convoOpen()) convo.focus({ preventScroll: true }); else if (back) back();
  }

  // ------------------------------------------------------------ asking
  function fresh() { limit = 100; at = 0; list.scrollTop = 0; return ask(); }
  async function ask() {
    clearTimeout(timer);
    const my = ++seq, q = input.value;
    let r; try { r = await hq.search(q, { filter, limit }); } catch (e) { r = { error: String(e.message || e) }; }
    if (my !== seq || !isOpen()) return;
    shownQ = q;
    if (r.error) { rows = []; draw(q, { error: r.error }); return; }
    rows = r.results; at = Math.min(at, Math.max(0, rows.length - 1));
    draw(q, r);
    if (r.reading) timer = setTimeout(ask, 250); // still reading the conversations: ask again for the rest
  }
  input.oninput = () => { clearTimeout(timer); seq++; timer = setTimeout(fresh, 90); };

  const num = (n) => n.toLocaleString('en-US');
  const icon = (src) => (src && src.role === 'lead' ? '★ ' : src && src.role === 'assistant' ? '◆ ' : '');
  const speaker = (who, src) => ({ user: 'You', lead: 'Team Lead', hq: 'Claude HQ (automatic)', session: 'another session' }[who] || (src && src.role === 'lead' ? 'Team Lead' : src && src.role === 'assistant' ? 'Assistant' : 'Claude'));
  const when = (t) => (t ? new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(new Date(t).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }) : '');
  const stateOf = (src) => (src.kind === 'tab' ? '' : src.kind === 'closed' || src.kind === 'closed-lead' ? 'closed' : 'earlier conversation');

  function draw(q, r) {
    const typed = !!q.trim();
    info.className = 'sinfo' + (r.error ? ' bad' : '');
    const reading = r.reading ? `Reading the conversations… ${r.reading.done} of ${r.reading.total}` : '';
    const found = !typed ? '' : !r.total ? (reading ? '' : `Nothing found for "${q.trim()}"${filter === 'all' ? '' : filter === 'notes' ? ' in your notes' : ' in the sessions'}.`)
      : `${num(r.total)} result${r.total === 1 ? '' : 's'}, newest first`;
    info.textContent = r.error ? r.error : [found, reading].filter(Boolean).join(' · ') || 'Type to search. Capital letters and missing accents don\'t matter.';
    const keep = list.scrollTop;
    list.replaceChildren();
    rows.forEach((x, i) => {
      const b = h('div', 'sres' + (i === at ? ' on' : '')); b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === at));
      const head = h('div', 'shead');
      if (x.kind === 'note') head.append(h('span', 'skind', 'Note'), h('span', 'sname', x.title), h('span', 'smeta', [x.archived && 'archived', 'edited ' + when(x.at)].filter(Boolean).join(' · ')));
      else head.append(h('span', 'sname', icon(x.src) + x.src.name), h('span', 'smeta', [speaker(x.who, x.src), when(x.at), stateOf(x.src), x.n > 1 && `${x.n >= 100 ? '100+' : x.n} matches`].filter(Boolean).join(' · ')));
      const sn = h('div', 'ssnip'); sn.append(x.pre); if (x.hit) sn.append(h('mark', null, x.hit)); sn.append(x.post);
      b.append(head, sn);
      if (x.more) b.append(h('div', 'smeta', `${x.more} more match${x.more === 1 ? '' : 'es'} further down in this note`));
      b.onmousedown = (e) => e.preventDefault(); // the focus stays in the box until the result opens
      b.onmousemove = () => { if (at !== i) { at = i; mark(false); } };
      b.onclick = () => openResult(x, q);
      list.append(b);
    });
    if (r.total > rows.length && rows.length) {
      const m = h('button', 'smore', `Show more (${num(r.total - rows.length)} left)`);
      m.onmousedown = (e) => e.preventDefault(); m.onclick = () => { limit = Math.min(1000, limit + 200); ask(); };
      if (limit < 1000) list.append(m); else list.append(h('div', 'smeta send', 'Only the newest 1,000 are shown. Add a word to narrow the search.'));
    }
    list.scrollTop = keep;
  }
  function mark(scroll) {
    [...list.querySelectorAll('.sres')].forEach((e, i) => { e.classList.toggle('on', i === at); e.setAttribute('aria-selected', String(i === at)); if (i === at && scroll) e.scrollIntoView({ block: 'nearest' }); });
  }

  let down = null; // Enter or Escape pressed here and not let go yet
  box.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // an input method (Vietnamese Telex) is using the key
    if (e.key === 'Escape' || (e.key === 'Enter' && e.target === input)) { e.preventDefault(); if (!e.repeat) down = e.key; return; }
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 }[e.key];
    if (step && rows.length) { e.preventDefault(); at = Math.max(0, Math.min(rows.length - 1, at + step)); mark(true); }
  });
  box.addEventListener('keyup', (e) => {
    if (e.key !== down) return;
    down = null;
    if (e.key === 'Escape') return close(true);
    const go = () => { if (isOpen() && shownQ === input.value && rows[at]) openResult(rows[at], shownQ); };
    if (shownQ === input.value) go(); else fresh().then(go); // Enter before the results of the last letters came
  });
  // a click anywhere else closes it; the focus goes where the click puts it
  addEventListener('mousedown', (e) => { if (isOpen() && !box.contains(e.target) && !bar.contains(e.target)) close(false); }, true);
  // from anywhere: a terminal, the note editor, quick capture (before any of them sees the key)
  addEventListener('keydown', (e) => {
    if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey || !(e.code === 'KeyF' || e.key.toLowerCase() === 'f')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (!e.repeat) open();
  }, true);
  const bar = $('#searchBar');
  bar.onmousedown = (e) => e.preventDefault(); // the focus stays where it was, so Escape can give it back
  bar.onclick = () => open();

  // ------------------------------------------------------------ opening a result
  const running = (t) => !!t && !['paused', 'exited'].includes(t.live);
  let opening = false;
  async function openResult(x, q) {
    if (opening) return;
    opening = true;
    try {
      if (x.kind === 'note') return openNote(x, q);
      const p = await hq.searchPage(x.key, x.i, 'at');
      if (!p || p.error || !p.msgs[x.i - p.from]) { toast(p && p.error ? p.error : 'That conversation is no longer on this PC.'); return; }
      const msg = p.msgs[x.i - p.from], hit = T.findAll(msg.text, T.query(q), 1)[0] || [0, 0];
      const t = p.src.kind === 'tab' && S.tabs.find((y) => y.id === p.src.tabId);
      if (t && running(t) && inTerminal(t.id, msg.text, hit)) { close(false); closeConvo(); goTerminal(t.id, msg.text, hit); return; }
      close(false);
      openQ = q;
      showConvo(p, x.i, q);
    } finally { opening = false; }
  }
  function openNote(x, q) {
    if (x.archived) { close(false); return showArchived(x, q); }
    close(false);
    closeConvo();
    showSection('notes', true);
    if (!Notes.openAt(x.id, q, x.i)) toast('That note is gone.');
  }

  // the rows of the terminal's scrollback, and where the text stands in them
  function inTerminal(id, text, hit) {
    const x = terms.get(id); if (!x) return null;
    const b = x.term.buffer.active, rowsOf = [];
    for (let i = 0; i < b.length; i++) { const l = b.getLine(i); rowsOf.push(l ? l.translateToString(true) : ''); }
    return T.locate(rowsOf, text, hit[0], hit[1]);
  }
  function goTerminal(id, text, hit) {
    if (S.activeTabId !== id) hq.activate(id);
    const t0 = Date.now();
    const go = () => {
      if (S.activeTabId !== id) { if (Date.now() - t0 < 3000) setTimeout(go, 30); return; }
      // once more, now that it is in front: Claude may have written in between
      requestAnimationFrame(() => setTimeout(() => {
        const x = terms.get(id), w = x && inTerminal(id, text, hit);
        if (!x) return;
        focusTerm(id);
        if (!w) return;
        x.term.scrollToLine(Math.max(0, w.from - Math.floor(x.term.rows / 3)));
        flash(x.term, w);
      }, 60));
    };
    go();
  }
  // the rows of the match are tinted for a few seconds (a decoration, not a selection: a selection changes what
  // Backspace does)
  function flash(term, w) {
    const b = term.buffer.active, made = [];
    for (let r = w.from; r <= Math.min(w.to, w.from + 20); r++) {
      const m = term.registerMarker(r - (b.baseY + b.cursorY)); if (!m) continue;
      const d = term.registerDecoration({ marker: m, x: 0, width: term.cols, backgroundColor: '#5c4a1e', layer: 'bottom' });
      made.push(m); if (d) made.push(d);
    }
    setTimeout(() => made.forEach((d) => d.dispose()), 5000);
  }

  // ------------------------------------------------------------ the read-only conversation
  const convo = h('div', 'hidden'); convo.id = 'convo'; convo.tabIndex = -1;
  const chead = h('div', 'chead'), cbody = h('div', 'cbody');
  convo.append(chead, cbody);
  $('#terms').append(convo);
  let C = null; // { key, src, from, to, total, q, tab: the tab in front when it opened }
  const convoOpen = () => !convo.classList.contains('hidden');
  function closeConvo(refocus) {
    if (!convoOpen()) return;
    convo.classList.add('hidden'); cbody.replaceChildren(); C = null;
    if (refocus) { if (back) back(); else focusTerm(S.activeTabId); }
  }
  // a button that acts when the key is let go (see the top)
  function button(text, title, cls, fn) {
    const b = h('button', cls, text); b.title = title;
    let d = false;
    b.onclick = (e) => { if (e.detail > 0) fn(); };
    b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); d = true; } };
    b.onkeyup = (e) => { if (d && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); d = false; fn(); } };
    return b;
  }
  function bodyOf(text, q) {
    const d = h('div', 'ctext'), c = T.query(q); let i = 0;
    for (const [a, b] of T.findAll(text, c, 2000)) { if (b <= a) continue; d.append(text.slice(i, a), h('mark', null, text.slice(a, b))); i = b; }
    d.append(text.slice(i));
    return d;
  }
  function message(m, i) {
    const e = h('div', 'cmsg ' + (m.who === 'user' ? 'me' : m.who)); e.dataset.i = i;
    const w = h('div', 'cwho', speaker(m.who, C.src)); w.append(h('span', 'cwhen', when(m.at)));
    e.append(w, bodyOf(m.text, C.q));
    return e;
  }
  function headOf(name, meta, ...buttons) {
    const t = h('div', 'cttl'); t.append(h('div', 'cname', name), h('div', 'cmeta', meta));
    chead.replaceChildren(t, ...buttons.filter(Boolean),
      button('Results', 'Back to the search results', '', () => { input.value = openQ; open(); }),
      button('✕', 'Close this view (Esc)', 'cx', () => closeConvo(true)));
  }
  function show(target) {
    convo.classList.remove('hidden');
    convo.focus({ preventScroll: true });
    const m = target && (target.querySelector('mark') || target);
    if (m) { m.classList.add('now'); m.scrollIntoView({ block: 'center' }); }
  }
  function showConvo(p, i, q) {
    const s = p.src, t = s.kind === 'tab' && S.tabs.find((y) => y.id === s.tabId), lead = S.tabs.find((y) => y.role === 'lead');
    C = { key: s.key, src: s, from: p.from, to: p.to, total: p.total, q, tab: S.activeTabId };
    const go = t ? button('Go to this tab', running(t) ? 'Open this session\'s tab' : 'Open this session\'s tab. It is paused, so this starts it again, as a click on its tab does.', 'primary', () => { const id = t.id; closeConvo(); hq.activate(id); setTimeout(() => focusTerm(id), 50); })
      : s.kind === 'closed' ? button('Reopen this session', 'Bring this closed session back as a tab and start it again with its conversation', 'primary', () => { closeConvo(); hq.reopenClosed(s.tabId); })
      : s.kind === 'closed-lead' ? button('Reopen the Team Lead', 'Bring the Team Lead\'s tab back and start it again with its conversation', 'primary', () => { closeConvo(); hq.restoreLead(); })
      : s.role === 'lead' && lead ? button('Go to the Team Lead', 'Open the Team Lead\'s tab, which now holds a newer conversation', '', () => { closeConvo(); hq.activate(lead.id); setTimeout(() => focusTerm(lead.id), 50); }) : null;
    const meta = s.kind === 'tab' ? 'Read only. This part is no longer in the tab\'s terminal.' : s.kind === 'closed' || s.kind === 'closed-lead' ? `Read only. Closed ${when(s.at)}.` : 'Read only. An earlier conversation.';
    headOf(icon(s) + s.name, t && !running(t) ? 'Read only. This session is paused.' : meta, go);
    cbody.replaceChildren(...p.msgs.map((m, k) => message(m, p.from + k)));
    show(cbody.querySelector(`[data-i="${i}"]`));
    more();
  }
  async function showArchived(x, q) {
    const n = Notes.get(x.id); if (!n) { toast('That note is gone.'); return; }
    openQ = q;
    C = { key: null, src: null, q, tab: S.activeTabId };
    headOf(n.title, 'Read only. An archived note.', button('Restore this note', 'Put it back among your open notes', 'primary', () => { closeConvo(); showSection('notes', true); Notes.restore(x.id); }));
    const e = h('div', 'cmsg note'); e.append(bodyOf(n.text, q)); cbody.replaceChildren(e);
    show(null);
    const m = e.querySelectorAll('mark')[Math.max(0, x.i)]; if (m) { m.classList.add('now'); m.scrollIntoView({ block: 'center' }); }
  }
  // the rest of the conversation comes in as it is scrolled to
  let loading = false;
  async function more() {
    if (loading || !C || !C.key) return;
    const up = C.from > 0 && cbody.scrollTop < 400, dn = C.to < C.total && cbody.scrollHeight - cbody.scrollTop - cbody.clientHeight < 400;
    if (!up && !dn) return;
    loading = true;
    const mine = C;
    let p = null; try { p = await hq.searchPage(C.key, up ? C.from : C.to - 1, up ? 'before' : 'after'); } catch {}
    loading = false;
    if (C !== mine) return more();
    if (!p || p.error || !p.msgs.length) return;
    const els = p.msgs.map((m, k) => message(m, p.from + k));
    if (up) { const h0 = cbody.scrollHeight, t0 = cbody.scrollTop; cbody.prepend(...els); C.from = p.from; cbody.scrollTop = t0 + cbody.scrollHeight - h0; }
    else { cbody.append(...els); C.to = p.to; C.total = p.total; }
    more();
  }
  cbody.addEventListener('scroll', () => more());
  let cdown = false;
  convo.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); if (!e.repeat) cdown = true; return; }
    const by = { ArrowDown: 60, ArrowUp: -60, PageDown: cbody.clientHeight * .9, PageUp: -cbody.clientHeight * .9, Home: -1e9, End: 1e9 }[e.key];
    if (by && !e.ctrlKey) { e.preventDefault(); cbody.scrollTop += by; }
  });
  convo.addEventListener('keyup', (e) => { if (e.key === 'Escape' && cdown) { cdown = false; closeConvo(true); } });

  // called by render() and focusTerm() (app.js): another tab, or the terminal under the view, was asked for
  window.Search = {
    open,
    refresh: () => { if (C && S.activeTabId !== C.tab) closeConvo(); },
    toTerminal: () => closeConvo(),
  };
})();
