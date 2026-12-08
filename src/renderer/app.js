/* Claude HQ renderer: folder tree, tabbed xterm terminals, manager board. */
const $ = (s) => document.querySelector(s);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const base = (p) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
const join = (a, b) => a.replace(/[\\/]+$/, '') + '\\' + b;
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + 'm ago'; if (s < 86400) return Math.round(s / 3600) + 'h ago'; return Math.round(s / 86400) + 'd ago'; };

// keep renderer errors where the dev control file can read them (window.__errs)
addEventListener('error', (e) => { (window.__errs = window.__errs || []).push(String((e.error && e.error.stack) || e.message)); });
addEventListener('unhandledrejection', (e) => { (window.__errs = window.__errs || []).push(String((e.reason && e.reason.stack) || e.reason)); });
let S = null;            // state from main
let TEMP_DIR = null;     // where pasted images are saved (<data folder>\temp)
const terms = new Map(); // tabId -> { term, fit, el }
const kids = new Map();  // dir -> children (cache)
let expanded = new Set();
let selected = null;

// ------------------------------------------------------------ boot
(async () => {
  const init = await hq.init();
  TEMP_DIR = init.tempDir;
  S = init.state;
  expanded = new Set(S.expanded || []);
  selected = S.selected || S.roots[0];
  applyLayout();
  for (const t of S.tabs) { const x = ensureTerm(t.id); if (init.buffers[t.id]) x.term.write(init.buffers[t.id]); }
  await renderTree();
  render();
  hq.onState((s) => { S = s; try { render(); } catch (e) { (window.__errs = window.__errs || []).push(String(e.stack)); } });
  hq.onData((id, d) => ensureTerm(id).term.write(d));
  // the Team Lead switched conversation: start its terminal afresh
  hq.onPtyReset((id) => { const x = terms.get(id); if (x) { x.term.dispose(); x.el.remove(); terms.delete(id); } lastActive = null; render(); });
  setInterval(renderBoard, 30000);
})();

