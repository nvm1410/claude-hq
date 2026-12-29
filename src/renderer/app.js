/* Claude HQ renderer: folder tree, tabbed xterm terminals, manager board. */
const $ = (s) => document.querySelector(s);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
// text with its http(s) URLs as links that open in the default browser (main checks the scheme again); a click on a
// link does not also fold / unfold the card it sits in
const URL_RX = /https?:\/\/[^\s<>"'`]+/g;
function withLinks(el, text) {
  const s = String(text == null ? '' : text);
  let at = 0;
  for (const m of s.matchAll(URL_RX)) {
    const url = m[0].replace(/[.,;:!?)\]}'"]+$/, '');
    if (m.index > at) el.append(document.createTextNode(s.slice(at, m.index)));
    const a = h('a', 'cardlink', url); a.title = 'Open in the browser';
    a.onclick = (e) => { e.stopPropagation(); e.preventDefault(); hq.openUrl(url, 'board'); };
    el.append(a);
    at = m.index + url.length;
  }
  if (at < s.length) el.append(document.createTextNode(s.slice(at)));
  return el;
}
const base = (p) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
const join = (a, b) => a.replace(/[\\/]+$/, '') + '\\' + b;
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + 'm ago'; if (s < 86400) return Math.round(s / 3600) + 'h ago'; return Math.round(s / 86400) + 'd ago'; };

// keep renderer errors where the dev control file can read them (window.__errs)
addEventListener('error', (e) => { (window.__errs = window.__errs || []).push(String((e.error && e.error.stack) || e.message)); });
addEventListener('unhandledrejection', (e) => { (window.__errs = window.__errs || []).push(String((e.reason && e.reason.stack) || e.reason)); });
let S = null;            // state from main
let TEMP_DIR = null;     // where pasted images are saved (<data folder>\temp)
let TERM_PASTE = 'path'; // how Ctrl+V pastes an image into a terminal: 'path' (since 0.6.1), or 'altv' (HQ_TERM_PASTE=altv)
const terms = new Map(); // tabId -> { term, fit, el }
const kids = new Map();  // dir -> children (cache)
let expanded = new Set();
let selected = null;
const WorkerLock = createWorkerLock(); // worker-lock.js

// ------------------------------------------------------------ boot
(async () => {
  const init = await hq.init();
  TEMP_DIR = init.tempDir;
  TERM_PASTE = init.termPaste || 'path';
  S = init.state;
  expanded = new Set(S.expanded || []);
  selected = S.selected || S.roots[0];
  WorkerLock.start(init.lockViews);
  applyLayout();
  for (const t of S.tabs) { const x = ensureTerm(t.id); if (init.buffers[t.id]) x.term.write(init.buffers[t.id]); }
  await renderTree();
  render();
  hq.onState((s) => { S = s; try { render(); } catch (e) { (window.__errs = window.__errs || []).push(String(e.stack)); } });
  hq.onData((id, d) => { if (closedTerms.has(id) && !S.tabs.some((t) => t.id === id)) return; ensureTerm(id).term.write(d); });
  // the Team Lead switched conversation: start its terminal afresh
  hq.onPtyReset((id) => { const x = terms.get(id); if (x) { x.term.dispose(); x.el.remove(); terms.delete(id); } lastActive = null; render(); });
  setInterval(renderBoard, 30000);
})();
// the first draw above can come before the scripts after this one have run (the To do number was missing until the next
// change then): draw once more when they all have
addEventListener('load', () => { if (S) render(); });

// ------------------------------------------------------------ layout: activity bar, one side panel, splitters
// Like VS Code: an icon column on the far left (Folders, Notes, Playbook, Running, Keys); the chosen section opens in ONE
// side panel next to it, so the screen has at most three parts: side panel | Claude sessions | Board. Clicking the
// active icon (or Ctrl+B) collapses the panel. LAY is the renderer's own copy of the saved layout (the section, whether
// the panel is collapsed, a width per section, the board width); state pushes from main never overwrite it, so a
// push in the middle of a drag cannot make a column jump.
// On a smaller window the widths are squeezed for display only (never saved): the panel shrinks first, then the
// board; when even that leaves the terminal too narrow, the panel folds away and opens over the terminal from the
// activity bar, closing again on a click outside it.
const SECTIONS = ['projects', 'folders', 'notes', 'reminders', 'playbook', 'running', 'keys'];
const SEC_LABEL = { projects: 'Projects', folders: 'Folders', notes: 'Notes', reminders: 'Reminders', playbook: 'Playbook', running: 'Running', keys: 'Keys' };
const SEC_KEYS = { projects: 'Ctrl+Shift+7', folders: 'Ctrl+Shift+1 or Ctrl+Shift+E', notes: 'Ctrl+Shift+2', reminders: 'Ctrl+Shift+R', playbook: 'Ctrl+Shift+3', running: 'Ctrl+Shift+4', keys: 'Ctrl+Shift+5' };
const SEC_MIN = { projects: 160, folders: 160, notes: 260, reminders: 260, playbook: 260, running: 260, keys: 260 };
const SEC_MAX = { projects: 600, folders: 600, notes: 1400, reminders: 1400, playbook: 1400, running: 1400, keys: 1400 };
const SEC_DEF = { projects: 230, folders: 270, notes: 380, reminders: 380, playbook: 380, running: 380, keys: 380 };
const MIN_BOARD = 260, ACTBAR_W = 48;
let LAY = null;
let folded = false;        // the window is too narrow for the panel beside the terminal (display only)
let overlay = false;       // the folded panel is open over the terminal
let shownSec = null;       // the section on screen right now (null: none)
const sectionViews = {};   // sections that draw themselves (Playbook, Running, Keys): { render(box), box }

