/* Notes tab: Notepad-style note tabs over a live markdown editor, quick capture (Ctrl+Shift+N),
   and "Send to…" a session. Main owns the files; every edit is sent to main, which writes it. */
const Notes = (() => {
  const $n = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let N = null;               // { dir, order, active, cursors, notes: Map(id -> {id,title,archived,archivedAt,text}) }
  let ed = null;
  const hists = new Map();    // per-note undo history
  let view = 'note';          // 'note' | 'playbook'
  let shown = false, booted = false;
  let cursorTimer = null;
  let hoverLi = -1, hoverHide = null;
  const extra = { views: {} }; // other views (Playbook) register here

  // ------------------------------------------------------------ boot
  async function init() {
    const snap = await hq.notesInit();
    load(snap);
    build();
    openNote(N.active, true);
    hq.onNotesTick((tabId, at) => applyTick(tabId, at));
    booted = true;
    // the app may have rendered before this script ran: render again now that Notes exists
    // (Notes is a column beside the terminal now: it never takes the focus on its own, the terminal keeps it)
    if (typeof S !== 'undefined' && S) { lastActive = null; render(); }
  }
  function load(snap) {
    N = { dir: snap.dir, order: snap.order, active: snap.active, cursors: snap.cursors || {}, notes: new Map() };
    for (const n of snap.notes) N.notes.set(n.id, n);
  }
  function cur() { return N && N.notes.get(N.active); }

  function build() {
    const v = $n('#notesView');
    v.replaceChildren();
    const bar = el('div', 'ntabs'); bar.id = 'ntabs';
    const tools = el('div', 'ntools'); tools.id = 'ntools';
    const B = (label, title, fn, cls) => { const b = el('button', cls || null, label); b.title = title; b.onmousedown = (e) => { e.preventDefault(); fn(); }; return b; };
    tools.append(
      B('B', 'Bold (Ctrl+B)', () => ed.wrap('**'), 'tb-b'),
      B('I', 'Italic (Ctrl+I)', () => ed.wrap('*'), 'tb-i'),
      B('H', 'Heading (Ctrl+H cycles, Ctrl+Alt+1/2/3)', () => ed.heading()),
      B('•', 'Bullet list (Ctrl+Shift+8)', () => ed.bullet()),
      B('☐', 'Checkbox (Ctrl+Shift+9, Ctrl+Enter ticks)', () => ed.toggleCheck()),
      B('</>', 'Inline code (Ctrl+E)', () => ed.wrap('`'), 'tb-c'),
      B('🔗', 'Link (Ctrl+K)', () => ed.link()),
      el('span', 'grow'),
      B('▶ Send note to…', 'Send the whole note to the Team Lead or a session', () => sendMenu(null, 'note')),
    );
    const wrap = el('div', 'nedwrap'); wrap.id = 'nedwrap';
    const sendBtn = el('button', 'nsend hidden', '▶ Send to…'); sendBtn.id = 'nsend';
    sendBtn.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
    sendBtn.onclick = (e) => {
      e.stopPropagation();
      const r = sendBtn.getBoundingClientRect();
      if (sendBtn.dataset.mode === 'line') sendMenu(+sendBtn.dataset.li, 'line', r);
      else sendMenu(null, 'selection', r);
    };
    sendBtn.onmouseenter = () => clearTimeout(hoverHide);
    wrap.append(sendBtn);
    ed = new MdEditor(wrap, {
      onChange: (t) => { const n = cur(); if (!n) return; n.text = t; hq.notesSet(n.id, t); },
      onCursor: (pos) => { const n = cur(); if (!n) return; N.cursors[n.id] = pos; clearTimeout(cursorTimer); cursorTimer = setTimeout(() => hq.notesCursor(n.id, pos), 400); },
      onHover: (li, ln) => hover(li, ln),
      onSelect: (s, e) => selectBtn(s, e),
      onOpenTab: (tabId) => { if (S.tabs.some((t) => t.id === tabId)) { hq.activate(tabId); setTimeout(() => focusTerm(tabId), 30); } else toast('That session is closed.'); },
      onOpenUrl: (u) => hq.openUrl(u),
    });
    const other = el('div', 'nother hidden'); other.id = 'nother';
    v.append(bar, tools, wrap, other);
    renderBar();
  }

  // ------------------------------------------------------------ note tabs
  let dragNote = null, barSig = '', revealedKey = null;
  function renderBar() {
    const bar = $n('#ntabs'); if (!bar || bar.querySelector('input')) return;
    // only rebuild when the tabs themselves changed, so a click never replaces the element being double-clicked
    const sig = JSON.stringify([Object.entries(extra.views).map(([k, x]) => [k, x.label, x.badge ? x.badge() : '']), N.order.map((id) => [id, (N.notes.get(id) || {}).title]), [...N.notes.values()].filter((n) => n.archived).length]);
    if (sig === barSig) {
      for (const t of bar.querySelectorAll('.ntab')) t.classList.toggle('active', t.dataset.key === (view === 'note' ? N.active : view));
      // same tabs: scroll only when the active tab changed (this runs on every app update, and a strip scrolled
      // by hand with the wheel must stay where it was)
      revealActive(bar.querySelector('.ntscroll'), false);
      return;
    }
    barSig = sig;
    // only the tabs scroll sideways; +, Archived and « stay pinned at the right, like the session tab bar
    const keep = bar.querySelector('.ntscroll') ? bar.querySelector('.ntscroll').scrollLeft : 0;
    const strip = tabStrip(el('div', 'ntscroll'));
    bar.replaceChildren(strip);
    for (const [key, x] of Object.entries(extra.views)) {
      const t = el('div', 'ntab pinned' + (view === key ? ' active' : '')); t.dataset.key = key;
      t.append(el('span', 'nm', x.label));
      if (x.badge && x.badge()) t.append(el('span', 'nbadge', x.badge()));
      t.title = x.title || '';
      t.onclick = () => setView(key);
      strip.append(t);
    }
    for (const id of N.order) {
      const n = N.notes.get(id); if (!n) continue;
      const t = el('div', 'ntab' + (view === 'note' && id === N.active ? ' active' : '')); t.dataset.key = id;
      const nm = el('span', 'nm', n.title);
      const x = el('button', 'x', '✕'); x.title = 'Close (archives the note; restore it from Archived)';
      x.onclick = (e) => { e.stopPropagation(); archive(id); };
      t.append(nm, x);
      t.title = n.title + '\nDouble-click to rename · drag to reorder';
      t.onclick = () => { if (view === 'note' && id === N.active) return; setView('note', true); openNote(id); };
      t.ondblclick = () => renameNote(t, n);
      t.onauxclick = (e) => { if (e.button === 1) archive(id); };
      t.oncontextmenu = (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, [['Rename', () => renameNote(t, n)], ['▶ Send note to…', () => { openNote(id); sendMenu(null, 'note', { left: e.clientX, bottom: e.clientY }); }], ['Open notes folder', () => hq.openPath(N.dir)], null, ['Close (archive)', () => archive(id)]]); };
      t.draggable = true;
      t.ondragstart = (e) => { dragNote = id; e.dataTransfer.effectAllowed = 'move'; };
      t.ondragover = (e) => { if (dragNote) { e.preventDefault(); t.classList.add('dragover'); } };
      t.ondragleave = () => t.classList.remove('dragover');
      t.ondrop = (e) => {
        e.preventDefault(); t.classList.remove('dragover');
        if (dragNote && dragNote !== id) {
          const to = N.order.indexOf(id);
          N.order = N.order.filter((x) => x !== dragNote); N.order.splice(to, 0, dragNote);
          hq.notesMove(dragNote, to); renderBar();
        }
        dragNote = null;
      };
      strip.append(t);
    }
    const add = el('button', 'nadd', '+'); add.title = 'New note';
    add.onclick = async () => {
      const r = await hq.notesCreate('Untitled');
      load(r.snap); view = 'note'; setView('note', true); openNote(r.id, false, true); renderBar();
      const t = [...$n('#ntabs').querySelectorAll('.ntab')].find((x) => x.classList.contains('active'));
      if (t) renameNote(t, N.notes.get(r.id));
    };
    bar.append(add);
    const arch = archived();
    const ab = el('button', 'narch', `Archived (${arch.length}) ▾`);
    ab.title = 'Restore an archived note, or delete archived notes for good';
    ab.disabled = !arch.length;
    ab.onclick = () => archMenu();
    bar.append(ab);
    const hide = el('button', 'hide-col', '«'); hide.title = 'Hide notes (Ctrl+Alt+B; 📝 in the tab bar brings them back)';
    hide.onclick = () => toggleCol('notes', false);
    bar.append(hide);
    strip.scrollLeft = keep;
    revealActive(strip, true);
  }
  // ------------------------------------------------------------ archived notes: restore, or delete for good
  function archived() { return [...N.notes.values()].filter((n) => n.archived).sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0)); }
  function archMenu() {
    const ab = $n('#ntabs .narch'), arch = archived();
    if (!ab || !arch.length) return;
    const r = ab.getBoundingClientRect();
    const items = arch.map((n) => [`↺ ${n.title}   ·   ${n.archivedAt ? new Date(n.archivedAt).toLocaleDateString() : ''}`, () => restore(n.id),
      { label: '✕', title: `Delete "${n.title}" for good`, fn: () => deleteArchived([n]) }]);
    items.push(null, [`🗑 Clear all archived (${arch.length})…`, () => deleteArchived(arch)]);
    showMenu(r.left, r.bottom + 2, items);
  }
  async function deleteArchived(list) {
    const one = list.length === 1;
    const title = one ? `Delete "${list[0].title}" for good?` : `Delete all ${list.length} archived notes for good?`;
    const body = (one ? '1 archived note will be deleted. Its .md file is' : `${list.length} archived notes will be deleted. Their .md files are`) +
      ' removed from the notes\\archive folder and cannot be restored. Open notes and the Playbook are not touched.';
    if (await modal(title, body, [one ? 'Delete' : `Delete ${list.length} notes`, 'Cancel']) !== 0) return;
    let r;
    if (one) { r = await hq.notesDelete(list[0].id); r.deleted = r.ok ? 1 : 0; r.failed = r.ok ? 0 : 1; }
    else r = await hq.notesClearArchived();
    load(r.snap); barSig = ''; renderBar();
    toast(r.failed ? `Deleted ${r.deleted}; ${r.failed} could not be deleted (see the log).` : `Deleted ${r.deleted} archived note${r.deleted === 1 ? '' : 's'}.`);
    if (one && archived().length) archMenu(); // keep the menu open to delete the next one
  }

  // scroll the tab strip (only the strip) so the active tab is fully visible
  function revealActive(strip, always) {
    const key = view === 'note' ? N.active : view;
    if (!strip || (!always && key === revealedKey)) return;
    revealedKey = key;
    revealIn(strip, strip.querySelector('.ntab.active'));
  }
  function renameNote(t, n) {
    const nm = t.querySelector('.nm');
    const inp = el('input'); inp.value = n.title;
    nm.replaceWith(inp); inp.focus(); inp.select();
    revealIn(t.parentElement, t); // the input is wider than the name: keep the whole tab in view
    let finished = false;
    const done = async (ok) => {
      if (finished) return; finished = true;
      if (ok && inp.value.trim() && inp.value.trim() !== n.title) { const snap = await hq.notesRename(n.id, inp.value.trim()); load(snap); }
      inp.remove(); barSig = ''; renderBar();
      if (ok) ed.focus();
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); };
    inp.onblur = () => done(true);
    inp.onclick = (e) => e.stopPropagation();
    inp.ondblclick = (e) => e.stopPropagation();
  }
  function openNote(id, initial, noFocus) {
    const n = N.notes.get(id); if (!n || n.archived) return;
    const prev = cur();
    if (prev && ed && !initial && prev.id !== id) hists.set(prev.id, ed.hist);
    N.active = id;
    hq.notesActive(id);
    const h = ed.setDoc(n.text, N.cursors[id] || 0, hists.get(id));
    hists.set(id, h);
    hideSend();
    renderBar();
    if (shown && !initial && !noFocus) setTimeout(() => ed.focus(), 0);
  }
  async function archive(id) {
    const n = N.notes.get(id);
    const snap = await hq.notesArchive(id);
    load(snap);
    if (view === 'note') openNote(N.active);
    renderBar();
    toast(`Archived "${n.title}".`, 'Undo', () => restore(id));
  }
  async function restore(id) {
    const snap = await hq.notesRestore(id);
    load(snap); setView('note'); openNote(id); renderBar();
  }
  function setView(v, noFocus) {
    view = v;
    const other = $n('#nother');
    const isNote = v === 'note';
    $n('#nedwrap').classList.toggle('hidden', !isNote);
    $n('#ntools').classList.toggle('hidden', !isNote);
    other.classList.toggle('hidden', isNote);
    if (!isNote && extra.views[v]) extra.views[v].render(other);
    renderBar();
    if (isNote && !noFocus) setTimeout(() => ed.focus(), 0);
  }

  // ------------------------------------------------------------ Send to…
  function hover(li, ln) {
    clearTimeout(hoverHide);
    const btn = $n('#nsend');
    if (btn.dataset.mode === 'sel') return;
    if (li < 0 || !ln || !MdEditor.RX.task.test(ed.lines[li] || '')) { hoverHide = setTimeout(hideSend, 250); return; }
    hoverLi = li;
    btn.dataset.mode = 'line'; btn.dataset.li = li;
    btn.textContent = '▶ Send to…';
    btn.style.top = (ln.offsetTop + 1) + 'px'; btn.style.left = ''; btn.style.right = '14px';
    btn.classList.remove('hidden');
  }
  function selectBtn(s, e) {
    const btn = $n('#nsend');
    if (s === e) { if (btn.dataset.mode === 'sel') hideSend(); return; }
    const sel = getSelection(); if (!sel.rangeCount) return;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    const w = $n('#nedwrap'), wr = w.getBoundingClientRect();
    btn.dataset.mode = 'sel';
    btn.textContent = '▶ Send selection to…';
    btn.style.top = (r.bottom - wr.top + w.scrollTop + 4) + 'px';
    btn.style.left = Math.max(8, Math.min(r.left - wr.left, wr.width - 190)) + 'px'; btn.style.right = '';
    btn.classList.remove('hidden');
  }
  function hideSend() { const b = $n('#nsend'); if (b) { b.classList.add('hidden'); b.dataset.mode = ''; } }

  const CHIP = /\s*\[→ [^\]]*\]\(hq:tab\/[0-9a-f]+\/\d+\)/g;
  function cleanTask(line) { return line.replace(CHIP, '').replace(/^\s*[-*+] \[[ xX]\]\s*/, '').trim(); }

  function sendMenu(li, mode, rect) {
    const n = cur(); if (!n) return;
    let text = '';
    if (mode === 'line') text = cleanTask(ed.lines[li] || '');
    else if (mode === 'selection') { const [a, f] = ed.sel(); text = ed.text().slice(Math.min(a, f), Math.max(a, f)).replace(CHIP, '').trim(); }
    else text = n.text.replace(CHIP, '').trim();
    if (!text) { toast('Nothing to send.'); return; }
    const lineSrc = mode === 'line' ? ed.lines[li] : null;
    const items = [];
    const lead = S.tabs.find((t) => t.role === 'lead');
    items.push(['★ Team Lead — as a new task', () => send(lead ? lead.id : 'lead', text, mode, li, lineSrc, n)]);
    const others = S.tabs.filter((t) => t.role !== 'lead');
    if (others.length) items.push(null);
    for (const t of others) items.push([`${t.name}   ·   ${liveText(t.live)}`, () => send(t.id, text, mode, li, lineSrc, n)]);
    const x = rect ? rect.left : innerWidth / 2, y = rect ? rect.bottom + 2 : 120;
    showMenu(x, y, items);
  }
  async function send(target, text, mode, li, lineSrc, note) {
    const isLead = target === 'lead' || (S.tabs.find((t) => t.id === target) || {}).role === 'lead';
    const head = isLead ? `New task from my notes ("${note.title}"):` : `From my notes ("${note.title}"):`;
    const msg = mode === 'line' || !text.includes('\n') ? `${head} ${text}` : `${head}\n\n${text}`;
    const r = await hq.notesSend(target, msg);
    if (!r || !r.ok) { toast(r && r.error ? r.error : 'Could not send.'); return; }
    hideSend();
    if (mode === 'line' && note.id === N.active && view === 'note') {
      // find the line again (the note may have changed while the menu was open)
      let i = ed.lines[li] === lineSrc ? li : ed.lines.indexOf(lineSrc);
      if (i >= 0) {
        const name = r.name.replace(/[[\]()]/g, '');
        ed.replaceLine(i, ed.lines[i].replace(CHIP, '').replace(/\s+$/, '') + ` [→ ${name}](hq:tab/${r.tabId}/${r.at})`);
      }
    }
    toast(`Sent to ${r.name}${r.held ? ' (it will be typed in once the session is free)' : ''}.`);
  }

  // ------------------------------------------------------------ auto-tick (the only automatic change to a note)
  function tickText(t, tabId, at) {
    const re = new RegExp('\\(hq:tab/' + tabId.replace(/[^0-9a-f]/gi, '') + '/(\\d+)\\)');
    return t.split('\n').map((l) => { const m = l.match(re); return !m || +m[1] > at ? l : l.replace(/^(\s*[-*+] )\[ \]( .*)$/, '$1[x]$2'); }).join('\n');
  }
  function applyTick(tabId, at) {
    if (!N) return;
    for (const n of N.notes.values()) {
      const t = tickText(n.text, tabId, at);
      if (t === n.text) continue;
      n.text = t;
      if (n.id === N.active && ed) ed.applyExternal(t);
      hq.notesSet(n.id, t);
    }
  }

  // ------------------------------------------------------------ quick capture
  let capPrev = null;
  function capture() {
    if (!booted) return;
    let box = $n('#capture');
    if (!box) {
      box = el('div', 'capture hidden'); box.id = 'capture';
      const inp = el('input'); inp.placeholder = 'Quick note → Inbox   (Enter to add, Esc to cancel)';
      inp.onkeydown = async (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { closeCapture(); return; }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const v = inp.value.trim();
        if (!v) { closeCapture(); return; }
        const r = await hq.notesCapture(v);
        load(r.snap);
        const n = N.notes.get(r.id);
        if (view === 'note' && N.active === r.id) ed.applyExternal(n.text);
        renderBar();
        closeCapture();
        toast('Added to Inbox.');
      };
      inp.onblur = () => setTimeout(() => { if (document.activeElement !== inp) closeCapture(true); }, 100);
      box.append(inp, el('div', 'hint', 'Ctrl+Shift+N from anywhere in Claude HQ'));
      document.body.append(box);
    }
    capPrev = document.activeElement;
    box.classList.remove('hidden');
    const inp = box.querySelector('input'); inp.value = ''; inp.focus();
  }
  function closeCapture(noRefocus) {
    const box = $n('#capture'); if (!box || box.classList.contains('hidden')) return;
    box.classList.add('hidden');
    if (!noRefocus && capPrev && capPrev.isConnected) { try { capPrev.focus({ preventScroll: true }); } catch {} }
    capPrev = null;
  }

  // ------------------------------------------------------------ public
  // whether the Notes column is on screen (app.js decides; hidden or folded columns are not)
  function show(v) {
    const was = shown; shown = v;
    if (v && !was && booted && view !== 'note' && extra.views[view]) extra.views[view].render($n('#nother'));
  }
  function focus() { if (booted && view === 'note') setTimeout(() => ed.focus(), 0); }
  function info() { return N ? `Notes are plain .md files in ${N.dir}   ·   Ctrl+Shift+N quick capture · hover a ☐ task to send it to a session` : ''; }
  function register(key, viewDef) { extra.views[key] = viewDef; if (booted) renderBar(); }
  function refresh() { if (booted) { renderBar(); if (shown && view !== 'note' && extra.views[view]) extra.views[view].render($n('#nother')); } }

  init();
  return { show, focus, info, capture, register, refresh, setView, get view() { return view; } };
})();

window.Notes = Notes;

// small toast at the bottom of the window (optionally with one action)
function toast(msg, action, fn) {
  let t = document.querySelector('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.replaceChildren(document.createTextNode(msg));
  if (action) { const a = document.createElement('a'); a.textContent = action; a.onclick = () => { t.classList.remove('show'); fn(); }; t.append(a); }
  t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), action ? 6000 : 3000);
}