// ------------------------------------------------------------ layout + splitters
// Four columns: Folders | Notes | Claude sessions | Board. LAY is the renderer's own copy of the saved layout (widths
// the manager dragged to, and which columns they hid with 📁 / 📝, Ctrl+B / Ctrl+Alt+B); state pushes from main
// never overwrite it, so a push in the middle of a drag cannot make a column jump.
// On a smaller window the widths are squeezed for display only (never saved): Notes shrinks first, then the folder
// tree, then the board; when even that leaves the terminal too narrow, Notes and then the tree fold away behind
// their toggle buttons and open over the terminal when clicked.
const MIN_SIDE = 160, MIN_NOTES = 260, MIN_BOARD = 260;
let LAY = null;
const open = { side: false, notes: false };    // a folded column shown over the terminal
const folded = { side: false, notes: false };  // folded because the window is too narrow (display only)
function applyLayout() {
  if (!LAY) LAY = Object.assign({ sidebar: 270, notes: 380, board: 380, sideHidden: false, notesHidden: false }, S.layout || {});
  const W = innerWidth;
  const MIN_CENTER = Math.max(420, Math.round(W * 0.3)); // the terminal keeps at least ~55 columns
  let sw = LAY.sideHidden ? 0 : LAY.sidebar, nw = LAY.notesHidden ? 0 : LAY.notes, bw = LAY.board;
  let over = sw + nw + bw + 4 + (sw ? 4 : 0) + (nw ? 4 : 0) + MIN_CENTER - W;
  const shrink = (v, min) => { const d = Math.max(0, Math.min(over, v - min)); over -= d; return v - d; };
  if (over > 0 && nw) nw = shrink(nw, MIN_NOTES);
  if (over > 0 && sw) sw = shrink(sw, MIN_SIDE);
  if (over > 0) bw = shrink(bw, MIN_BOARD);
  folded.notes = over > 0 && nw > 0; if (folded.notes) { over -= nw + 4; nw = 0; }
  folded.side = over > 0 && sw > 0; if (folded.side) { over -= sw + 4; sw = 0; }
  if (over > 0) bw = Math.max(220, bw - over);
  for (const k of ['side', 'notes']) if (!folded[k]) open[k] = false;
  const b = document.body.classList;
  b.toggle('side-hidden', !!LAY.sideHidden); b.toggle('notes-hidden', !!LAY.notesHidden);
  b.toggle('side-collapsed', folded.side); b.toggle('side-open', folded.side && open.side);
  b.toggle('notes-collapsed', folded.notes); b.toggle('notes-open', folded.notes && open.notes);
  const st = document.documentElement.style;
  st.setProperty('--sw', sw + 'px'); st.setProperty('--s1', sw ? '4px' : '0px');
  st.setProperty('--nw', nw + 'px'); st.setProperty('--s2', nw ? '4px' : '0px');
  st.setProperty('--bw', bw + 'px');
  $('#sideToggle').classList.toggle('on', colVisible('side'));
  $('#notesToggle').classList.toggle('on', colVisible('notes'));
  if (window.Notes) Notes.show(colVisible('notes'));
  notesBadge();
}
const colVisible = (k) => !LAY[k === 'side' ? 'sideHidden' : 'notesHidden'] && (!folded[k] || open[k]);
function saveLayout() { hq.setUi({ layout: LAY }); }
// 📁 / 📝 and Ctrl+B / Ctrl+Alt+B: hide or show a column (remembered). A column folded by a narrow window opens
// over the terminal instead.
function toggleCol(k, want) {
  const key = k === 'side' ? 'sideHidden' : 'notesHidden';
  const show = want == null ? !colVisible(k) : want;
  const col = k === 'side' ? $('#side') : $('#notesCol');
  const hadFocus = col.contains(document.activeElement);
  if (show) { if (LAY[key]) { LAY[key] = false; saveLayout(); } applyLayout(); if (folded[k]) { open[k] = true; applyLayout(); } }
  else if (folded[k]) { open[k] = false; applyLayout(); }
  else { LAY[key] = true; saveLayout(); applyLayout(); }
  if (!show && hadFocus) focusTerm(S.activeTabId);
  fitActive();
}
function closeOverlays() { if (open.side || open.notes) { open.side = open.notes = false; applyLayout(); } }
// open Notes (and optionally one of its views, e.g. the Playbook), un-hiding the column if needed
function showNotes(viewKey) { toggleCol('notes', true); if (viewKey && window.Notes) Notes.setView(viewKey); }
$('#sideToggle').onclick = (e) => { e.stopPropagation(); toggleCol('side'); };
$('#notesToggle').onclick = (e) => { e.stopPropagation(); toggleCol('notes'); if (colVisible('notes') && window.Notes) Notes.focus(); };
$('#sideHide').onclick = () => toggleCol('side', false);
addEventListener('mousedown', (e) => {
  if (open.side && !e.target.closest('#side, #sideToggle, #menu')) { open.side = false; applyLayout(); }
  if (open.notes && !e.target.closest('#notesCol, #notesToggle, #menu, #toast, #capture, .modal-back')) { open.notes = false; applyLayout(); }
});
document.querySelectorAll('.split').forEach((sp) => {
  sp.addEventListener('mousedown', (e) => {
    e.preventDefault(); sp.classList.add('drag');
    const which = sp.dataset.split, x0 = e.clientX;
    const w0 = ({ sidebar: $('#side'), notes: $('#notesCol'), board: $('#board') })[which].getBoundingClientRect().width;
    const move = (ev) => {
      const d = ev.clientX - x0;
      if (which === 'sidebar') LAY.sidebar = Math.round(Math.max(MIN_SIDE, Math.min(600, w0 + d)));
      else if (which === 'notes') LAY.notes = Math.round(Math.max(MIN_NOTES, Math.min(1400, w0 + d)));
      else LAY.board = Math.round(Math.max(240, Math.min(760, w0 - d)));
      applyLayout(); fitActive();
    };
    const up = () => { sp.classList.remove('drag'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveLayout(); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });
});
addEventListener('resize', () => { if (S) applyLayout(); fitActive(); });
// any change to the terminal area's size (window, splitters, panels folding) refits xterm and resizes the pty to match
new ResizeObserver(() => fitActive()).observe($('#terms'));

// ------------------------------------------------------------ tree
async function children(dir, force) {
  if (!force && kids.has(dir)) return kids.get(dir);
  const c = await hq.listDir(dir); kids.set(dir, c); return c;
}
let treeGen = 0;
async function renderTree() {
  const gen = ++treeGen;
  const tree = $('#tree');
  const frag = document.createDocumentFragment();
  const sessionsIn = {};
  for (const t of (S.tabs || [])) sessionsIn[t.cwd.toLowerCase()] = (sessionsIn[t.cwd.toLowerCase()] || 0) + 1;
  async function add(p, name, isDir, depth, isRoot) {
    const row = h('div', 'node' + (isDir ? ' dir' : ' file') + (name.startsWith('.') ? ' dotf' : '') + (isRoot ? ' root' : '') + (p === selected ? ' sel' : ''));
    row.style.setProperty('--d', depth);
    row.dataset.path = p; row.dataset.dir = isDir ? '1' : '';
    const open = isDir && expanded.has(p);
    row.append(h('span', 'tw', isDir ? (open ? '▾' : '▸') : ''), h('span', 'ic', isDir ? (open ? '📂' : '📁') : fileIcon(name)), h('span', 'nm', isRoot ? p : name));
    const n = sessionsIn[p.toLowerCase()]; if (n) row.append(h('span', 'badge', n));
    row.draggable = true;
    frag.append(row);
    if (open) for (const c of await children(p)) await add(join(p, c.name), c.name, c.dir, depth + 1, false);
  }
  for (const r of S.roots) await add(r, r, true, 0, true);
  if (gen !== treeGen) return;
  tree.replaceChildren(frag);
  $('#selName').textContent = base(selected || S.roots[0]);
}
function fileIcon(n) {
  const e = n.split('.').pop().toLowerCase();
  if (['md', 'txt'].includes(e)) return '📝';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(e)) return '🖼';
  if (['json', 'yml', 'yaml', 'toml', 'env'].includes(e)) return '⚙';
  return '📄';
}
const tree = $('#tree');
tree.addEventListener('click', async (e) => {
  const row = e.target.closest('.node'); if (!row) return;
  const p = row.dataset.path;
  if (row.dataset.dir) {
    selected = p;
    {
      if (expanded.has(p)) expanded.delete(p); else { expanded.add(p); await children(p, true); }
    }
    hq.setUi({ expanded: [...expanded], selected });
    renderTree();
  }
});
tree.addEventListener('dblclick', (e) => {
  const row = e.target.closest('.node'); if (!row) return;
  if (row.dataset.dir) closeOverlays();
  if (row.dataset.dir) newSession(row.dataset.path); else hq.openPath(row.dataset.path);
});
tree.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.node'); if (!row) return;
  e.dataTransfer.setData('application/x-hq-path', row.dataset.path);
  e.dataTransfer.setData('text/plain', row.dataset.path);
  e.dataTransfer.effectAllowed = 'copy';
});
tree.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.node'); if (!row) return;
  e.preventDefault();
  const p = row.dataset.path, isDir = !!row.dataset.dir;
  const items = [];
  if (isDir) items.push(['New Claude session here', () => newSession(p)]);
  if (isDir) items.push(['Ask Team Lead about this folder…', () => { const t = $('#askText'); t.value = `In ${p}: `; t.focus(); }]);
  items.push(['Insert path into current session', () => S.activeTabId && insertPaths(S.activeTabId, [p])]);
  items.push(null);
  items.push([isDir ? 'Open in Explorer' : 'Open', () => isDir ? hq.openPath(p) : hq.openPath(p)]);
  items.push(['Reveal in Explorer', () => hq.reveal(p)]);
  items.push(['Copy path', () => hq.clipWrite(p)]);
  if (isDir) items.push(['Refresh', async () => { await children(p, true); renderTree(); }]);
  if (row.classList.contains('root')) items.push(null, ['Remove root', () => hq.removeRoot(p)]);
  showMenu(e.clientX, e.clientY, items);
});
$('#addRoot').onclick = () => hq.addRoot();
$('#newHere').onclick = () => newSession(selected);
$('#newTab').onclick = () => newSession(selected);