// The saved layout, cleaned up. 0.4.0 saved { sidebar, notes, board, sideHidden, notesHidden } (Folders and Notes were
// two columns): the folder width becomes the Folders width, the notes width the Notes / Playbook / Running width, the
// open column becomes the section (Folders if both were open), and the panel starts collapsed only if both were hidden.
function migrateLayout(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, lo, hi) => (v != null && Number.isFinite(+v) && +v > 0 ? Math.round(Math.max(lo, Math.min(hi, +v))) : d);
  const L = { section: 'folders', collapsed: false, widths: {}, board: num(o.board, 380, 240, 760) };
  if (SECTIONS.includes(o.section)) { L.section = o.section; L.collapsed = !!o.collapsed; }
  else if ('sideHidden' in o || 'notesHidden' in o) {
    L.collapsed = !!o.sideHidden && !!o.notesHidden;
    L.section = o.sideHidden && !o.notesHidden ? 'notes' : 'folders';
  }
  const w = o.widths && typeof o.widths === 'object' ? o.widths : {};
  for (const k of SECTIONS) L.widths[k] = num(w[k] != null ? w[k] : (k === 'folders' ? o.sidebar : o.notes), SEC_DEF[k], SEC_MIN[k], SEC_MAX[k]);
  return L;
}
function applyLayout() {
  if (!LAY) { LAY = migrateLayout(S.layout); if (JSON.stringify(LAY) !== JSON.stringify(S.layout)) saveLayout(); }
  const W = innerWidth - ACTBAR_W;
  const MIN_CENTER = Math.max(420, Math.round(innerWidth * 0.3)); // the terminal keeps at least ~55 columns
  const want = LAY.widths[LAY.section];
  let pw = LAY.collapsed ? 0 : want, bw = LAY.board;
  let over = pw + (pw ? 4 : 0) + bw + 4 + MIN_CENTER - W;
  const shrink = (v, min) => { const d = Math.max(0, Math.min(over, v - min)); over -= d; return v - d; };
  if (over > 0 && pw) pw = shrink(pw, SEC_MIN[LAY.section]);
  if (over > 0) bw = shrink(bw, MIN_BOARD);
  folded = over > 0 && pw > 0; if (folded) { over -= pw + 4; pw = 0; }
  if (over > 0) bw = Math.max(220, bw - over);
  if (!folded) overlay = false;
  const b = document.body.classList;
  b.toggle('panel-hidden', !!LAY.collapsed);
  b.toggle('panel-folded', folded); b.toggle('panel-open', folded && overlay);
  const st = document.documentElement.style;
  st.setProperty('--abw', ACTBAR_W + 'px');
  st.setProperty('--pw', pw + 'px'); st.setProperty('--s1', pw ? '4px' : '0px');
  st.setProperty('--ow', want + 'px');
  st.setProperty('--bw', bw + 'px');
  for (const s of document.querySelectorAll('#panel > .sec')) s.classList.toggle('on', s.dataset.sec === LAY.section);
  for (const a of document.querySelectorAll('#actbar .act')) a.classList.toggle('on', panelShows(a.dataset.sec));
  if (window.Notes) Notes.show(panelShows('notes'));
  // a section that draws itself is drawn when it comes on screen (and on every state push while it is there)
  const vis = panelVisible() ? LAY.section : null;
  if (vis !== shownSec) { shownSec = vis; renderSection(); }
  actBadges();
}
const panelVisible = () => !!LAY && !LAY.collapsed && (!folded || overlay);
const panelShows = (k) => panelVisible() && LAY.section === k;
function saveLayout() { hq.setUi({ layout: LAY }); }
function renderSection() {
  const v = shownSec && sectionViews[shownSec];
  if (v) { try { v.render(v.box); } catch (e) { (window.__errs = window.__errs || []).push(String(e.stack)); } }
}
// Playbook, Running and Keys register here; they redraw only while their section is on screen
function registerSection(k, def) { sectionViews[k] = def; if (shownSec === k) renderSection(); }
// open a section in the side panel (board links, shortcuts, an icon that is not the active one)
function showSection(k, noFocus) {
  if (!SECTIONS.includes(k)) k = LAY.section;
  if (LAY.section !== k || LAY.collapsed) { LAY.section = k; LAY.collapsed = false; saveLayout(); }
  applyLayout();
  if (folded && !overlay) { overlay = true; applyLayout(); }
  fitActive();
  if (!noFocus) focusSection(k);
}
// collapse the side panel (narrow window: just close it over the terminal; it stays docked when there is room again)
function hidePanel() {
  const hadFocus = $('#panel').contains(document.activeElement);
  if (folded) { if (overlay) { overlay = false; applyLayout(); } }
  else if (!LAY.collapsed) { LAY.collapsed = true; saveLayout(); applyLayout(); }
  if (hadFocus) focusTerm(S.activeTabId);
  fitActive();
}
// Ctrl+B: the panel with the last section used
function togglePanel() { if (panelVisible()) hidePanel(); else showSection(LAY.section); }
// an icon: open its section, or collapse the panel if that section is already open (VS Code)
function clickSection(k) { if (panelShows(k)) hidePanel(); else showSection(k); }
// Ctrl+Shift+1..5 / E: go to a section; pressed again from inside it, it collapses the panel
function jumpSection(k) { if (panelShows(k) && $('#panel').contains(document.activeElement)) hidePanel(); else showSection(k); }
function focusSection(k) {
  setTimeout(() => {
    if (!panelShows(k)) return;
    if (k === 'notes') { if (window.Notes) Notes.focus(); }
    else if (k === 'folders') $('#tree').focus({ preventScroll: true });
    else if (sectionViews[k] && sectionViews[k].focus) sectionViews[k].focus();
    else if (sectionViews[k]) sectionViews[k].box.focus({ preventScroll: true });
  }, 0);
}
function closeOverlays() { if (overlay) { overlay = false; applyLayout(); } }
// badges on the icons, all meaning "something needs a look": Folders = sessions that need you (approval or input), Reminders = due,
// Playbook = lessons flagged for you (orange) or else waiting for a decision, Running = pieces nobody has checked
// (Unknown), Keys = uses whose output had to hide a value, or that were refused, since you last looked; the tooltip
// has the details
function actBadges() {
  if (!S) return;
  const set = (k, n, cls, tip) => {
    const a = $(`#actbar .act[data-sec="${k}"]`); if (!a) return;
    const s = a.querySelector('.abadge');
    s.textContent = n > 99 ? '99+' : n ? String(n) : '';
    s.className = 'abadge' + (cls ? ' ' + cls : '') + (n ? '' : ' hidden');
    a.title = `${SEC_LABEL[k]} (${SEC_KEYS[k]})` + (tip ? '\n' + tip : '');
  };
  const need = (S.tabs || []).filter((t) => bucket(t, (S.board || {})[t.id] || {}) === 0).length;
  set('folders', need, '', need ? `${need} session${need > 1 ? 's' : ''} need${need > 1 ? '' : 's'} you (approval or input)` : '');
  const pw = (S.projects || []).filter((p) => p.asks || p.ready).length;
  set('projects', 0, '', pw ? `${pw} project${pw > 1 ? 's wait' : ' waits'} for you` : '');
  set('notes', 0, '', 'Ctrl+Shift+N: quick note to Inbox from anywhere');
  const rd = (S.reminders || {}).due || 0, rm = ((S.reminders || {}).items || []).length;
  set('reminders', rd, '', rd ? `${rd} reminder${rd > 1 ? 's are' : ' is'} due` : rm ? `${rm} set` : 'none set');
  const lp = (S.lessons || []).filter((l) => l.status === 'proposed'), lf = lp.filter((l) => l.flagged).length;
  set('playbook', lf || lp.length, lf ? 'flag' : '', lf ? `${lf} lesson${lf > 1 ? 's' : ''} flagged for you · ${lp.length} waiting in all` : lp.length ? `${lp.length} lesson${lp.length > 1 ? 's' : ''} waiting for a decision (the Team Lead decides most)` : '');
  const run = S.running || [], rn = run.filter((p) => p.status === 'running').length, un = run.filter((p) => p.status === 'unknown').length;
  set('running', un, 'info', `${rn} running` + (un ? ` · badge: ${un} not checked (Unknown)` : ''));
  const kf = S.keysFlagged || 0, kn = (S.keys || []).length;
  set('keys', kf, 'flag', `${kn} key${kn === 1 ? '' : 's'}` + (kf ? ` · ⚑ ${kf} use${kf > 1 ? 's' : ''} hid a value in the output or ${kf > 1 ? 'were' : 'was'} refused` : ''));
}
for (const a of document.querySelectorAll('#actbar .act')) {
  a.onmousedown = (e) => e.preventDefault(); // keep the focus where it was (a note, a terminal)
  a.onclick = (e) => { e.stopPropagation(); clickSection(a.dataset.sec); };
}
// the app's own menu, at the bottom of the activity bar. The window's X hides HQ to the tray (src/closing.js), so a
// real quit is here and in the tray icon's menu; main asks first when a session is busy
$('#appMenu').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu(r.right + 2, r.top, [
    ['Phone…', () => window.openPhone()],
    null,
    ['Hide to the tray (everything keeps running)', () => hq.hideApp()],
    ['Quit Claude HQ', () => hq.quitApp()],
  ]);
};
hq.onQuitAsk(async (t) => {
  const asked = modal(t.title, t.body, ['Quit', 'Keep running']);
  hq.quitReply('shown');
  hq.quitReply((await asked) === 0 ? 'quit' : 'stay');
});
for (const b of document.querySelectorAll('.panel-hide')) b.onclick = () => hidePanel();
addEventListener('mousedown', (e) => {
  if (overlay && !e.target.closest('#panel, #actbar, #menu, #toast, #capture, .modal-back')) { overlay = false; applyLayout(); }
});
document.querySelectorAll('.split').forEach((sp) => {
  sp.addEventListener('mousedown', (e) => {
    e.preventDefault(); sp.classList.add('drag');
    const which = sp.dataset.split, x0 = e.clientX, sec = LAY.section;
    const w0 = (which === 'panel' ? $('#panel') : $('#board')).getBoundingClientRect().width;
    const move = (ev) => {
      const d = ev.clientX - x0;
      if (which === 'panel') LAY.widths[sec] = Math.round(Math.max(SEC_MIN[sec], Math.min(SEC_MAX[sec], w0 + d)));
      else LAY.board = Math.round(Math.max(240, Math.min(760, w0 - d)));
      applyLayout(); fitActive();
    };
    const up = () => { sp.classList.remove('drag'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveLayout(); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });
});
addEventListener('resize', () => { if (S) applyLayout(); fitActive(); });
// any change to the terminal area's size (window, splitters, the panel opening or closing) refits xterm and
// resizes the pty to match
new ResizeObserver(() => fitActive()).observe($('#terms'));

// ------------------------------------------------------------ tree
async function children(dir, force) {
  if (!force && kids.has(dir)) return kids.get(dir);
  const c = await hq.listDir(dir); kids.set(dir, c); return c;
}
let treeGen = 0;
async function renderTree() {
  treeKey = treeSig();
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
    if (expanded.has(p)) expanded.delete(p); else { expanded.add(p); await children(p, true); }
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
  // sessions closed in this folder or below it (by the Team Lead or from the board), newest first: reopen resumes the
  // conversation in the same tab
  const norm = (x) => String(x || '').replace(/[\\/]+$/, '').toLowerCase();
  const inside = (c) => norm(c) === norm(p) || norm(c).startsWith(norm(p) + '\\') || norm(c).startsWith(norm(p) + '/');
  const closedHere = isDir ? (S.closedWorkers || []).filter((x) => inside(x.cwd)).sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0)).slice(0, 8) : [];
  items.push(['Insert path into current session', () => S.activeTabId && insertPaths(S.activeTabId, [p])]);
  items.push(null);
  if (closedHere.length) {
    for (const x of closedHere) {
      const label = `Reopen closed session: ${x.name} (${ago(x.closedAt)})`;
      items.push([label.length > 70 ? label.slice(0, 69) + '…' : label, () => hq.reopenClosed(x.id)]);
    }
    items.push(null);
  }
  items.push([isDir ? 'Open in Explorer' : 'Open', () => hq.openPath(p)]);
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
// scroll a strip (only the strip, never the page) so its active tab is fully visible, clear of the fade at the edges
function revealIn(strip, tab) {
  if (!strip || !tab) return;
  const sr = strip.getBoundingClientRect(), ar = tab.getBoundingClientRect();
  const pad = Math.max(0, Math.min(24, (sr.width - ar.width) / 2));
  if (ar.left < sr.left + pad || ar.width > sr.width) strip.scrollLeft += ar.left - sr.left - pad;
  else if (ar.right > sr.right - pad) strip.scrollLeft += ar.right - sr.right + pad;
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
  const el = h('div', 'term' + (WorkerLock.isWorker(id) ? ' worker' : '')); el.dataset.id = id;
  $('#terms').append(el);
  const term = new Terminal({
    fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, monospace', fontSize: 13, lineHeight: 1.15,
    cursorBlink: true, scrollback: 20000, allowProposedApi: true, theme: THEME, macOptionIsMeta: true,
    // OSC 8 hyperlinks (Claude Code prints its links this way): xterm's default handler asks with confirm() and then
    // calls window.open(), which the window-open handler denies, so nothing opened. Open them straight in the browser.
    linkHandler: { activate: (_ev, uri) => hq.openUrl(uri, 'terminal link'), allowNonHttpProtocols: false },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((_ev, uri) => hq.openUrl(uri, 'terminal'))); // plain URLs in the output
  term.open(el);
  term.onData((d) => { if (x.held) x.held.push(d); else hq.input(id, d); }); // held while a selection is being deleted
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
    if (WorkerLock.key(id, e)) return false; // a locked worker's tab: Tab goes to the bar's buttons
    if (e.type !== 'keydown') return true;
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && term.hasSelection() && !x.held && !WorkerLock.isLocked(id)) {
      const plan = selectionDeletePlan(term);
      if (plan.stops) { e.preventDefault(); deleteSelected(x, plan, e.timeStamp || performance.now()); return false; }
      // a selection on the input box that HQ can't delete exactly: nothing at all (no Backspace at Claude's cursor)
      if (!plan.outside) { e.preventDefault(); hq.pasteNote(`select delete: left alone, nothing sent (${plan.why})`); return false; }
    }
    if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'c' && term.hasSelection()) { hq.clipWrite(term.getSelection()); term.clearSelection(); return false; }
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') { if (term.hasSelection()) hq.clipWrite(term.getSelection()); return false; }
    if (e.ctrlKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      termPaste(id, term, e);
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

// Backspace or Delete with text selected by mouse in Claude Code's input box deletes that text, as in any text box.
// The selection is the terminal's own and Claude never sees it, so HQ moves Claude's cursor to the selection's end
// (Home, then one Right per character drawn before it, in one write), checks on screen that it is exactly there, and
// sends one Backspace per character in one more write (src/inputbox.js). The text vanishes at the key press already: a
// veil (veilSelection) shows the box as it will be until Claude has drawn it so, and the cursor is hidden meanwhile, so
// nothing jumps or flashes. Measured (Claude Code 2.1.337, hq.log): the veil is up 1-4 ms after the key and drawn in
// the next frame; Claude's own box follows 50-80 ms later on one row. A selection on the box that HQ can't
// delete exactly (over grey text, an emoji or a chip in the box, a check that fails) does nothing at all; a selection
// elsewhere (Claude's output, a dialog) leaves the key as before. Each use writes one `select delete` line to hq.log
// (counts and timings only, no text).
function selectionDeletePlan(term) {
  const pos = term.getSelectionPosition();
  if (!pos) return { why: 'no selection', outside: true };
  const base = term.buffer.active.baseY;
  const sel = { start: { x: pos.start.x, y: pos.start.y - base }, end: { x: pos.end.x, y: pos.end.y - base } };
  const snap = InputBox.snapOf(term, { cells: true });
  const box = InputBox.inputBox(snap);
  if (!box || sel.end.y < box.top || sel.start.y > box.end) return { why: 'selection outside the input box', outside: true };
  // Alt+drag makes a column (rectangle) selection, not a run of text: its mode is private, so unknown = one row only
  const sv = term._core && term._core._selectionService;
  const mode = sv ? sv._activeSelectionMode : undefined;
  if (mode === 3 || (mode === undefined && pos.start.y !== pos.end.y)) return { why: 'column selection' };
  const model = InputBox.boxModel(snap);
  if (model.why) return { why: model.why };
  const stops = InputBox.selectionStops(model, sel);
  if (stops.why) return { why: stops.why };
  return { model, stops };
}
// The selected text vanishes the moment the key is pressed: a "veil" in the terminal's background colour covers it,
// showing what the box will look like once Claude has deleted it: the rest of the end's row moved left to where the
// selection starts (a copy of that row as xterm drew it), the selection's other rows blank. Claude's real redraw
// later lands underneath, and the veil goes in the same frame. Nothing here touches the terminal's content, so a
// deletion that stops (the safety checks) just removes the veil and the text is back exactly as it was. Returns
// { remove } or null (no veil: the terminal is not drawn by xterm's DOM renderer, or has no size yet).
function veilSelection(x, stops) {
  const { term, el } = x;
  const screen = el.querySelector('.xterm-screen'), rowsEl = el.querySelector('.xterm-rows');
  const dims = term._core && term._core._renderService && term._core._renderService.dimensions;
  const cw = dims && dims.css.cell.width, ch = dims && dims.css.cell.height;
  if (!screen || !rowsEl || !(cw > 0) || !(ch > 0)) return null;
  const b = term.buffer.active, off = b.baseY - b.viewportY; // a box row (counted from baseY) -> a row on screen
  const dpr = window.devicePixelRatio || 1;
  const { start, end } = stops;
  const veil = document.createElement('div');
  veil.className = 'hq-veil';
  for (let y = start.y; y <= end.y; y++) {
    const vy = y + off;
    if (vy < 0 || vy >= term.rows) continue;
    const x0 = y === start.y ? start.x : 0;
    // its left edge on a whole device pixel (cells are fractional: a part-covered pixel would show a thin line of the
    // character underneath); the copy inside is shifted back, so it lines up with the real cells to the sub-pixel
    const left = Math.floor(x0 * cw * dpr) / dpr;
    const v = document.createElement('div');
    v.style.cssText = `left:${left}px;top:${vy * ch}px;width:${term.cols * cw - left}px;height:${ch}px`;
    const src = y === start.y && rowsEl.children[end.y + off];
    if (src) { // the end's row from the selection's end on, drawn where the selection starts
      const wrap = document.createElement('div');
      wrap.className = 'xterm-rows'; // xterm's own styles for its rows (font, colours, cell spans)
      wrap.style.cssText = rowsEl.style.cssText;
      Object.assign(wrap.style, { position: 'absolute', top: '0px', left: `${x0 * cw - left - end.x * cw}px`, width: `${term.cols * cw}px` });
      wrap.append(src.cloneNode(true));
      v.append(wrap);
    }
    veil.append(v);
  }
  screen.append(veil);
  el.classList.add('hq-veiled'); // the highlight is hidden too: at a fractional cell width a sliver of it shows at the veil's edge
  const subs = [term.onResize(() => remove()), term.onScroll(() => remove())]; // rows moved: show the real screen
  let gone = false;
  function remove() { if (gone) return; gone = true; subs.forEach((s) => s.dispose()); veil.remove(); el.classList.remove('hq-veiled'); }
  return { remove };
}

async function deleteSelected(x, plan, keyAt) {
  const { term, id, el } = x;
  const t0 = performance.now();
  x.held = []; // keys typed meanwhile wait, so they land after the deletion
  el.classList.add('hq-sel-busy'); // the cursor is hidden while it moves (style.css)
  let veil = null, veilAt = -1, frameAt = -1;
  try { veil = veilSelection(x, plan.stops); } catch (err) { hq.pasteNote(`select delete: no veil (${err.message})`); }
  if (veil) { veilAt = performance.now(); requestAnimationFrame(() => { frameAt = performance.now(); }); } // and the frame that first draws it
  let sentAt = -1, lastWrite = 0;
  const sub = term.onWriteParsed(() => { lastWrite = performance.now(); });
  // Claude's screen once it has handled the last write: Claude redraws once per write and every write moves the
  // cursor, so: its redraw parsed, then 15 ms without more output (300 ms at most; a read then shows the old cursor
  // and the check fails)
  const waits = []; // ms from each write to the screen read after it, for hq.log
  const read = () => new Promise((res) => {
    const r0 = performance.now();
    const tick = () => {
      const now = performance.now();
      if (sentAt < 0 || (lastWrite > sentAt && now - lastWrite >= 15) || now - r0 >= 300) { if (sentAt >= 0) waits.push(Math.round(now - sentAt)); res(InputBox.snapOf(term, { cells: true })); }
      else setTimeout(tick, 2);
    };
    tick();
  });
  const send = (k) => { sentAt = performance.now(); hq.input(id, k); };
  let r;
  try { r = await InputBox.deleteSelection({ send, read }, plan.model, plan.stops, { cols: term.cols }); } catch (err) { r = { ok: false, why: 'error: ' + err.message, sent: true }; }
  const sentBs = performance.now();
  // the veil, the highlight under it and the hidden cursor stay until Claude has drawn the box without the text: the
  // first redraw after the Backspaces that changes the box's text (removed in the same frame, so nothing flashes)
  const done = () => { sub.dispose(); if (veil) veil.remove(); el.classList.remove('hq-sel-busy'); if (r.ok) term.clearSelection(); };
  let redrawn = false;
  if (r.ok) {
    const boxNow = () => { const s = InputBox.snapOf(term); const bx = InputBox.inputBox(s); return bx ? s.typed.slice(bx.top, bx.end + 1).join('\n') : null; };
    await new Promise((res) => {
      const t = setTimeout(() => { s2.dispose(); res(); }, 400);
      const s2 = term.onWriteParsed(() => { if (boxNow() === plan.model.sig) return; redrawn = true; clearTimeout(t); s2.dispose(); res(); });
    });
  }
  done();
  const gone = performance.now();
  const held = x.held; x.held = null;
  for (const d of held) hq.input(id, d);
  const ms = (a, b) => Math.round(b - a);
  const shown = veilAt < 0 ? 'no veil' : `veil up ${ms(keyAt, veilAt)} ms after the key, ${frameAt >= 0 ? `text hidden in the frame at ${ms(keyAt, frameAt)} ms` : 'no frame drawn meanwhile'}`;
  hq.pasteNote(r.ok ? `select delete: ${r.deleted} character(s) over ${plan.stops.rowsCrossed + 1} row(s), ${r.writes} writes (${r.way}; reads after ${waits.join('/')} ms); ${shown}, Backspaces sent ${ms(keyAt, sentBs)} ms after the key, box redrawn without it at ${ms(keyAt, gone)} ms${redrawn ? '' : ' (no redraw seen)'}`
    : `select delete: stopped, nothing deleted (${r.why})${r.sent ? ', the cursor was moved' : ''}, ${shown}, text back at ${ms(keyAt, gone)} ms`);
}

// Ctrl+V in a Claude terminal.
// An image (e.g. a Win+Shift+S snip): main saves it as a PNG in the app's temp folder (exactly as the clipboard has it)
// and its path is pasted (bracketed paste), which Claude Code turns into [Image #N] by reading the file. This replaced
// sending Alt+V (0.6.0 and before): Claude Code's own Alt+V on Windows starts a new PowerShell, loads Windows Forms,
// reads the clipboard and re-encodes the image to PNG, which took most of a second. The file has to be complete before
// the path goes in (Claude Code reads it at once), so this waits for the save; if it fails, Alt+V is sent as before.
// Text, copied files and anything else go exactly as before: text read and pasted (bracketed, multi-line kept), else
// Alt+V if there is an image after all, else Ctrl+V. HQ_TERM_PASTE=altv brings back the old way for images.
// Every paste writes one `term paste` line to hq.log (ms after the keydown, no clipboard content).
async function termPaste(id, term, e) {
  const T = termPasteTimer(e), x = terms.get(id);
  x.pasting = (x.pasting || 0) + 1; // the locked tab's bar waits for it (worker-lock.js)
  const altv = (how) => { T.marks.kind = 'image'; T.marks.how = how; hq.pasteWatch(T.id, id); hq.input(id, '\x1bv'); T.mark('input'); };
  try {
    if (TERM_PASTE !== 'altv') {
      T.mark('sent');
      const kind = await hq.clipKind({ id: T.id, t0: T.t0, term: true });
      T.mark('answer');
      if (kind === 'recording') {
        const f = await hq.clipRecording();
        if (f) { T.marks.kind = 'recording'; term.paste(quotePath(f) + ' '); T.mark('input'); noteFilePaste('terminal, screen recording', [f], e.timeStamp); return; }
      }
      if (kind === 'image') {
        T.marks.kind = 'image';
        const r = await hq.saveClipboardImage(pastedName('png'), T.id).catch(() => null);
        if (r && r.ok) { T.marks.how = 'path'; hq.pasteWatch(T.id, id); term.paste(quotePath(r.file)); T.mark('input'); return; }
        altv('altvFallback'); return;
      }
    } else hq.pasteStart({ id: T.id, t0: T.t0 });
    const t = await hq.clipRead(); T.mark('read');
    if (t) { T.marks.kind = 'text'; term.paste(t); T.mark('input'); return; }
    const img = await hq.clipHasImage(); T.mark('hasImage');
    if (img) { altv('altv'); return; }
    const paths = await termClipFiles(term);
    if (paths.length) { T.marks.kind = 'file'; term.paste(paths.map(quotePath).join(' ') + ' '); T.mark('input'); noteFilePaste('terminal', paths, e.timeStamp); return; }
    T.marks.kind = 'other'; hq.input(id, '\x16'); T.mark('input');
  } catch { /* the paste just does nothing, as a failed clipboard read did before */ } finally { x.pasting--; T.finish(); }
}
// Copied files (Explorer, a Snipping Tool screen recording) for a terminal: neither text nor an image, and Electron's
// clipboard API cannot list files, so Chromium's own paste is run on the terminal and its paste event, caught before
// xterm sees it, has them as Files with real paths. Resolves to the paths, or [] (then Ctrl+V goes to Claude as before).
function termClipFiles(term) {
  return new Promise((resolve) => {
    const el = term.element;
    let done = false;
    const finish = (paths, why) => {
      if (done) return; done = true; el.removeEventListener('paste', on, true);
      if (!paths.length) hq.pasteNote(`term paste: no files on the clipboard (${why})`);
      resolve(paths);
    };
    const on = (ev) => {
      ev.preventDefault(); ev.stopImmediatePropagation();
      const cd = ev.clipboardData;
      finish(clipFilePaths(cd), `paste event with ${cd ? cd.files.length : 0} file(s), types ${cd ? [...cd.types].join(',') || 'none' : 'none'}`);
    };
    if (!el.contains(document.activeElement)) { finish([], 'the terminal lost the focus'); return; } // the paste would land elsewhere
    el.addEventListener('paste', on, true);
    hq.nativePaste();
    setTimeout(() => finish([], 'no paste event within 400 ms'), 400);
  });
}
// like pasteTimer (text boxes), but the marks go to main once the paste is finished and the 1.5 s stall watch is over
function termPasteTimer(e) {
  const t0 = performance.timeOrigin + e.timeStamp, at = () => performance.timeOrigin + performance.now() - t0;
  const id = [...crypto.getRandomValues(new Uint8Array(4))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const marks = { seen: at() };
  let last = performance.now(), gap = 0, finished = false, watched = false;
  const send = () => { if (finished && watched) hq.pasteMarks(id, marks); };
  const iv = setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - last - 5); last = n; }, 5);
  setTimeout(() => { clearInterval(iv); marks.rendererGap = gap; watched = true; send(); }, Math.max(0, 1500 - at()));
  return { id, t0, marks, mark(k) { marks[k] = at(); }, finish() { finished = true; send(); } };
}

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
function focusTerm(id) { if (window.Projects) Projects.toTerminal(); if (window.Search) Search.toTerminal(); const x = terms.get(id); if (x) x.term.focus(); }

