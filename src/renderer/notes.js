/* Notes section (in the side panel): Notepad-style note tabs over a live markdown editor, quick capture
   (Ctrl+Shift+N), and "Send to…" a session. Main owns the files; every edit is sent to main, which writes it. */
const Notes = (() => {
  const $n = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let N = null;               // { dir, order, active, cursors, notes: Map(id -> {id,title,archived,archivedAt,text}) }
  let ed = null;
  const hists = new Map();    // per-note undo history
  let shown = false, booted = false;
  let cursorTimer = null;

  // ------------------------------------------------------------ boot
  async function init() {
    const snap = await hq.notesInit();
    load(snap);
    build();
    openNote(N.active, true);
    hq.onNotesTick((tabId, at) => applyTick(tabId, at));
    hq.onNotesAppend((p) => leadAppend(p.lines, p.mark));
    hq.onNotesPhone(phoneAppend);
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
      B('▶ Send note to…', 'Send the whole note to the Team Lead or a session', () => sendMenu('note')),
    );
    const wrap = el('div', 'nedwrap'); wrap.id = 'nedwrap';
    // "▶ Send selection to…": shown under a selection only (there is no per-line send button)
    const sendBtn = el('button', 'nsend hidden', '▶ Send selection to…'); sendBtn.id = 'nsend';
    sendBtn.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
    sendBtn.onclick = (e) => { e.stopPropagation(); sendMenu('selection', sendBtn.getBoundingClientRect()); };
    wrap.append(sendBtn);
    ed = new MdEditor(wrap, {
      onChange: (t) => { const n = cur(); if (!n || n.readOnly) return; n.text = t; hq.notesSet(n.id, t); },
      onCursor: (pos) => { const n = cur(); if (!n) return; N.cursors[n.id] = pos; clearTimeout(cursorTimer); cursorTimer = setTimeout(() => hq.notesCursor(n.id, pos), 400); },
      onSelect: (s, e) => selectBtn(s, e),
      onOpenTab: (tabId) => { if (tabId === 'lead' || tabId === 'assistant') { const l = S.tabs.find((t) => t.role === tabId); if (l) tabId = l.id; } if (S.tabs.some((t) => t.id === tabId)) { hq.activate(tabId); setTimeout(() => focusTerm(tabId), 30); } else toast('That session is closed.'); },
      onOpenUrl: (u) => hq.openUrl(u),
    });
    v.append(bar, tools, wrap);
    renderBar();
  }

  // ------------------------------------------------------------ note tabs
  let dragNote = null, barSig = '', revealedKey = null;
  function renderBar() {
    const bar = $n('#ntabs'); if (!bar || bar.querySelector('input')) return;
    // only rebuild when the tabs themselves changed, so a click never replaces the element being double-clicked
    const sig = JSON.stringify([N.order.map((id) => [id, (N.notes.get(id) || {}).title]), [...N.notes.values()].filter((n) => n.archived).length]);
    if (sig === barSig) {
      for (const t of bar.querySelectorAll('.ntab')) t.classList.toggle('active', t.dataset.key === N.active);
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
    for (const id of N.order) {
      const n = N.notes.get(id); if (!n) continue;
      const t = el('div', 'ntab' + (id === N.active ? ' active' : '')); t.dataset.key = id;
      const nm = el('span', 'nm', n.title);
      const x = el('button', 'x', '✕'); x.title = 'Close (archives the note; restore it from Archived)';
      x.onclick = (e) => { e.stopPropagation(); archive(id); };
      t.append(nm, x);
      t.title = n.title + '\nDouble-click to rename · drag to reorder';
      t.onclick = () => { if (id !== N.active) openNote(id); };
      t.ondblclick = () => renameNote(t, n);
      t.onauxclick = (e) => { if (e.button === 1) archive(id); };
      t.oncontextmenu = (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, [['Rename', () => renameNote(t, n)], ['▶ Send note to…', () => { openNote(id); sendMenu('note', { left: e.clientX, bottom: e.clientY }); }], ['Open notes folder', () => hq.openPath(N.dir)], null, ['Close (archive)', () => archive(id)]]); };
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
      load(r.snap); openNote(r.id, false, true); renderBar();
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
    const hide = el('button', 'hide-col', '«'); hide.title = 'Hide the side panel (Ctrl+B)';
    hide.onclick = () => hidePanel();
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
    const key = N.active;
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
    ed.root.contentEditable = n.readOnly ? 'false' : 'true'; // a note whose file could not be read (main says why in its text)
    hideSend();
    renderBar();
    if (shown && !initial && !noFocus) setTimeout(() => ed.focus(), 0);
  }
  async function archive(id) {
    const n = N.notes.get(id);
    const snap = await hq.notesArchive(id);
    load(snap);
    openNote(N.active);
    renderBar();
    toast(`Archived "${n.title}".`, 'Undo', () => restore(id));
  }
  async function restore(id) {
    const snap = await hq.notesRestore(id);
    load(snap); openNote(id); renderBar();
  }

  // ------------------------------------------------------------ Send to…
  // Select a passage (*▶ Send selection to…*) or use *Send note to…* in the toolbar. A line already sent from an earlier
  // version carries a → chip and still ticks itself when that session is done (see applyTick).
  function selectBtn(s, e) {
    const btn = $n('#nsend');
    if (s === e) { if (btn.dataset.mode === 'sel') hideSend(); return; }
    const sel = getSelection(); if (!sel.rangeCount) return;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    const w = $n('#nedwrap'), wr = w.getBoundingClientRect();
    btn.dataset.mode = 'sel';
    btn.style.top = (r.bottom - wr.top + w.scrollTop + 4) + 'px';
    btn.style.left = Math.max(8, Math.min(r.left - wr.left, wr.width - 190)) + 'px'; btn.style.right = '';
    btn.classList.remove('hidden');
  }
  function hideSend() { const b = $n('#nsend'); if (b) { b.classList.add('hidden'); b.dataset.mode = ''; } }

  // chips that only mean something inside the note: "→ sent to" and the Team Lead's "TL" / the Assistant's "AS" (dropped when text is sent)
  const CHIP = /\s*\[(?:→ [^\]]*|TL|AS)\]\(hq:(?:tab\/[0-9a-f]+\/\d+|lead|assistant)\)/g;

  function sendMenu(mode, rect) {
    const n = cur(); if (!n) return;
    let text = '';
    if (mode === 'selection') { const [a, f] = ed.sel(); text = ed.text().slice(Math.min(a, f), Math.max(a, f)).replace(CHIP, '').trim(); }
    else text = n.text.replace(CHIP, '').trim();
    if (!text) { toast('Nothing to send.'); return; }
    const items = [];
    const lead = S.tabs.find((t) => t.role === 'lead');
    items.push(['★ Team Lead — as a new task', () => send(lead ? lead.id : 'lead', text, n)]);
    const others = S.tabs.filter((t) => t.role !== 'lead');
    if (others.length) items.push(null);
    for (const t of others) items.push([`${t.name}   ·   ${keysOn(t) ? stateText(t) : liveText(t.live)}`, () => send(t.id, text, n)]);
    const x = rect ? rect.left : innerWidth / 2, y = rect ? rect.bottom + 2 : 120;
    showMenu(x, y, items);
  }
  async function send(target, text, note) {
    const isLead = target === 'lead' || (S.tabs.find((t) => t.id === target) || {}).role === 'lead';
    const head = isLead ? `New task from my notes ("${note.title}"):` : `From my notes ("${note.title}"):`;
    const msg = !text.includes('\n') ? `${head} ${text}` : `${head}\n\n${text}`;
    const r = await hq.notesSend(target, msg);
    if (!r || !r.ok) { toast(r && r.error ? r.error : 'Could not send.'); return; }
    hideSend();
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

  // ------------------------------------------------------------ the Team Lead or the Assistant adds lines (notes_append)
  // Only to the note open on screen right now (Notes showing, a live note active), only at its end, each line marked
  // with a TL (Team Lead) or AS (Assistant) chip. Typing is never lost: the editor's text is current after every keystroke, the caret stays put,
  // and while an IME composition is in progress we wait for it to end.
  const MARKS = { TL: { chip: ' [TL](hq:lead)', who: 'The Team Lead' }, AS: { chip: ' [AS](hq:assistant)', who: 'The Assistant' } };
  const NO_NOTE = 'No note is open; ask the manager to open one in the Notes panel. Nothing was written.';
  async function leadAppend(lines, mark) {
    const by = MARKS[mark] || MARKS.TL;
    if (!booted || !shown) return { ok: false, error: NO_NOTE };
    for (let i = 0; ed && ed.composing && i < 40; i++) await new Promise((r) => setTimeout(r, 100));
    if (ed && ed.composing) return { ok: false, error: 'The manager is typing in the note right now; try again in a few seconds. Nothing was written.' };
    if (!shown) return { ok: false, error: NO_NOTE };
    const n = cur();
    if (!n || n.archived) return { ok: false, error: NO_NOTE };
    if (n.readOnly) return { ok: false, error: 'The open note could not be read from disk, so it is read-only. Nothing was written.' };
    const add = (lines || []).map((s) => String(s).replace(/[\r\n]+/g, ' ').replace(/\s+$/, '')).map((s) => (s.trim() ? s + by.chip : ''));
    const count = add.filter(Boolean).length;
    if (!count) return { ok: false, error: 'Nothing to add.' };
    const base = ed.text();
    const t = (base === '' ? '' : base.endsWith('\n') ? base : base + '\n') + add.join('\n');
    n.text = t;
    ed.applyExternal(t);
    hq.notesSet(n.id, t);
    toast(`${by.who} added ${count} line${count === 1 ? '' : 's'} to "${n.title}".`);
    return { ok: true, id: n.id, title: n.title, count };
  }

  // A line the manager added on the phone, at the end of any live note, open or not. Done here and not in main: the
  // editor's text can be a few letters ahead of main's copy. until: after that main has told the phone it failed, so
  // nothing may be written any more (a window that hung, or a letter still being composed with an input method).
  async function phoneAppend({ id, line, until }) {
    const get = () => { const n = booted && N.notes.get(id); return n && !n.archived ? n : null; };
    const composing = () => N && N.active === id && ed && ed.composing;
    if (!get()) return { ok: false, error: 'That note is gone or archived.' };
    while (composing() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    if (composing()) return { ok: false, error: 'You are typing in that note on the PC right now. Try again in a moment.' };
    if (Date.now() >= until) return { ok: false, error: 'Claude HQ was too slow, so nothing was written. Try again.' };
    const n = get();
    if (!n) return { ok: false, error: 'That note is gone or archived.' };
    if (n.readOnly) return { ok: false, error: 'Claude HQ could not read that note from the disk.' };
    const open = N.active === id && !!ed;
    const base = open ? ed.text() : n.text;
    const t = (base === '' || base.endsWith('\n') ? base : base + '\n') + line;
    n.text = t;
    if (open) ed.applyExternal(t);
    hq.notesSet(id, t);
    toast(`Added from your phone to "${n.title}".`);
    return { ok: true };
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
        if (N.active === r.id) ed.applyExternal(n.text);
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
  // whether the Notes section is on screen (app.js decides: another section, a collapsed or folded panel is not)
  function show(v) { shown = v; }
  function focus() { if (booted) setTimeout(() => ed.focus(), 0); }
  function info() { return N ? `Notes are plain .md files in ${N.dir}   ·   Ctrl+Shift+N quick capture · select text and ▶ sends it to a session` : ''; }
  function refresh() { if (booted) renderBar(); }

  // from the search (search.js): open a note at its i-th match of q. The caret goes after the match and the text is
  // tinted for a few seconds; it is not selected, or the next key would replace it
  function openAt(id, q, i) {
    const n = N && N.notes.get(id); if (!n || n.archived) return false;
    if (id !== N.active) openNote(id, false, true);
    ed.focus();
    const m = i >= 0 && SearchText.findAll(ed.text(), SearchText.query(q), i + 1).pop();
    if (!m) return true;
    ed.setSel(m[1], m[1]); ed.updateActive();
    requestAnimationFrame(() => {
      ed.setSel(m[1], m[1]);
      const ln = ed.root.children[ed.lc(m[0]).li]; if (ln) ln.scrollIntoView({ block: 'center' });
      const a = ed.point(m[0]), b = ed.point(m[1]), r = new Range();
      try { r.setStart(a.node, a.offset); r.setEnd(b.node, b.offset); } catch { return; }
      const hl = new Highlight(r); CSS.highlights.set('hq-found', hl);
      setTimeout(() => { if (CSS.highlights.get('hq-found') === hl) CSS.highlights.delete('hq-found'); }, 5000);
    });
    return true;
  }
  const get = (id) => N && N.notes.get(id);

  init();
  return { openAt, get, restore, show, focus, info, capture, refresh };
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