function showMenu(x, y, items) {
  const m = $('#menu'); m.replaceChildren();
  for (const it of items) {
    if (!it) { m.append(h('hr')); continue; }
    const d = h('div', null, it[0]); d.onclick = () => { hideMenu(); it[1](); }; m.append(d);
    // optional small button at the right of a row, e.g. ✕ to delete: { label, title, fn }
    if (it[2]) {
      const side = it[2], b = h('button', 'mside', side.label); b.title = side.title || '';
      b.onclick = (e) => { e.stopPropagation(); hideMenu(); side.fn(); };
      d.classList.add('hasside'); d.append(b);
    }
  }
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 4) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 4) + 'px';
}
function hideMenu() { $('#menu').classList.add('hidden'); }

// Tab strips (session tabs, note tabs) scroll sideways with no visible scrollbar: a scrollbar showing up when
// the tabs overflow (e.g. while a tab is renamed) squeezed the tabs and moved the labels. The mouse wheel scrolls
// them, the active tab is kept in view, and a soft fade at an edge shows there are more tabs that way.
function tabStrip(el) {
  if (el._strip) return el;
  el._strip = true;
  el.addEventListener('wheel', (e) => {
    if (el.scrollWidth <= el.clientWidth) return;
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!d) return;
    e.preventDefault();
    el.scrollLeft += d;
  }, { passive: false });
  el.addEventListener('scroll', () => stripFade(el), { passive: true });
  // the strip got narrower or wider (column resized, hidden and shown again): keep the active tab in view.
  // Only on a resize, never on a scroll, so a strip scrolled by hand with the wheel stays where it is.
  new ResizeObserver(() => { if (el.clientWidth) revealIn(el, el.querySelector('.active')); else stripFade(el); }).observe(el);
  return el;
}
function stripFade(el) {
  const max = el.scrollWidth - el.clientWidth;
  el.classList.toggle('more-l', max > 1 && el.scrollLeft > 1);
  el.classList.toggle('more-r', max > 1 && el.scrollLeft < max - 1);
}
// scroll a strip (only the strip, never the page) so its active tab is fully visible
function revealIn(strip, tab) {
  if (!strip || !tab) return;
  const sr = strip.getBoundingClientRect(), ar = tab.getBoundingClientRect();
  if (ar.left < sr.left) strip.scrollLeft -= sr.left - ar.left;
  else if (ar.right > sr.right) strip.scrollLeft += ar.right - sr.right;
  stripFade(strip);
}
addEventListener('mousedown', (e) => { if (!e.target.closest('#menu')) hideMenu(); });
addEventListener('blur', hideMenu);

async function newSession(cwd) {
  closeOverlays();
  const id = await hq.newTab(cwd || selected || S.roots[0]);
  setTimeout(() => focusTerm(id), 50);
}