// where the focus is now, as a function that puts it back (the note editor needs its caret too). For what opens over
// the page and gives the focus back when it closes: the search and the to-do drawer. A terminal's focus goes to the
// tab in front, which may be another one by then
function rememberFocus() {
  const el = document.activeElement, s = getSelection();
  const keep = el && el.isContentEditable && s.rangeCount ? [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] : null;
  return () => {
    if (!el || el === document.body || !el.isConnected || !el.offsetParent || el.closest('.xterm')) { focusTerm(S.activeTabId); return; }
    el.focus({ preventScroll: true });
    if (keep && keep[0].isConnected && keep[2].isConnected) try { getSelection().setBaseAndExtent(...keep); } catch {}
  };
}

// what an app shortcut does, as a function, or null when the key is none
function shortcutFor(e) {
  // Ctrl+B shows / hides the side panel with its last section, like VS Code (in a note, Ctrl+B is still bold: the
  // editor handles it first)
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyB') return togglePanel;
  // Ctrl+Shift+1..5 go to Folders, Notes, Playbook, Running, Keys (the icons top to bottom), Ctrl+Shift+7 to Projects, Ctrl+Shift+R to Reminders; Ctrl+Shift+E is Folders too,
  // as VS Code's Explorer. Claude Code binds none of these, and the note editor only uses Ctrl+Shift+8/9/Z.
  // (Ctrl+Shift+6 is the to-do drawer, todo.js; Ctrl+Shift+F the search, search.js)
  if (e.ctrlKey && e.shiftKey && !e.altKey) {
    const sec = { Digit1: 'folders', Digit2: 'notes', Digit3: 'playbook', Digit4: 'running', Digit5: 'keys', Digit7: 'projects', KeyE: 'folders', KeyR: 'reminders' }[e.code];
    if (sec) return () => jumpSection(sec);
  }
  if (e.ctrlKey && e.key === 'Tab') return () => cycle(e.shiftKey ? -1 : 1);
  // Ctrl+Shift so Claude keeps its own Ctrl+W / Ctrl+T in the prompt
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 't') return () => newSession(selected);
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'w') return () => { if (S.activeTabId) closeTab(S.activeTabId); };
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'i') return () => hq.devtools();
  if (e.ctrlKey && e.key.toLowerCase() === 'l' && e.shiftKey) return () => $('#askText').focus();
  if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') return () => { if (window.Notes) Notes.capture(); };
  return null;
}
function appShortcut(e) { const go = shortcutFor(e); if (go) go(); return !!go; }
addEventListener('keydown', (e) => { if (!e.target.closest('.xterm') && appShortcut(e)) e.preventDefault(); });
function cycle(d) {
  const ids = S.tabs.map((t) => t.id);
  const i = ids.indexOf(S.activeTabId);
  const id = ids[(i + d + ids.length) % ids.length];
  if (id) { hq.activate(id); setTimeout(() => focusTerm(id), 30); }
}
const closedTerms = new Set(); // ids of tabs closed here: their late terminal output is dropped
// what Close and "Restart Claude" would cut short, for their question; '' = nothing, no question
function cutShort(t, what) {
  const busy = ['working', 'needs_approval', 'starting'].includes(t.live), n = t.keysRunning || 0;
  return [busy ? `It is still running: ${what} stops that work.` : '',
    n ? `${n > 1 ? n + ' commands' : 'A command'} with keys that it started ${n > 1 ? 'are' : 'is'} still running. ${n > 1 ? 'They go' : 'It goes'} on, but the session may not see the result.` : ''].filter(Boolean).join(' ');
}
async function closeTab(id) {
  const t = S.tabs.find((x) => x.id === id); if (!t) return;
  const why = cutShort(t, 'closing it');
  if (why) {
    const ok = await modal(`Close "${t.name}"?`, why + ' The conversation is kept and can be reopened from the folder tree.', ['Close it', 'Cancel']);
    if (ok !== 0 || !S.tabs.some((x) => x.id === id)) return;
  }
  hq.closeTab(id);
  closedTerms.add(id);
  const x = terms.get(id); if (x) { x.term.dispose(); x.el.remove(); terms.delete(id); }
  if (lastActive === id) lastActive = null; // a reopened tab (the Team Lead keeps its id) must be started again
}

