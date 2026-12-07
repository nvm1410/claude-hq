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
const NOTES = 'notes';   // id of the pinned Notes tab (not a session)
const terms = new Map(); // tabId -> { term, fit, el }
const kids = new Map();  // dir -> children (cache)
let expanded = new Set();
let selected = null;

// ------------------------------------------------------------ boot
(async () => {
  const init = await hq.init();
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
// The saved panel widths are what the manager chose; on a smaller window they are squeezed for display only (never
// saved): the folder tree shrinks first, then the board, and when even that leaves the terminal too narrow, the tree
// folds away behind the folder button in the tab bar and opens over the terminal when needed.
const MIN_SIDE = 160, MIN_BOARD = 260;
let sideOpen = false;
function applyLayout() {
  const W = innerWidth, want = { sw: S.layout.sidebar || 270, bw: S.layout.board || 380 };
  const MIN_CENTER = Math.max(420, Math.round(W * 0.42)); // the terminal keeps at least ~55 columns
  let sw = want.sw, bw = want.bw, over = sw + bw + 8 + MIN_CENTER - W;
  if (over > 0) { const d = Math.min(over, Math.max(0, sw - MIN_SIDE)); sw -= d; over -= d; }
  if (over > 0) { const d = Math.min(over, Math.max(0, bw - MIN_BOARD)); bw -= d; over -= d; }
  const collapsed = over > 0;
  if (collapsed) { sw = 0; bw = Math.max(220, Math.min(want.bw, W - 4 - MIN_CENTER)); }
  else sideOpen = false;
  document.body.classList.toggle('side-collapsed', collapsed);
  document.body.classList.toggle('side-open', collapsed && sideOpen);
  const st = document.documentElement.style;
  st.setProperty('--sw', sw + 'px');
  st.setProperty('--s1', collapsed ? '0px' : '4px');
  st.setProperty('--bw', bw + 'px');
}
function toggleSide(open) { sideOpen = open == null ? !sideOpen : open; applyLayout(); }
$('#sideToggle').onclick = (e) => { e.stopPropagation(); toggleSide(); };
addEventListener('mousedown', (e) => { if (sideOpen && !e.target.closest('#side, #sideToggle, #menu')) toggleSide(false); });
document.querySelectorAll('.split').forEach((sp) => {
  sp.addEventListener('mousedown', (e) => {
    e.preventDefault(); sp.classList.add('drag');
    const which = sp.dataset.split;
    const move = (ev) => {
      if (which === 'sidebar') S.layout.sidebar = Math.max(160, Math.min(600, ev.clientX));
      else S.layout.board = Math.max(240, Math.min(760, window.innerWidth - ev.clientX));
      applyLayout(); fitActive();
    };
    const up = () => { sp.classList.remove('drag'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); hq.setUi({ layout: S.layout }); };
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
  if (row.dataset.dir) toggleSide(false);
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
  }
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 4) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 4) + 'px';
}
function hideMenu() { $('#menu').classList.add('hidden'); }
addEventListener('mousedown', (e) => { if (!e.target.closest('#menu')) hideMenu(); });
addEventListener('blur', hideMenu);

async function newSession(cwd) {
  if (sideOpen) toggleSide(false);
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
// tab order as shown: ★ Team Lead, then the pinned Notes tab, then the sessions
function tabOrder() {
  const ids = S.tabs.map((t) => t.id);
  const li = S.tabs.findIndex((t) => t.role === 'lead');
  ids.splice(li + 1, 0, NOTES);
  return ids;
}
function cycle(d) {
  const ids = tabOrder();
  const i = ids.indexOf(S.activeTabId);
  const id = ids[(i + d + ids.length) % ids.length];
  if (id) { hq.activate(id); if (id !== NOTES) setTimeout(() => focusTerm(id), 30); }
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
function render() {
  applyLayout();
  renderTabs();
  for (const t of S.tabs) ensureTerm(t.id);
  for (const [id, x] of terms) if (!S.tabs.some((t) => t.id === id)) { x.term.dispose(); x.el.remove(); terms.delete(id); }
  for (const [id, x] of terms) x.el.classList.toggle('active', id === S.activeTabId);
  if (window.Notes) { Notes.show(S.activeTabId === NOTES); Notes.refresh(); }
  let empty = $('#terms .empty');
  if (!S.tabs.length) { if (!empty) { empty = h('div', 'empty', 'No sessions. Pick a folder on the left and press "New session".'); $('#terms').append(empty); } }
  else if (empty) empty.remove();
  const ax = terms.get(S.activeTabId);
  if (S.activeTabId && (S.activeTabId !== lastActive || (ax && !ax.ensured))) {
    lastActive = S.activeTabId;
    if (!ax) { if (S.activeTabId === NOTES && window.Notes) Notes.focus(); }
    else {
      ax.ensured = true; // tied to this terminal: a closed and reopened tab gets a new one and is started again
      requestAnimationFrame(() => {
        fitTerm(ax);
        hq.ensure(ax.id, ax.term.cols, ax.term.rows); // start (or resume) claude when its tab is first shown
        ax.term.focus();
      });
    }
  }
  updateInfo();
  renderBoard();
  renderTree();
}
function updateInfo() {
  if (S.activeTabId === NOTES) { $('#termInfo').textContent = window.Notes ? Notes.info() : ''; return; }
  const t = S.tabs.find((x) => x.id === S.activeTabId);
  $('#termInfo').textContent = t ? `${t.cwd}   ·   session ${t.sessionId}   ·   Shift+Enter newline · drag files in to insert paths · Ctrl+click paths/links` : '';
}

let dragTab = null;
function renderTabs() {
  const bar = $('#tabs');
  const editing = bar.querySelector('input');
  if (editing) return;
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
    if (t.role === 'lead') bar.append(notesTab());
  }
  if (!S.tabs.some((t) => t.role === 'lead')) {
    bar.prepend(notesTab());
    if (S.closedLead) bar.prepend(closedLeadTab());
  }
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
function notesTab() {
  const el = h('div', 'tab pinned notes' + (S.activeTabId === NOTES ? ' active' : ''));
  el.append(h('span', 'nm', '📝 Notes'));
  const lp = (S.lessons || []).filter((l) => l.status === 'proposed').length;
  if (lp) { const b = h('span', 'nbadge', lp); b.title = lp + ' lesson(s) waiting in the Playbook'; el.append(b); }
  el.title = 'Notes (pinned) · Ctrl+Shift+N quick capture from anywhere';
  el.onclick = () => hq.activate(NOTES);
  return el;
}
function renameTab(el, t) {
  const nm = el.querySelector('.nm');
  const inp = h('input'); inp.value = t.name;
  nm.replaceWith(inp); inp.focus(); inp.select();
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
    toast(r.duplicate ? 'That lesson is already in the Playbook.' : 'Added to the Playbook for your review.', 'Open Playbook', () => { hq.activate(NOTES); Notes.setView('playbook'); });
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
  const lp = (S.lessons || []).filter((l) => l.status === 'proposed').length;
  const pl = $('#pbLink');
  pl.textContent = lp ? `📘 ${lp} lesson${lp > 1 ? 's' : ''} to review` : '';
  pl.onclick = () => { hq.activate(NOTES); if (window.Notes) Notes.setView('playbook'); };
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
    if (c.summary) card.append(h('div', 'sum', c.summary));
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
  const top = wrap.scrollTop; // keep the manager's place in a long board across re-renders
  wrap.replaceChildren(frag);
  wrap.scrollTop = top;
}

// ------------------------------------------------------------ ask the lead
$('#ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#askText').value.trim(); if (!v) return;
  hq.askLead(v); $('#askText').value = '';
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