// ------------------------------------------------------------ terminals
const THEME = {
  background: '#14161a', foreground: '#d7dbe0', cursor: '#d97757', cursorAccent: '#14161a', selectionBackground: '#3b4250',
  black: '#1e2127', red: '#e5534b', green: '#57ab5a', yellow: '#c69026', blue: '#539bf5', magenta: '#b083f0', cyan: '#39c5cf', white: '#d7dbe0',
  brightBlack: '#636e7b', brightRed: '#ff938a', brightGreen: '#6bc46d', brightYellow: '#daaa3f', brightBlue: '#6cb6ff', brightMagenta: '#dcbdfb', brightCyan: '#56d4dd', brightWhite: '#f0f3f6',
};
function quotePath(p) { return /[\s&()\[\]{}^=;!'+,`~]/.test(p) ? `"${p}"` : p; }
function insertPaths(id, paths) {
  if (!paths.length) return;
  hq.input(id, paths.map(quotePath).join(' ') + ' ');
  focusTerm(id);
}

function ensureTerm(id) {
  if (terms.has(id)) return terms.get(id);
  const el = h('div', 'term'); el.dataset.id = id;
  $('#terms').append(el);
  const term = new Terminal({
    fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, monospace', fontSize: 13, lineHeight: 1.15,
    cursorBlink: true, scrollback: 20000, allowProposedApi: true, theme: THEME, macOptionIsMeta: true,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((ev, uri) => { if (ev.ctrlKey) hq.openUrl(uri); }));
  term.open(el);
  term.onData((d) => hq.input(id, d));
  term.onResize(({ cols, rows }) => hq.resize(id, cols, rows));

  // Windows file paths become Ctrl+clickable, like VS Code
  term.registerLinkProvider({
    provideLinks(y, cb) {
      const line = term.buffer.active.getLine(y - 1);
      if (!line) return cb(undefined);
      const text = line.translateToString(true);
      const re = /(?:"([A-Za-z]:\\[^"\r\n]+)"|([A-Za-z]:\\[^\s"'<>|*?`]+))/g;
      const links = []; let m;
      while ((m = re.exec(text))) {
        const p = (m[1] || m[2]).replace(/[.,:;)\]]+$/, '').replace(/:\d+(?::\d+)?$/, '');
        const start = m.index + (m[1] ? 1 : 0);
        links.push({
          range: { start: { x: start + 1, y }, end: { x: start + p.length, y } },
          text: p,
          decorations: { underline: true, pointerCursor: true },
          activate: (ev) => { if (ev.ctrlKey) hq.openPath(p); },
          hover: () => { $('#termInfo').textContent = 'Ctrl+click to open ' + p; },
          leave: () => updateInfo(),
        });
      }
      cb(links.length ? links : undefined);
    },
  });

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'c' && term.hasSelection()) { hq.clipWrite(term.getSelection()); term.clearSelection(); return false; }
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') { if (term.hasSelection()) hq.clipWrite(term.getSelection()); return false; }
    if (e.ctrlKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      // no text but an image (e.g. a Win+Shift+S snip): send Alt+V, Claude Code's own image paste on Windows
      hq.clipRead().then(async (t) => { if (t) term.paste(t); else hq.input(id, (await hq.clipHasImage()) ? '\x1bv' : '\x16'); });
      return false;
    }
    if (e.shiftKey && e.key === 'Enter') { hq.input(id, '\x1b\r'); return false; } // newline in the Claude prompt
    if (appShortcut(e)) return false;
    return true;
  });

  // drag & drop: files from Explorer or from the folder tree -> insert their paths
  el.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; el.classList.add('drop'); });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop'); });
  el.addEventListener('drop', (e) => {
    e.preventDefault(); el.classList.remove('drop');
    const inner = e.dataTransfer.getData('application/x-hq-path');
    const paths = inner ? [inner] : [...e.dataTransfer.files].map((f) => hq.pathForFile(f)).filter(Boolean);
    if (!paths.length) { const t = e.dataTransfer.getData('text/plain'); if (t) paths.push(t); }
    insertPaths(id, paths);
  });

  const x = { id, term, fit, el, ensured: false };
  terms.set(id, x);
  fitTerm(x);
  return x;
}
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

// Hidden terminals use visibility:hidden, so they can be fitted too; keeping every tab at the
// real size means background sessions (e.g. ones the Team Lead opened) render at the right width.
// Every fit also tells the pty its size (main skips it when unchanged), so xterm and Claude never disagree on the
// width. A 0-sized terminal (window minimised, not laid out yet) is skipped: fitting it would shrink Claude to nothing.
function fitTerm(x) {
  const el = x.el;
  if (!el.isConnected || el.clientWidth < 60 || el.clientHeight < 40) return false;
  try { x.fit.fit(); } catch { return false; }
  hq.resize(x.id, x.term.cols, x.term.rows);
  return true;
}
let fitRaf = 0;
function fitActive() {
  cancelAnimationFrame(fitRaf);
  fitRaf = requestAnimationFrame(() => { for (const x of terms.values()) fitTerm(x); });
}
function focusTerm(id) { const x = terms.get(id); if (x) x.term.focus(); }

function appShortcut(e) {
  // Ctrl+B shows / hides the folders, like VS Code (in a note, Ctrl+B is still bold: the editor handles it first)
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyB') { toggleCol('side'); return true; }
  if (e.ctrlKey && !e.shiftKey && e.altKey && e.code === 'KeyB') { toggleCol('notes'); if (colVisible('notes') && window.Notes) Notes.focus(); return true; }
  if (e.ctrlKey && e.key === 'Tab') { cycle(e.shiftKey ? -1 : 1); return true; }
  // Ctrl+Shift so Claude keeps its own Ctrl+W / Ctrl+T in the prompt
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 't') { newSession(selected); return true; }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'w') { if (S.activeTabId) closeTab(S.activeTabId); return true; }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'i') { hq.devtools(); return true; }
  if (e.ctrlKey && e.key.toLowerCase() === 'l' && e.shiftKey) { $('#askText').focus(); return true; }
  if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') { if (window.Notes) Notes.capture(); return true; }
  return false;
}
addEventListener('keydown', (e) => { if (!e.target.closest('.xterm') && appShortcut(e)) e.preventDefault(); });
function cycle(d) {
  const ids = S.tabs.map((t) => t.id);
  const i = ids.indexOf(S.activeTabId);
  const id = ids[(i + d + ids.length) % ids.length];
  if (id) { hq.activate(id); setTimeout(() => focusTerm(id), 30); }
}
function closeTab(id) {
  const t = S.tabs.find((x) => x.id === id); if (!t) return;
  if (['working', 'needs_approval', 'starting'].includes(t.live) && !confirm(`"${t.name}" is still running. Close it?`)) return;
  hq.closeTab(id);
  const x = terms.get(id); if (x) { x.term.dispose(); x.el.remove(); terms.delete(id); }
  if (lastActive === id) lastActive = null; // a reopened tab (the Team Lead keeps its id) must be started again
}