// "Restart Claude" stops what the session is doing, as Close does: ask first
async function restartTab(t) {
  const now = S.tabs.find((x) => x.id === t.id); if (!now) return;
  const why = cutShort(now, 'a restart');
  if (why) {
    const ok = await modal(`Restart "${now.name}"?`, why + ' The conversation is kept, but the session does not go on by itself afterwards.', ['Restart it', 'Cancel']);
    if (ok !== 0 || !S.tabs.some((x) => x.id === t.id)) return;
  }
  hq.restart(t.id);
}

// ------------------------------------------------------------ render
let lastActive = null;
let notesTouched = 0; // when the manager last typed or clicked in the side panel (a note, a lesson, a Running form)
for (const ev of ['keydown', 'mousedown']) $('#panel').addEventListener(ev, () => { notesTouched = Date.now(); }, true);
// what the tab strip, the folder tree and the board show: a state push that changes none of it (most hook events)
// rebuilds nothing, so a click or double-click never lands on a replaced element
let tabsKey = '', treeKey = '', boardKey = '';
const tabsSig = () => JSON.stringify([S.tabs.map((t) => [t.id, t.name, t.live, t.keysRunning, t.role, (S.board[t.id] || {}).status, t.run, t.ctx, t.cwd, t.sessionId, t.resumeMissed ? t.resumeMissed.at : 0, t.waitingNotes]), S.activeTabId, S.closedLead, S.prevLeads]);
const treeSig = () => JSON.stringify([S.roots, [...expanded], selected, S.tabs.map((t) => t.cwd)]);
const boardSig = () => JSON.stringify([S.tabs.map((t) => [t.id, t.name, t.live, t.keysRunning, t.role, t.cwd, !!t.closeWhenDone, t.limit]), S.board, S.activeTabId, S.closedWorkers,
  (S.lessons || []).filter((l) => l.status === 'proposed').map((l) => [l.id, !!l.flagged]), (S.running || []).filter((x) => x.status === 'running').length]);