// ------------------------------------------------------------ render
let lastActive = null;
let notesTouched = 0; // when the manager last typed or clicked in Notes
for (const ev of ['keydown', 'mousedown']) $('#notesCol').addEventListener(ev, () => { notesTouched = Date.now(); }, true);
function render() {
  applyLayout();
  renderTabs();
  notesBadge();
  for (const t of S.tabs) ensureTerm(t.id);
  for (const [id, x] of terms) if (!S.tabs.some((t) => t.id === id)) { x.term.dispose(); x.el.remove(); terms.delete(id); }
  for (const [id, x] of terms) x.el.classList.toggle('active', id === S.activeTabId);
  if (window.Notes) Notes.refresh();
  let empty = $('#terms .empty');
  if (!S.tabs.length) { if (!empty) { empty = h('div', 'empty', 'No sessions. Pick a folder on the left and press "New session".'); $('#terms').append(empty); } }
  else if (empty) empty.remove();
  const ax = terms.get(S.activeTabId);
  if (S.activeTabId && (S.activeTabId !== lastActive || (ax && !ax.ensured))) {
    lastActive = S.activeTabId;
    if (ax) {
      ax.ensured = true; // tied to this terminal: a closed and reopened tab gets a new one and is started again
      requestAnimationFrame(() => {
        fitTerm(ax);
        hq.ensure(ax.id, ax.term.cols, ax.term.rows); // start (or resume) claude when its tab is first shown
        // Notes sits beside the terminal: never pull the focus out of a note the manager is typing in
        // (clicking a tab or a card focuses its terminal by itself)
        const inNotes = document.activeElement && document.activeElement.closest('#notesCol');
        if (!(inNotes && Date.now() - notesTouched < 3000)) ax.term.focus();
      });
    }
  }
  updateInfo();
  renderBoard();
  renderTree();
}
function updateInfo() {
  $('#notesInfo').textContent = window.Notes ? Notes.info() : '';
  const t = S.tabs.find((x) => x.id === S.activeTabId);
  $('#termInfo').textContent = t ? `${t.cwd}   ·   session ${t.sessionId}   ·   Shift+Enter newline · drag files in to insert paths · Ctrl+click paths/links` : '';
}

let dragTab = null, revealedTab = null;
function renderTabs() {
  const bar = tabStrip($('#tabs'));
  const editing = bar.querySelector('input');
  if (editing) return;
  const keep = bar.scrollLeft;
  bar.replaceChildren();
  for (const t of S.tabs) {
    const el = h('div', 'tab' + (t.id === S.activeTabId ? ' active' : '') + (t.role === 'lead' ? ' lead' : ''));
    el.title = `${t.name}\n${t.cwd}\n${liveText(t.live)}`;
    const dot = h('span', 'dot ' + t.live);
    const nm = h('span', 'nm', t.name);
    const x = h('button', 'x', '✕'); x.title = 'Close (Ctrl+Shift+W)';
    x.onclick = (e) => { e.stopPropagation(); closeTab(t.id); };
    el.append(dot, nm, x);
    el.onclick = () => { hq.activate(t.id); setTimeout(() => focusTerm(t.id), 30); };
    el.onauxclick = (e) => { if (e.button === 1) closeTab(t.id); };
    el.ondblclick = () => renameTab(el, t);
    el.oncontextmenu = (e) => {
      e.preventDefault();
      const leadItems = t.role !== 'lead' ? [] : [
        null,
        ['Start a new Team Lead conversation…', async () => {
          const ok = await modal('Start a new Team Lead conversation?', 'The Team Lead starts with an empty chat. The current conversation is kept: you can switch back to it from this menu.', ['Start new', 'Cancel']);
          if (ok === 0) hq.newLead();
        }],
        ...(S.prevLeads ? [['Switch back to the previous conversation', () => hq.previousLead()]] : []),
      ];
      showMenu(e.clientX, e.clientY, [
        ['Rename', () => renameTab(el, t)],
        ['Restart Claude (resume)', () => hq.restart(t.id)],
        ['Reveal folder', () => hq.openPath(t.cwd)],
        ['Copy session id', () => hq.clipWrite(t.sessionId)],
        ...leadItems,
        null,
        [t.role === 'lead' ? 'Close (the conversation is kept)' : 'Close', () => closeTab(t.id)],
      ]);
    };
    el.draggable = true;
    el.ondragstart = (e) => { dragTab = t.id; e.dataTransfer.effectAllowed = 'move'; };
    el.ondragover = (e) => { if (dragTab) { e.preventDefault(); el.classList.add('dragover'); } };
    el.ondragleave = () => el.classList.remove('dragover');
    el.ondrop = (e) => { e.preventDefault(); el.classList.remove('dragover'); if (dragTab && dragTab !== t.id) hq.moveTab(dragTab, S.tabs.findIndex((x) => x.id === t.id)); dragTab = null; };
    bar.append(el);
  }
  if (!S.tabs.some((t) => t.role === 'lead')) {
    if (S.closedLead) bar.prepend(closedLeadTab());
  }
  bar.scrollLeft = keep;
  // bring the active tab into view only when it changes: this re-renders on every state update, and a strip
  // the manager scrolled by hand must not jump back each time
  if (revealedTab !== S.activeTabId) { revealedTab = S.activeTabId; revealIn(bar, bar.querySelector('.tab.active')); }
  stripFade(bar);
}
// the closed Team Lead keeps its slot: one click resumes the same conversation
function closedLeadTab() {
  const el = h('div', 'tab lead closed');
  el.append(h('span', 'dot paused'), h('span', 'nm', S.closedLead.name), h('span', 'reopen', '↺'));
  const p = S.closedLead.pending;
  el.title = 'Team Lead (closed). Click to reopen it with its previous conversation.' + (p ? `
${p} worker report(s) are waiting for it.` : '');
  if (p) el.append(h('span', 'nbadge', p));
  el.onclick = () => hq.restoreLead();
  return el;
}
// proposed lessons waiting in the Playbook show as a badge on the 📝 toggle while Notes is hidden
function notesBadge() {
  const lp = (S.lessons || []).filter((l) => l.status === 'proposed').length;
  const b = $('#notesBadge');
  b.textContent = lp || '';
  b.classList.toggle('hidden', !lp || colVisible('notes'));
  $('#notesToggle').title = 'Show / hide notes (Ctrl+Alt+B) · Ctrl+Shift+N quick capture from anywhere' + (lp ? `\n${lp} lesson(s) waiting in the Playbook` : '');
}
function renameTab(el, t) {
  const nm = el.querySelector('.nm');
  const inp = h('input'); inp.value = t.name;
  nm.replaceWith(inp); inp.focus(); inp.select();
  revealIn($('#tabs'), el); // the input is wider than the name: keep the whole tab in view
  const done = (ok) => { if (ok && inp.value.trim()) hq.rename(t.id, inp.value); inp.remove(); renderTabs(); };
  inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); };
  inp.onblur = () => done(true);
  inp.onclick = (e) => e.stopPropagation();
}

// ------------------------------------------------------------ board
function liveText(l) {
  return { paused: 'Paused — open to resume', starting: 'Starting…', working: 'Working', waiting: 'Waiting for you', needs_approval: 'Needs your approval', exited: 'Stopped' }[l] || l;
}
const STATUS_TEXT = { working: 'Working', needs_input: 'Needs you', blocked: 'Blocked', done: 'Done', idle: 'Idle' };
function bucket(t, c) {
  if (t.live === 'needs_approval' || c.status === 'needs_input' || c.status === 'blocked') return 0;
  if (t.live === 'working' || t.live === 'starting') return 1;
  if (c.status === 'done') return 3;
  return 2;
}
const BUCKETS = ['Needs you', 'Working', 'Waiting / idle', 'Done'];
const openHist = new Set();
const openSum = new Set(); // cards whose full description the manager expanded
let fbOpen = null; // { id, kind, text } while the manager writes feedback on a card
function feedbackBox(t, c) {
  const box = h('div', 'fb');
  box.onclick = (e) => e.stopPropagation();
  box.append(h('div', 'fbq', fbOpen.kind === 'up' ? '👍 What should the team keep doing?' : '👎 What should the team do differently next time?'));
  const ta = h('textarea'); ta.rows = 3; ta.value = fbOpen.text || '';
  ta.placeholder = fbOpen.kind === 'up' ? 'e.g. "Post a screenshot of the result with the summary."' : 'e.g. "Ask before changing the database schema."';
  ta.oninput = () => { fbOpen.text = ta.value; };
  const sc = h('select');
  sc.append(new Option('All sessions', 'all'), new Option('Only project ' + base(t.cwd), 'project'));
  const send = h('button', 'primary', 'Propose lesson');
  const cancel = h('button', null, 'Cancel');
  const close = () => { fbOpen = null; if (box.contains(document.activeElement)) document.activeElement.blur(); renderBoard(); };
  cancel.onclick = close;
  send.onclick = async () => {
    const text = ta.value.trim(); if (!text) { ta.focus(); return; }
    const r = await hq.lessonPropose({ text, scope: sc.value, folder: t.cwd, source: fbOpen.kind === 'up' ? 'manager-up' : 'manager-down', from: t.name, context: `${t.name}: ${c.headline || ''}` });
    if (!r.ok) { toast(r.error); return; }
    hq.boardFeedback(t.id, fbOpen.kind);
    close();
    toast(r.duplicate ? 'That lesson is already in the Playbook.' : 'Added to the Playbook for your review.', 'Open Playbook', () => showNotes('playbook'));
  };
  ta.onkeydown = (e) => { if (e.key === 'Enter' && e.ctrlKey) send.click(); if (e.key === 'Escape') cancel.click(); };
  const row = h('div', 'fbrow'); row.append(sc, h('span', 'grow'), cancel, send);
  box.append(ta, row, h('div', 'fbhint', 'It becomes a proposed lesson in Notes → 📘 Playbook. Nothing applies until you keep it there.'));
  setTimeout(() => { if (!ta.isConnected) return; if (document.activeElement === document.body || !document.activeElement || document.activeElement.closest('.card')) ta.focus(); }, 0);
  return box;
}
let boardDirty = false;
document.addEventListener('focusout', (e) => { if (e.target.closest && e.target.closest('.fb') && boardDirty) setTimeout(() => { if (!document.activeElement || !document.activeElement.closest('.fb')) renderBoard(); }, 0); });
function renderBoard() {
  if (!S) return;
  // don't rebuild the cards while the manager is typing feedback in one of them
  const ae = document.activeElement;
  if (ae && ae.closest && ae.closest('#cards .fb')) { boardDirty = true; return; }
  boardDirty = false;
  // the Team Lead decides most proposals; the ones it flagged are the manager's to decide
  const lpAll = (S.lessons || []).filter((l) => l.status === 'proposed'), lf = lpAll.filter((l) => l.flagged).length, lp = lpAll.length;
  const pl = $('#pbLink');
  pl.textContent = lf ? `⚑ ${lf} lesson${lf > 1 ? 's' : ''} flagged for you` : lp ? `📘 ${lp} lesson${lp > 1 ? 's' : ''} pending` : '';
  pl.classList.toggle('flagged', !!lf);
  pl.onclick = () => showNotes('playbook');
  // Running opens from here too, so it is reachable while the Notes column is hidden or folded
  const rl = $('#runLink'), rn = (S.running || []).filter((p) => p.status === 'running').length;
  rl.textContent = `⏱ ${rn} running`;
  rl.onclick = () => showNotes('running');
  const wrap = $('#cards');
  const items = S.tabs.map((t) => ({ t, c: S.board[t.id] || {} })).map((o) => ({ ...o, b: bucket(o.t, o.c) }));
  items.sort((a, b) => a.b - b.b || (b.c.updatedAt || 0) - (a.c.updatedAt || 0));
  const counts = [0, 0, 0, 0]; items.forEach((o) => counts[o.b]++);
  $('#boardCounts').textContent = counts[0] ? `${counts[0]} need you` : `${counts[1]} working`;
  const frag = document.createDocumentFragment();
  let g = -1;
  for (const { t, c, b } of items) {
    if (b !== g) { g = b; frag.append(h('div', 'group', `${BUCKETS[b]} · ${counts[b]}`)); }
    const st = t.live === 'needs_approval' ? 'needs' : c.status || 'idle';
    const card = h('div', `card s-${st}` + (t.id === S.activeTabId ? ' active' : ''));
    const top = h('div', 'top');
    const pillState = t.live === 'needs_approval' ? 'needs_approval' : (t.live === 'working' || t.live === 'starting') ? 'working' : c.status === 'done' ? 'done' : (c.status === 'needs_input' || c.status === 'blocked') ? c.status : t.live;
    const pillText = t.live === 'needs_approval' ? 'Approve in terminal' : (c.status === 'needs_input' || c.status === 'blocked') ? STATUS_TEXT[c.status] : c.status === 'done' && t.live !== 'working' ? 'Done' : liveText(t.live);
    top.append(h('span', 'dot ' + t.live), h('span', 'who', (t.role === 'lead' ? '★ ' : '') + t.name), h('span', 'pill ' + pillState, pillText));
    card.append(top);
    card.append(h('div', 'where', t.cwd));
    if (c.headline) card.append(h('div', 'hl', c.headline));
    if (c.summary) { const sm = h('div', 'sum' + (openSum.has(t.id) ? ' long' : ' clamp'), c.summary); sm.dataset.id = t.id; card.append(sm); }
    if (c.needs) { const n = h('div', 'needs'); n.append(h('b', null, 'Needs from you: '), document.createTextNode(c.needs)); card.append(n); }
    if (c.next && c.status !== 'done') card.append(h('div', 'next', 'Next: ' + c.next));
    if (typeof c.progress === 'number') { const bar = h('div', 'bar'); const i = h('i'); i.style.width = c.progress + '%'; bar.append(i); card.append(bar); }
    const meta = h('div', 'meta');
    meta.append(h('span', null, c.updatedAt ? 'updated ' + ago(c.updatedAt) : ''));
    if (c.history && c.history.length > 1) {
      const a = h('a', null, openHist.has(t.id) ? 'hide history' : `history (${c.history.length})`);
      a.onclick = (e) => { e.stopPropagation(); openHist.has(t.id) ? openHist.delete(t.id) : openHist.add(t.id); renderBoard(); };
      meta.append(a);
    }
    if (c.status === 'done' || c.status === 'needs_input') {
      const a = h('a', null, 'clear'); a.title = 'Mark as seen'; a.onclick = (e) => { e.stopPropagation(); hq.clearCard(t.id); }; meta.append(a);
    }
    // 👍 / 👎: the manager's feedback becomes a proposed Playbook lesson
    const thumbs = h('span', 'thumbs');
    for (const [kind, icon, tip] of [['up', '👍', 'Good work: propose a lesson to keep doing this'], ['down', '👎', 'Something to fix: propose a lesson for next time']]) {
      const b = h('a', 'thumb' + (c.feedback && c.feedback.kind === kind ? ' on' : '') + (fbOpen && fbOpen.id === t.id && fbOpen.kind === kind ? ' open' : ''), icon);
      b.title = tip;
      b.onclick = (e) => { e.stopPropagation(); fbOpen = fbOpen && fbOpen.id === t.id && fbOpen.kind === kind ? null : { id: t.id, kind, text: '' }; renderBoard(); };
      thumbs.append(b);
    }
    meta.append(thumbs);
    card.append(meta);
    if (fbOpen && fbOpen.id === t.id) card.append(feedbackBox(t, c));
    if (openHist.has(t.id) && c.history) {
      const hi = h('div', 'hist');
      for (const x of c.history) hi.append(h('div', null, `${new Date(x.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${STATUS_TEXT[x.status] || x.status} · ${x.headline}`));
      card.append(hi);
    }
    card.onclick = () => { hq.activate(t.id); setTimeout(() => focusTerm(t.id), 30); };
    frag.append(card);
  }
  // sessions the Team Lead closed: the last card stays, dimmed, with the lead's summary, until the manager clears it
  const closed = S.closedWorkers || [];
  if (closed.length) {
    frag.append(h('div', 'group', `Closed · ${closed.length}`));
    for (const x of closed) {
      const c = x.card || {};
      const card = h('div', 'card closed');
      const top = h('div', 'top');
      top.append(h('span', 'dot closed'), h('span', 'who', x.name), h('span', 'pill closed', 'Closed'));
      card.append(top, h('div', 'where', x.cwd));
      if (x.summary) card.append(h('div', 'hl', x.summary));
      if (c.headline && c.headline !== x.summary) card.append(h('div', 'sum clamp', 'Last card: ' + c.headline));
      const meta = h('div', 'meta');
      meta.append(h('span', null, `closed by ${x.closedBy === 'manager' ? 'you' : x.closedBy || 'Team Lead'} · ${ago(x.closedAt)}`));
      const ro = h('a', null, 'reopen'); ro.title = 'Open the tab again and resume its conversation';
      ro.onclick = (e) => { e.stopPropagation(); hq.reopenClosed(x.id); };
      const cl = h('a', null, 'clear'); cl.title = 'Remove this card from the board (the conversation stays on disk)';
      cl.onclick = (e) => { e.stopPropagation(); hq.clearClosed(x.id); };
      meta.append(ro, cl);
      card.append(meta);
      frag.append(card);
    }
  }
  const top = wrap.scrollTop; // keep the manager's place in a long board across re-renders
  wrap.replaceChildren(frag);
  // a description longer than 2 lines: hover shows it all, a click on it (or on "more") expands it in place
  for (const sm of wrap.querySelectorAll('.card .sum')) {
    const id = sm.dataset.id, isOpen = openSum.has(id);
    if (!isOpen && sm.scrollHeight <= sm.clientHeight + 1) continue;
    sm.classList.add('long');
    if (!isOpen) sm.title = sm.textContent + '\n\n(click to show it all)';
    const tg = h('a', 'sumtog', isOpen ? 'less ▴' : 'more ▾');
    const flip = (e) => { e.stopPropagation(); if (openSum.has(id)) openSum.delete(id); else openSum.add(id); renderBoard(); };
    sm.onclick = flip; tg.onclick = flip;
    sm.after(tg);
  }
  wrap.scrollTop = top;
}