function render() {
  applyLayout();
  if (tabsSig() !== tabsKey) renderTabs();
  renderRemote();
  if (window.renderUsage) window.renderUsage(); // the plan usage meter (usage-meter.js)
  actBadges();
  for (const t of S.tabs) { ensureTerm(t.id); closedTerms.delete(t.id); }
  for (const [id, x] of terms) if (!S.tabs.some((t) => t.id === id)) { x.term.dispose(); x.el.remove(); terms.delete(id); closedTerms.add(id); }
  for (const [id, x] of terms) x.el.classList.toggle('active', id === S.activeTabId);
  WorkerLock.render(); // the strip and the bar of a worker's tab (worker-lock.js)
  if (window.Notes) Notes.refresh();
  if (window.Search) Search.refresh(); // its read-only conversation closes when another tab comes to the front (search.js)
  if (window.renderTodo) window.renderTodo(); // the To do button and the drawer (todo.js)
  if (window.renderPhone) window.renderPhone(); // the Phone window, while it is open (phone.js)
  renderSection(); // Playbook / Running, if on screen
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
        // the side panel sits beside the terminal: never pull the focus out of a note, a lesson or a Running form
        // the manager is typing in (clicking a tab or a card focuses its terminal by itself)
        // nor out of the open to-do drawer: what is typed there must not land in a terminal
        const inNotes = document.activeElement && document.activeElement.closest('#panel');
        if (!(inNotes && Date.now() - notesTouched < 3000) && !(window.Todo && Todo.isOpen())) ax.term.focus();
      });
    }
  }
  updateInfo();
  if (window.Projects) Projects.draw();
  if (boardSig() !== boardKey) renderBoard();
  if (treeSig() !== treeKey) renderTree();
}
function updateInfo() {
  $('#notesInfo').textContent = window.Notes ? Notes.info() : '';
  const t = S.tabs.find((x) => x.id === S.activeTabId);
  $('#termInfo').textContent = t ? `${t.cwd}   ·   session ${t.sessionId}   ·   Shift+Enter newline · drag files in to insert paths · Ctrl+click paths/links` : '';
}

// the Remote switches (top row): Remote Control on the Team Lead, on the Assistant (only while a tab has that role) and
// on the workers with open work (one switch for all of them, src/worker-remote.js), each on its own. Main keeps them on across restarts and connects again every time that session starts; the state and
// its details are in the tooltip.
const RC = [
  { id: 'rcSwitch', which: 'lead', key: 'remote', who: 'the Team Lead', names: ['Lead', '★'] },
  { id: 'rcAssistant', which: 'assistant', key: 'remoteAssistant', who: 'the Assistant', names: ['Assistant', '◆'] },
  { id: 'rcWorkers', which: 'workers', key: 'remoteWorkers', who: 'the workers', names: ['Workers', 'W'] },
];
const rcText = (st, who) => ({
  off: `Remote Control on ${who}: off\nClick to keep ${who} reachable from the Claude app (Code tab) and claude.ai/code while Claude HQ is open.`,
  connecting: `Remote Control on ${who}: connecting…`,
  active: `Remote Control on ${who}: active\nChat with ${who} from the Claude app (Code tab) or claude.ai/code. Click twice to turn off.`,
  disconnecting: `Remote Control on ${who}: turning off…`,
  failed: `Remote Control on ${who}: failed`,
})[st];
// the workers' switch: what it does stands in its tooltip in every state
const rcWorkersText = (st) => ({ off: 'Remote Control on the workers: off', connecting: 'Remote Control on the workers: on, connecting…', active: 'Remote Control on the workers: on',
  disconnecting: 'Remote Control on the workers: turning off…', failed: 'Remote Control on the workers: failed' })[st] + (st === 'off' ? '\nClick to turn it on.' : '') +
  '\nA worker shows in the Claude app (Code tab) while it has open work, so you can answer its permission prompts from your phone. It leaves the list when it is done.' + (st === 'active' ? '\nClick twice to turn off.' : '');