// ------------------------------------------------------------ ask the lead
$('#ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#askText').value.trim(); if (!v) return;
  hq.askLead(v); $('#askText').value = '';
});
// An image pasted into a text box (e.g. a Win+Shift+S snip into the Ask box) is saved as a PNG in the app's temp
// folder and its path is typed in at the cursor, so the Team Lead gets a file it can open. Text pastes are untouched.
// (xterm's own hidden textarea is left alone: terminals paste images with Alt+V.)
// The path is typed in at once, in this handler; the bytes are written in the background, exactly as pasted
// (Chromium already gives a PNG, so nothing is re-encoded).
document.addEventListener('paste', (e) => {
  const ta = e.target;
  if (!ta || ta.tagName !== 'TEXTAREA' || ta.closest('.xterm') || !e.clipboardData || !TEMP_DIR) return;
  if (e.clipboardData.getData('text/plain')) return;
  const item = [...e.clipboardData.items].find((it) => it.kind === 'file' && /^image\//.test(it.type));
  const file = item && item.getAsFile(); // must be read now: the clipboard data is gone after this handler
  if (!file) return;
  e.preventDefault();
  const sub = (file.type.split('/')[1] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ext = sub === 'jpeg' ? 'jpg' : (sub.slice(0, 5) || 'png');
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const rnd = [...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const name = `pasted-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}-${rnd}.${ext}`;
  const p = join(TEMP_DIR, name);
  const before = ta.value.slice(0, ta.selectionStart);
  ta.setRangeText((before && !/\s$/.test(before) ? ' ' : '') + quotePath(p) + ' ', ta.selectionStart, ta.selectionEnd, 'end');
  ta.dispatchEvent(new Event('input', { bubbles: true })); // boxes that keep their text in oninput see it
  // if the write fails, take the path back out of the box (it would point at nothing)
  const fail = (why) => {
    const q = quotePath(p) + ' ', i = ta.value.indexOf(q);
    if (i >= 0) { ta.setRangeText('', i, i + q.length, 'preserve'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
    toast('Could not save the pasted image' + (why ? ': ' + why : '.'));
  };
  file.arrayBuffer().then((buf) => hq.savePastedImage(name, new Uint8Array(buf))).then((r) => {
    if (r && r.ok) toast('Pasted image saved: ' + r.file);
    else fail(r && r.error);
  }).catch((err) => fail(err.message));
});
$('#askText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); $('#ask').requestSubmit(); } });

// ------------------------------------------------------------ in-app modal (never a native dialog)
function modal(title, body, buttons) {
  return new Promise((resolve) => {
    const back = h('div', 'modal-back');
    const box = h('div', 'modal');
    box.append(h('div', 'mtitle', title), h('div', 'mbody', body));
    const row = h('div', 'mrow');
    const done = (i) => { back.remove(); removeEventListener('keydown', key, true); resolve(i); };
    buttons.forEach((b, i) => { const btn = h('button', i === 0 ? 'primary' : null, b); btn.onclick = () => done(i); row.append(btn); });
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(-1); } };
    addEventListener('keydown', key, true);
    back.onclick = (e) => { if (e.target === back) done(-1); };
    box.append(row); back.append(box); document.body.append(back);
    setTimeout(() => row.lastChild.focus(), 0);
  });
}