function renderRemote() {
  const asst = S.tabs.some((t) => t.role === 'assistant');
  $('#rcAssistant').classList.toggle('hidden', !asst);
  for (const x of RC) {
    const b = $('#' + x.id), rc = S[x.key] || { on: false, status: 'off' };
    const st = rcText(rc.status, '') ? rc.status : 'off';
    b.dataset.state = st;
    b.classList.toggle('on', !!rc.on);
    b.setAttribute('aria-pressed', rc.on ? 'true' : 'false');
    const at = rc.since ? new Date(rc.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    b.title = (x.which === 'workers' ? rcWorkersText(st) : rcText(st, x.who)) + (st === 'active' && at && x.which !== 'workers' ? `\nActive since ${at}.` : '') + (rc.detail ? '\n' + rc.detail : '') + (st === 'failed' || st === 'connecting' ? '\nClick twice to turn off.' : '');
    // after a first press while on, main waits 4 s for a second one before it turns Remote Control off
    const armed = !!(rc.on && rc.armed);
    b.classList.toggle('arm', armed);
    // each has a short name too for a narrow window (topbar.js): ★ and ◆ as on their tabs, W for the workers
    const names = armed ? ['Click again to turn off', 'Click again'] : x.names;
    b.querySelector('.lw').textContent = names[0]; b.querySelector('.ls').textContent = names[1];
    if (armed) b.title = 'Click again within 4 s to turn Remote Control off.\n' + b.title;
    b.setAttribute('aria-label', `Remote Control on ${x.who}` + (armed ? ': click again to turn off' : ''));
  }
  if (window.fitTopbar) fitTopbar();
}
// Main decides what a press does (OFF needs a second press) and logs where it came from. A click never leaves the
// keyboard focus on the switch, so a stray Space or Enter later can't press it; a press by keyboard (Tab to it, then
// Space or Enter) keeps the focus there. Keyboard and UI Automation presses both arrive as a click with detail 0 and
// no pointer type: the keydown just before tells them apart.
for (const { id, which } of RC) {
  const b = $('#' + id);
  let key = null; // the last Space / Enter keydown on the switch
  let down = null; // the last pointerdown / mousedown on it
  b.addEventListener('pointerdown', (e) => { down = { ev: 'pointerdown', type: e.pointerType, at: Date.now() }; });
  b.addEventListener('mousedown', (e) => {
    e.preventDefault(); // a pointer press does not take the focus
    if (!(down && down.ev === 'pointerdown' && Date.now() - down.at < 1500)) down = { ev: 'mousedown', type: '', at: Date.now() };
  });
  b.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') key = { key: e.key === ' ' ? 'Space' : 'Enter', at: Date.now(), repeat: e.repeat }; });
  b.addEventListener('click', (e) => {
    const k = key && Date.now() - key.at < 1500 ? key : null; key = null;
    const d = down && Date.now() - down.at < 1500 ? down : null; down = null;
    const pointerType = e.pointerType || '';
    const how = k ? 'keyboard' : (pointerType || e.detail > 0) ? 'pointer' : 'programmatic';
    hq.remotePress(which, { how, pointerType, detail: e.detail, isTrusted: e.isTrusted, key: k ? k.key : '', repeat: !!(k && k.repeat), down: d ? (d.ev + (d.type ? ':' + d.type : '')) : 'none',
      x: Math.round(e.screenX), y: Math.round(e.screenY), px: Math.round(e.clientX), py: Math.round(e.clientY), hasFocus: document.hasFocus(), visible: document.visibilityState });
    if (how !== 'keyboard') b.blur();
  });
}

// "Project - task" in two parts, so that where room is short the project gives way first and the task stays readable
function nameParts(name) { const m = /^(.{2,30}?)(?:\s+[-–—|]\s+|:\s+)(\S.+)$/.exec(name); return m ? [m[1], m[2]] : null; }
function nameInto(el, name, lead = '') {
  const p = nameParts(name);
  if (!p) { el.textContent = lead + name; return el; }
  el.classList.add('two');
  el.append(h('span', 'pj', lead + p[0]), h('span', 'tk', p[1]));
  return el;
}
let dragTab = null, revealedTab = null, tabPressed = 0;
const CTX_BIG = 150000; // above this a tab's context size is highlighted
function renderTabs() {
  const bar = tabStrip($('#tabs'));
  const editing = bar.querySelector('input');
  if (editing) return;
  tabsKey = tabsSig();
  const keep = bar.scrollLeft, inView = activeInView(bar);
  bar.replaceChildren();
  for (const t of S.tabs) {
    const el = h('div', 'tab' + (t.id === S.activeTabId ? ' active' : '') + (t.role === 'lead' ? ' lead' : t.role === 'assistant' ? ' assistant' : ''));
    const big = typeof t.ctx === 'number' && t.ctx > CTX_BIG;
    el.title = `${t.name}\n${t.cwd}\n${stateText(t)}\nRuns on: ${t.run || 'default model'}` +
      (typeof t.ctx === 'number' ? `\nContext: ${Math.round(t.ctx / 1000)}k tokens` + (big ? ' (large: /compact or a fresh session would make each step cheaper)' : '') : '');
    const dot = h('span', 'dot ' + dotOf(t));
    const nm = nameInto(h('span', 'nm'), t.name);
    const x = h('button', 'x', '✕'); x.title = 'Close (Ctrl+Shift+W)';
    // a tab just brought to the front has its ✕ where the pointer is: the second press of a double click must not close it
    x.onclick = (e) => { e.stopPropagation(); if (Date.now() - tabPressed > 500) closeTab(t.id); };
    el.append(dot, nm);
    if (typeof t.ctx === 'number') el.append(h('span', 'ctx' + (big ? ' big' : ''), Math.round(t.ctx / 1000) + 'k'));
    // messages HQ has not typed yet (src/typing.js): it waits until the input box is empty and the session idle
    if (t.waitingNotes) {
      const { n, why } = t.waitingNotes, hint = h('span', 'qwait', `${n} note${n > 1 ? 's' : ''} waiting`);
      hint.title = `Claude HQ has ${n} message${n > 1 ? 's' : ''} for this session and types ${n > 1 ? 'them' : 'it'} in as soon as the session is idle and its input box is empty.` + (t.waitingNotes.step ? ` From the Team Lead: it gets ${n > 1 ? 'them' : 'it'} at its next step already.` : '') + (why ? `\nWaiting now: ${why}.` : '');
      el.append(hint);
    }
    // auto-resume gave up after a restart HQ started (src/restart-note.js): say so on the lead's tab; a click dismisses it
    if (t.resumeMissed) {
      const m = t.resumeMissed, hint = h('span', 'rmiss', '⟳ not sent');
      hint.title = `After HQ restarted, the note naming the busy workers was not typed into the Team Lead (${m.why}).
` +
        `Busy workers: ${(m.busy || []).join(', ') || 'none'}. Resume them yourself.
Click to dismiss.`;
      hint.onclick = (e) => { e.stopPropagation(); hq.dismissResume(); };
      el.append(hint);
    }
    el.append(x);
    el.onclick = () => { tabPressed = Date.now(); hq.activate(t.id); setTimeout(() => focusTerm(t.id), 30); };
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
        // auto-resume (src/restart-note.js): after a restart HQ started itself, one note into the lead naming busy workers
        [(S.autoResumeLead ? '✓ ' : '') + 'Auto-resume: after HQ restarts itself, tell the lead who was busy', () => hq.setUi({ autoResumeLead: !S.autoResumeLead })],
      ];
      showMenu(e.clientX, e.clientY, [
        ['Rename', () => renameTab(el, t)],
        ['Restart Claude (resume)', () => restartTab(t)],
        ['Reveal folder', () => hq.openPath(t.cwd)],
        ['Copy session id', () => hq.clipWrite(t.sessionId)],
        ...leadItems,
        // the manager's own assistant (src/roles.js): one at a time, its card right under the Team Lead's
        ...(t.role === 'lead' ? [] : [null, t.role === 'assistant'
          ? ['Stop being the Assistant', () => hq.setAssistant(t.id, false)]
          : ['Make this the Assistant', () => {
            hq.setAssistant(t.id, true);
            // its tools are listed when its Claude starts, so a running one gets notes_append at its next start
            if (!['paused', 'exited'].includes(t.live)) toast(`${t.name} is the Assistant. It can add to your notes after its Claude restarts.`, 'Restart now', () => restartTab(t));
          }]]),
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
  tabFloors(bar);
  bar.scrollLeft = keep;
  // bring the active tab into view only when it changes: this re-renders on every state update, and a strip
  // the manager scrolled by hand must not jump back each time. One that was in view stays so when a tab got wider (a
  // longer name, a context number)
  if (revealedTab !== S.activeTabId || (inView && !activeInView(bar))) { revealedTab = S.activeTabId; revealIn(bar, bar.querySelector('.tab.active')); }
  stripFade(bar);
}
// When the tabs don't all fit they get narrower, but a name keeps its first NAME_MIN pixels (about 14 letters; a shorter
// one stays whole) beside whatever marks its tab has; from there on the row scrolls. Of "Project - task" the project
// shrinks first, to PROJ_MIN (about 5 letters), and the task keeps TASK_MIN (about 16)
const NAME_MIN = 100, PROJ_MIN = 42, TASK_MIN = 112;
function tabFloors(bar) {
  bar.classList.add('natural');
  const wide = (e) => e.getBoundingClientRect().width;
  const wants = [...bar.children].map((el) => { const nm = el.querySelector('.nm'), p = nm.querySelector('.pj'); return [el, wide(el), wide(nm), p && [p, wide(p), wide(nm.querySelector('.tk'))]]; });
  bar.classList.remove('natural');
  for (const [el, w, name, two] of wants) {
    let least = Math.min(name, NAME_MIN);
    if (two) {
      const pj = Math.min(two[1], PROJ_MIN);
      two[0].style.minWidth = Math.ceil(pj) + 'px';
      least = Math.min(name, pj + 5 + Math.min(two[2], TASK_MIN) + 12); // 5: the gap; 12: the Assistant's ◆
    }
    el.style.minWidth = Math.ceil(w - name + least) + 'px';
  }
}
function activeInView(strip) {
  const a = strip.querySelector('.tab.active'); if (!a) return false;
  const s = strip.getBoundingClientRect(), r = a.getBoundingClientRect();
  return r.left >= s.left - 1 && r.right <= s.right + 1;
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
function renameTab(el, t) {
  const nm = el.querySelector('.nm');
  const inp = h('input'); inp.value = t.name;
  nm.replaceWith(inp); el.style.minWidth = ''; inp.focus(); inp.select();
  revealIn($('#tabs'), el); // the input is wider than the name: keep the whole tab in view
  let finished = false; // Enter or Escape removes the input, which fires blur: finish only once
  const done = (ok) => { if (finished) return; finished = true; if (ok && inp.value.trim()) hq.rename(t.id, inp.value); inp.remove(); renderTabs(); };
  inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); };
  inp.onblur = () => done(true);
  inp.onclick = (e) => e.stopPropagation();
}

// ------------------------------------------------------------ board
function liveText(l) {
  return { paused: 'Paused — open to resume', starting: 'Starting…', working: 'Working', waiting: 'Idle', needs_approval: 'Needs your approval', exited: 'Stopped' }[l] || l;
}
// at rest, but a command with keys (keys_run) it started still runs: it is at work, and says with what
const keysOn = (t) => t.live === 'waiting' && t.keysRunning > 0;
const dotOf = (t) => (t.limit && t.live !== 'needs_approval' ? 'paused' : keysOn(t) ? 'working' : t.live);
const KEYS_TEXT = 'Command running';
// "Idle" only when its card asks for nothing
function stateText(t) {
  const c = S.board[t.id] || {};
  if (keysOn(t)) return KEYS_TEXT + ' (with keys)';
  return t.live === 'waiting' && ['needs_input', 'blocked'].includes(c.status) ? STATUS_TEXT[c.ready ? 'ready' : c.status] : liveText(t.live);
}
const STATUS_TEXT = { working: 'Working', needs_input: 'Needs you', ready: 'Ready for review', blocked: 'Blocked', done: 'Done', idle: 'Idle' };
function bucket(t, c) {
  const busy = t.live === 'working' || t.live === 'starting' || keysOn(t);
  if (t.live === 'needs_approval' || (!c.ready && (c.status === 'needs_input' || c.status === 'blocked'))) return 0;
  if (c.ready && !busy) return 1; // while it works again it stands under Working
  if (busy || t.limit) return 2;
  if (c.status === 'done') return 4;
  return 3;
}
const BUCKETS = ['Needs you', 'Ready for review', 'Working', 'Idle or paused', 'Done'];
const openHist = new Set();
const openCards = new Set(); // cards the manager unfolded (tab ids, or 'closed:<id>'); every card starts folded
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
    toast(r.duplicate ? 'That lesson is already in the Playbook.' : 'Added to the Playbook for your review.', 'Open Playbook', () => showSection('playbook'));
  };
  ta.onkeydown = (e) => { if (e.key === 'Enter' && e.ctrlKey) send.click(); if (e.key === 'Escape') cancel.click(); };
  const row = h('div', 'fbrow'); row.append(sc, h('span', 'grow'), cancel, send);
  box.append(ta, row, h('div', 'fbhint', 'It becomes a proposed lesson in the Playbook (the book icon on the far left). Nothing applies until it is approved there.'));
  setTimeout(() => { if (!ta.isConnected) return; if (document.activeElement === document.body || !document.activeElement || document.activeElement.closest('.card')) ta.focus(); }, 0);
  return box;
}
let boardDirty = false;
// "Ready for review" (src/ready.js): what the manager's yes starts; unfolded also its links and what GitHub says
function readyLines(card, c, isOpen) {
  const n = h('div', 'readyl'), tx = h('div', isOpen ? null : 'one'); tx.append(h('b', null, 'With your yes: ')); withLinks(tx, c.ready.yes);
  if (!isOpen) n.title = c.ready.yes; n.append(tx); card.append(n);
  if (!isOpen || !(c.ready.links.length || c.ready.facts)) return;
  const l = h('div', 'rlinks');
  for (const x of c.ready.links) { const e = h('a', null, x.label); e.title = x.url; e.onclick = (ev) => { ev.stopPropagation(); hq.openUrl(x.url, 'board'); }; l.append(e); }
  if (c.ready.facts) l.append(h('span', null, c.ready.facts));
  card.append(l);
}
// sessions stopped by the plan's usage limit (src/plan-limit.js). auto: Claude Code says on its screen that it goes on
const limitTime = (at) => { const d = new Date(Math.ceil(at / 60_000) * 60_000), tm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? tm : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + tm; };
const limitLine = (t) => (t.limit.auto ? `Waits for the plan limit, goes on at ${limitTime(t.limit.until)}` : `Stopped by the plan limit until ${limitTime(t.limit.until)}`);
function limitText(tabs) {
  // one: "at 13:01"; of several with different times: "between 13:01 and 15:01"
  const part = (l, say) => { if (!l.length) return ''; const u = l.map((t) => t.limit.until), a = limitTime(Math.min(...u)), b = limitTime(Math.max(...u)); return say(l.length, a === b ? 'at ' + b : `between ${a} and ${b}`, a === b ? 'until ' + b : `until between ${a} and ${b}`); };
  const off = tabs.filter((t) => !t.limit.auto), own = (t) => t.role === 'assistant'; // your own chat: nobody else looks after it
  return [part(tabs.filter((t) => t.limit.auto), (n, at) => (n === 1 ? `1 session waits. It goes on by itself ${at}.` : `${n} sessions wait. They go on by themselves ${at}.`)),
    part(off.filter((t) => !own(t)), (n, at, until) => `${n === 1 ? '1 session is' : n + ' sessions are'} stopped ${until}. The Team Lead is told then.`),
    part(off.filter(own), (n, at, until) => `The Assistant is stopped ${until}. Write to it then, it does not go on by itself.`)].filter(Boolean).join(' ');
}
document.addEventListener('focusout', (e) => { if (e.target.closest && e.target.closest('.fb') && boardDirty) setTimeout(() => { if (!document.activeElement || !document.activeElement.closest('.fb')) renderBoard(); }, 0); });
function renderBoard() {
  if (!S) return;
  // don't rebuild the cards while the manager is typing feedback in one of them
  const ae = document.activeElement;
  if (ae && ae.closest && ae.closest('#cards .fb')) { boardDirty = true; boardKey = ''; return; }
  boardDirty = false;
  boardKey = boardSig();
  // the Team Lead decides most proposals; the ones it flagged are the manager's to decide
  const lpAll = (S.lessons || []).filter((l) => l.status === 'proposed'), lf = lpAll.filter((l) => l.flagged).length, lp = lpAll.length;
  const pl = $('#pbLink');
  // in a narrow board only the sign and the number stay (topbar.js)
  const [pn, pw] = lf ? [`⚑ ${lf}`, ` lesson${lf > 1 ? 's' : ''} flagged for you`] : lp ? [`📘 ${lp}`, ` lesson${lp > 1 ? 's' : ''} pending`] : ['', ''];
  pl.firstChild.textContent = pn; pl.lastChild.textContent = pw; // the same elements, or a press during an update is lost
  pl.title = (pn ? pn + pw + '\n' : '') + 'Open the Playbook';
  pl.classList.toggle('flagged', !!lf);
  pl.onclick = () => showSection('playbook');
  // Running opens from here too, in the side panel
  const rl = $('#runLink'), rn = (S.running || []).filter((p) => p.status === 'running').length;
  rl.firstChild.textContent = `⏱ ${rn}`;
  rl.title = `${rn} running\nOpen Running: everything that keeps running on its own`;
  rl.onclick = () => showSection('running');
  const lim = $('#limit'), limited = S.tabs.filter((t) => t.limit);
  lim.classList.toggle('hidden', !limited.length);
  lim.lastElementChild.textContent = limited.length ? limitText(limited) : '';
  const wrap = $('#cards');
  const closed = (S.closedWorkers || []).filter((x) => !x.cleared);
  const items = S.tabs.map((t) => ({ t, c: S.board[t.id] || {} })).map((o) => ({ ...o, b: bucket(o.t, o.c) }));
  for (const x of closed) if (x.card && x.card.ready) items.push({ x, t: { role: 'closed' }, c: x.card, b: 1 }); // closed, and still waits for the manager's yes
  items.sort((a, b) => a.b - b.b || (b.c.updatedAt || 0) - (a.c.updatedAt || 0));
  // the Team Lead's card is pinned on top, whatever its state, outside the groups and their counts (the summary
  // at the top of the Board still counts it)
  const lead = items.find((o) => o.t.role === 'lead');
  const asst = items.find((o) => o.t.role === 'assistant'); // and the Assistant's right under it
  const pinned = [lead, asst].filter(Boolean);
  const rest = items.filter((o) => !pinned.includes(o));
  const all = [0, 0, 0, 0, 0]; items.forEach((o) => all[o.b]++);
  $('#boardCounts').textContent = [all[0] && `${all[0]} need you`, all[1] && (!all[0] || LAY.board > 290) && `${all[1]} ready`].filter(Boolean).join(' · ') || `${all[2]} working`;
  if (window.fitBoardHead) fitBoardHead();
  const counts = [0, 0, 0, 0, 0]; rest.forEach((o) => counts[o.b]++);
  const frag = document.createDocumentFragment();
  let g = -1;
  for (const o of [...pinned, ...rest]) {
    const { t, c, b } = o;
    if (!pinned.includes(o) && b !== g) { g = b; frag.append(h('div', 'group' + (b === 1 ? ' rdy' : ''), `${BUCKETS[b]} · ${counts[b]}`)); }
    if (o.x) { frag.append(closedCard(o.x)); continue; }
    const isReady = !!c.ready && b === 1;
    const st = t.live === 'needs_approval' ? 'needs' : c.status || 'idle';
    // folded (default): dot, name, one-line headline, thin progress bar, and "Needs you" only when there is something;
    // a click unfolds the rest (summary, next steps, folder, history, 👍/👎). The name opens the session's tab.
    const isOpen = openCards.has(t.id) || (fbOpen && fbOpen.id === t.id);
    const card = h('div', `card s-${isReady ? 'ready' : st}` + (t.id === S.activeTabId ? ' active' : '') + (isOpen ? ' open' : ' folded'));
    const top = h('div', 'top');
    const asks = ['needs_input', 'blocked'].includes(c.status);
    const pillState = isReady ? 'rdy' : t.live === 'needs_approval' ? 'needs_approval' : t.limit && !asks ? 'working' : (t.live === 'working' || t.live === 'starting' || c.held || (keysOn(t) && !asks)) ? 'working' : c.status === 'done' ? 'done' : (c.status === 'needs_input' || c.status === 'blocked') ? c.status : t.live;
    const pillText = isReady ? 'Ready for review' : t.live === 'needs_approval' ? 'Approve in terminal' : t.limit && !asks ? 'Plan limit' : c.held ? 'Message on its way' : keysOn(t) && !asks ? KEYS_TEXT : (c.status === 'needs_input' || c.status === 'blocked') ? STATUS_TEXT[c.status] : c.status === 'done' && t.live !== 'working' ? 'Done' : liveText(t.live);
    const dot = h('span', 'dot ' + dotOf(t)); dot.title = keysOn(t) ? stateText(t) : pillText;
    const who = nameInto(h('span', 'who'), t.name, t.role === 'lead' ? '★ ' : t.role === 'assistant' ? '◆ ' : ''); who.title = t.name + '\nOpen its tab';
    who.onclick = (e) => { e.stopPropagation(); hq.activate(t.id); setTimeout(() => focusTerm(t.id), 30); };
    top.append(dot, who, h('span', 'chev', isOpen ? '▾' : '▸'));
    card.append(top);
    // on a line of its own, so the name keeps its room. Folded, only a state that asks for the manager gets one, unless
    // the "Needs you" line below says it already, or a command with keys that still runs; the dot carries the rest
    if (isOpen || keysOn(t) || ['needs_approval', 'blocked'].includes(pillState) || (pillState === 'needs_input' && !c.needs)) { const st1 = h('div', 'state'); st1.append(h('span', 'pill ' + pillState, pillText)); if (keysOn(t) && pillText !== KEYS_TEXT) st1.append(h('span', 'pill working', KEYS_TEXT)); if (isOpen && t.closeWhenDone) st1.append(h('span', 'cwd', 'closes by itself when done')); card.append(st1); }
    if (isOpen) card.append(h('div', 'where', t.cwd));
    if (c.headline) { const hl = withLinks(h('div', 'hl' + (isOpen ? '' : ' one')), c.headline); if (!isOpen) hl.title = c.headline; card.append(hl); }
    if (typeof c.progress === 'number') { const bar = h('div', 'bar'); const i = h('i'); i.style.width = c.progress + '%'; bar.append(i); card.append(bar); }
    if (t.limit) card.append(h('div', 'limitl', limitLine(t)));
    if (c.ready) readyLines(card, c, isOpen);
    else if (c.needs) { const n = h('div', 'needs'), tx = h('div', isOpen ? null : 'one'); tx.append(h('b', null, 'Needs you: ')); withLinks(tx, c.needs); if (!isOpen) n.title = c.needs; n.append(tx); card.append(n); }
    card.onclick = () => { if (String(getSelection())) return; if (openCards.has(t.id)) openCards.delete(t.id); else openCards.add(t.id); renderBoard(); };
    card.ondblclick = () => { hq.activate(t.id); setTimeout(() => focusTerm(t.id), 30); };
    if (!isOpen) { frag.append(card); continue; }
    if (c.skipped) card.append(h('div', 'skipd', 'You skipped: ' + c.skipped)); // brought back from the to-do drawer
    if (c.summary) card.append(withLinks(h('div', 'sum'), c.summary));
    if (c.next && c.status !== 'done') card.append(withLinks(h('div', 'next'), 'Next: ' + c.next));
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
    const ot = h('a', null, 'open tab'); ot.title = 'Open its tab (or double-click the card)';
    ot.onclick = (e) => { e.stopPropagation(); hq.activate(t.id); setTimeout(() => focusTerm(t.id), 30); }; meta.append(ot);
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
    frag.append(card);
  }
  // sessions closed with their card kept (keep_card, or from before 0.6.1): the last card stays, dimmed, with the
  // lead's summary, until it is cleared. Cleared ones are reopened from the folder tree (right-click a folder).
  const shut = closed.filter((x) => !(x.card && x.card.ready));
  if (shut.length) frag.append(h('div', 'group', `Closed · ${shut.length}`), ...shut.map(closedCard));
  function closedCard(x) {
      const c = x.card || {};
      const key = 'closed:' + x.id, isOpen = openCards.has(key);
      const card = h('div', 'card closed' + (c.ready ? ' s-ready' : '') + (isOpen ? ' open' : ' folded'));
      const top = h('div', 'top');
      const who = nameInto(h('span', 'who'), x.name); who.title = x.name;
      top.append(h('span', 'dot closed'), who, h('span', 'chev', isOpen ? '▾' : '▸'));
      card.append(top);
      if (isOpen) { const st1 = h('div', 'state'); if (c.ready) st1.append(h('span', 'pill rdy', 'Ready for review')); st1.append(h('span', 'pill closed', 'Closed')); card.append(st1); }
      card.onclick = () => { if (String(getSelection())) return; if (openCards.has(key)) openCards.delete(key); else openCards.add(key); renderBoard(); };
      const line = (!c.ready && x.summary) || c.headline;
      if (!isOpen) { if (line) { const hl = h('div', 'hl one', line); hl.title = line; card.append(hl); } if (c.ready) readyLines(card, c, false); return card; }
      card.append(h('div', 'where', x.cwd));
      if (x.summary) card.append(h('div', 'hl', x.summary));
      if (c.headline && c.headline !== x.summary) card.append(h('div', 'sum', 'Last card: ' + c.headline));
      if (c.ready) readyLines(card, c, true);
      const meta = h('div', 'meta');
      meta.append(h('span', null, `closed by ${x.closedBy === 'manager' ? 'you' : x.closedBy || 'Team Lead'} · ${ago(x.closedAt)}`));
      if (x.run) meta.append(h('span', null, `ran on ${x.run}${typeof x.ctx === 'number' ? ` · ${Math.round(x.ctx / 1000)}k context` : ''}`));
      const ro = h('a', null, 'reopen'); ro.title = 'Open the tab again and resume its conversation';
      ro.onclick = (e) => { e.stopPropagation(); hq.reopenClosed(x.id); };
      const cl = h('a', null, 'clear'); cl.title = 'Remove this card from the board (the conversation is kept: right-click its folder > Reopen closed session)';
      cl.onclick = (e) => { e.stopPropagation(); hq.clearClosed(x.id); };
      meta.append(ro, cl);
      card.append(meta);
      return card;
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
// An image pasted into a text box (e.g. a Win+Shift+S snip into the Ask box) is saved as a PNG in the app's temp
// folder and its path is typed in at the cursor, so the Team Lead gets a file it can open. Text pastes are untouched.
// (xterm's own hidden textarea is left alone: a terminal has its own Ctrl+V, see termPaste.)
// The path is typed in at once; the bytes are written in the background, exactly as pasted (no re-encoding).
const pasteBox = (t) => t && t.tagName === 'TEXTAREA' && !t.closest('.xterm') && TEMP_DIR;
function pastedName(ext) {
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const rnd = [...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `pasted-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}-${rnd}.${ext}`;
}
// types the path in at the cursor now; `save` writes the file and resolves to { ok, file, error }
function pasteImagePath(ta, name, save) {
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
  save().then((r) => { if (r && r.ok) toast('Pasted image saved: ' + r.file); else fail(r && r.error); }).catch((err) => fail(err.message));
}
// Ctrl+V / Shift+Insert: decide before Chromium's own paste starts. Chromium reads the whole clipboard image before
// it fires the paste event, and a Win+Shift+S snip is only produced by the Snipping Tool when asked, so that read
// held the box up. Here only the clipboard's formats are checked (instant): an image gets its path at once and main
// fetches the bytes in the background; anything else (text, copied files) is pasted the normal way.
// Each step is timed (ms after the browser got the key) and main writes one line per paste to hq.log.
addEventListener('keydown', (e) => {
  const paste = (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyV') || (e.shiftKey && !e.ctrlKey && !e.altKey && e.key === 'Insert');
  if (!paste || e.repeat || !pasteBox(e.target)) return;
  e.preventDefault();
  const ta = e.target;
  boxPasteKeyAt = e.timeStamp;
  const T = pasteTimer(e);
  T.marks.sent = T.at();
  hq.clipKind({ id: T.id, t0: T.t0 }).then((kind) => {
    T.marks.answer = T.at();
    if (document.activeElement !== ta) { T.done('inbox'); return; } // the box was left meanwhile: paste nowhere else
    if (kind === 'recording') {
      hq.clipRecording().then((f) => {
        if (document.activeElement !== ta) return;
        if (!f) { hq.nativePaste(); return; }
        const before = ta.value.slice(0, ta.selectionStart);
        ta.setRangeText((before && !/\s$/.test(before) ? ' ' : '') + quotePath(f) + ' ', ta.selectionStart, ta.selectionEnd, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        noteFilePaste('text box, screen recording', [f], e.timeStamp);
      });
      T.done('inbox'); return;
    }
    if (kind !== 'image') { hq.nativePaste(); T.done('inbox'); return; }
    const name = pastedName('png');
    pasteImagePath(ta, name, () => hq.saveClipboardImage(name, T.id));
    T.done('inbox');
  }).catch(() => { if (document.activeElement === ta) hq.nativePaste(); T.done('inbox'); });
}, true);
// times one paste: t0 is when the browser got the keydown (epoch ms, comparable with main's clock); `done` marks the
// path going in, then the next frame, and sends the marks (numbers only) once the 1.5 s stall watch is over
function pasteTimer(e) {
  const t0 = performance.timeOrigin + e.timeStamp, at = () => performance.timeOrigin + performance.now() - t0;
  const id = [...crypto.getRandomValues(new Uint8Array(4))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const marks = { seen: at() };
  // the renderer's own longest gap between 5 ms ticks while the paste goes on
  let last = performance.now(), gap = 0;
  const iv = setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - last - 5); last = n; }, 5);
  const T = { id, t0, at, marks, done(k) {
    marks[k] = at();
    requestAnimationFrame(() => setTimeout(() => { marks.frame = at(); }, 0));
    setTimeout(() => { clearInterval(iv); marks.rendererGap = gap; hq.pasteMarks(id, marks); }, Math.max(0, 1500 - at()));
  } };
  return T;
}
// Files on the clipboard (copied in Explorer, a Snipping Tool screen recording): their full paths, from the paste
// event's Files. A snip or any other plain image has no path, so it goes on to the image paste.
function clipFilePaths(cd) {
  return [...((cd && cd.files) || [])].map((f) => hq.pathForFile(f)).filter(Boolean);
}
// one hq.log line per file paste: where, how many, the extensions and when (no paths); t0 = the Ctrl+V keydown's
// event.timeStamp (null: not known, e.g. a paste from the context menu)
function noteFilePaste(where, paths, t0) {
  const ext = [...new Set(paths.map((p) => (/\.([A-Za-z0-9]{1,8})$/.exec(p) || [, '?'])[1].toLowerCase()))].join(',.');
  hq.pasteNote(`file paste (${where}): ${paths.length} file(s), .${ext}` + (t0 != null ? `, paths in ${Math.round(performance.now() - t0)} ms after the keydown` : ''));
}
let boxPasteKeyAt = -1e9; // the last Ctrl+V / Shift+Insert keydown in a text box (event.timeStamp)
// any other paste of an image (the normal way above, a copied image file…), or of copied files
document.addEventListener('paste', (e) => {
  const ta = e.target;
  if (!pasteBox(ta) || !e.clipboardData) return;
  if (e.clipboardData.getData('text/plain')) return;
  const paths = clipFilePaths(e.clipboardData);
  if (paths.length) {
    e.preventDefault();
    const before = ta.value.slice(0, ta.selectionStart);
    ta.setRangeText((before && !/\s$/.test(before) ? ' ' : '') + paths.map(quotePath).join(' ') + ' ', ta.selectionStart, ta.selectionEnd, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    noteFilePaste('text box', paths, performance.now() - boxPasteKeyAt < 5000 ? boxPasteKeyAt : null);
    return;
  }
  const item = [...e.clipboardData.items].find((it) => it.kind === 'file' && /^image\//.test(it.type));
  const g0 = performance.now();
  const file = item && item.getAsFile(); // must be read now: the clipboard data is gone after this handler
  if (!file) return;
  e.preventDefault();
  // this path is not the instant one: say so in hq.log, with how long Chromium held the paste event back
  hq.pasteNote(`paste event path (not Ctrl+V / Shift+Insert): image ${file.size} bytes, getAsFile ${Math.round(performance.now() - g0)} ms, event ${Math.round(performance.now() - e.timeStamp)} ms after it was created`);
  const sub = (file.type.split('/')[1] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const name = pastedName(sub === 'jpeg' ? 'jpg' : (sub.slice(0, 5) || 'png'));
  pasteImagePath(ta, name, () => file.arrayBuffer().then((buf) => hq.savePastedImage(name, new Uint8Array(buf))));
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
