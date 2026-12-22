// npm run test:top -- [--keep] [--shots <dir>] [--names]
// The top row (search, usage, Remote, To do: src/renderer/topbar.js) on a hidden HQ_DEV instance with made-up data and
// trusted clicks and keys: where it is, what shortens in which order at many window sizes, that nothing is cut or
// overlaps, where its pop-ups open, and that the terminals still fit. The tabs point at a missing folder, so no claude
// starts. --shots saves the screenshots there; --keep leaves the first instance running; --names checks only the names
// on the tabs.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const D = require('./dev-lib');

const argv = process.argv.slice(2);
const SHOTS = argv.includes('--shots') ? path.resolve(argv[argv.indexOf('--shots') + 1]) : null;
const sleep = D.sleep;
const root = path.join(os.tmpdir(), 'hq-top-check-' + Date.now());
let dir, dd;
const run = (script, args) => execFileSync(process.execPath, [path.join(__dirname, script), ...args], { encoding: 'utf8', env: D.cleanEnv() });
const cmd = (j) => run('dev-cmd.js', [...dd, JSON.stringify(j)]);
const js = (code) => { const out = cmd({ type: 'js', code: `(async () => { const wait = (ms) => new Promise((f) => setTimeout(f, ms)), q = (s) => document.querySelector(s), R = (s) => { const e = q(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }; ${code} })()` }); try { return JSON.parse(out); } catch { throw new Error(out.slice(0, 300) + ' in: ' + code.slice(0, 200)); } };
const stop = () => run('dev-cmd.js', [...dd, 'stop']).trim();

let failed = 0, passed = 0;
function ok(name, good, seen) {
  if (good) { passed++; console.log('  ok    ' + name); } else { failed++; console.log('  FAIL  ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 500))); }
}
function shot(name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  js(`for (const x of terms.values()) { x.term.reset(); x.term.write('\\x1b[?25l\\r\\n  \\x1b[90m(made-up data for this picture)\\x1b[0m\\r\\n\\r\\n\\x1b[38;5;173m●\\x1b[0m The new opening hours are on the test page.\\r\\n' + '\\x1b[' + x.term.rows + ';1H  \\x1b[90mthe last line of the terminal\\x1b[0m'); } await wait(150); return 1;`);
  run('dev-cmd.js', [...dd, 'shot', path.join(SHOTS, name + '.png').replace(/\\/g, '/')]);
}
async function click(sel, more = {}) { const p = js(`const r = R(${JSON.stringify(sel)}); return r && { x: Math.round(r.l + r.w / 2), y: Math.round(r.t + r.h / 2) };`); cmd({ type: 'click', ...p, ...more }); await sleep(250 + (more.again || 0)); }
async function key(keys) { cmd({ type: 'key', keys }); await sleep(250); }

const NAMES = ['Bakery website', 'Newsletter', 'Photo archive', 'Garden shop', 'Invoices 2026', 'Ticket printer', 'Weather page', 'Book club', 'Bike rental', 'Museum map', 'Recipe cards'];
// long names as real sessions have them; some with a context size
const LONG = ['Riskline - load time, npm kit, share preview', 'Bakery website - new opening hours', 'Newsletter December', 'Photo archive - sort by year', 'Garden shop - order form and prices', 'Invoices 2026', 'Ticket printer - paper jam warning', 'Weather page - rain map on phones', 'Book club', 'Bike rental - deposit refunds', 'Museum map - audio guide, Vietnamese texts'];
const launch = () => console.log(run('dev-hidden.js', [...dd, '--claude-dir', path.join(dir, 'claude'), '--no-ci', '--env', 'HQ_DEV_NO_USAGE=1']).trim().split('\n')[0]);
function begin(name, tabs, o = {}) {
  dir = path.join(root, name); dd = ['--data', dir.replace(/\\/g, '/')];
  const nowhere = path.join(dir, 'no-such-folder').replace(/\\/g, '/'), now = Date.now();
  const id = (i) => (i ? 'b' + String(i).padStart(7, '0') : 'a0ead001');
  const all = Array.from({ length: tabs }, (_, i) => ({ id: id(i), name: i ? (o.long ? LONG : NAMES)[i - 1] : 'Team Lead', ...(o.long && i % 3 !== 2 ? { ctx: 38000 + 41000 * i } : {}), cwd: nowhere, sessionId: '00000000-0000-4000-8000-0000' + id(i), ...(i ? { assignedBy: 'a0ead001' } : { role: o.role || 'lead' }) }));
  fs.mkdirSync(path.join(dir, 'claude', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    roots: [nowhere], expanded: [], selected: nowhere, activeTabId: id(o.active || 0), layout: { section: 'folders', collapsed: false, widths: {}, board: 380 }, tabs: all,
    board: Object.fromEntries(all.map((t, i) => [t.id, { status: 'working', headline: i ? 'Working on the ' + t.name.toLowerCase() : 'Coordinating the projects', summary: '', needs: i === 2 ? 'Send me the final price of the Christmas box.' : '', next: '', progress: 40, updatedAt: now, history: [] }])),
  }));
  fs.writeFileSync(path.join(dir, 'todos.json'), JSON.stringify({ version: 1, items: Array.from({ length: 11 }, (_, i) => ({ id: 'T' + (0x1000 + i).toString(16), text: 'Made-up item ' + (i + 1), project: '', session: null, createdAt: now, createdBy: 'Team Lead', doneAt: null, doneBy: null })) }));
  launch();
}
const usage = (session, week, opus) => {
  const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  cmd({ type: 'usage', fake: { at: -60000, payload: { subscription_type: 'max', rate_limits_available: true, rate_limits: { five_hour: { utilization: session, resets_at: at(3) }, seven_day: { utilization: week, resets_at: at(70) }, ...(opus ? { seven_day_opus: { utilization: opus, resets_at: at(70) } } : {}) } } } });
};

// Waits for the page to be laid out and the terminals to follow. A hidden window draws about once a second, and the
// terminals' new size comes with the next two frames, so never look after a fixed wait: 5 s, then it is a fault
const SETTLE = `await new Promise((f) => requestAnimationFrame(f)); await wait(30);
  for (let i = 0; i < 250; i++) { if ([...terms.values()].every((x) => { const p = x.fit.proposeDimensions(); return p.cols === x.term.cols && p.rows === x.term.rows; })) break; await wait(20); }`;
// what is wrong with the row and the terminals as they stand now
const LOOK = `${SETTLE}
  const STEPS = ['nokey', 'short', 'noreset', 'tight', 'icon'], bad = [], bar = q('#topbar'), t = bar && R('#topbar');
  if (!bar) bad.push('no top row');
  else {
    if (t.l !== 0 || t.t !== 0 || t.r !== innerWidth || t.h > R('#tabbar').h) bad.push('the row is not slim and over the whole width');
    const on = STEPS.filter((s) => bar.classList.contains(s));
    if (on.join() !== STEPS.slice(0, on.length).join()) bad.push('wrong order: ' + on);
    if (on.length) { const last = on[on.length - 1]; bar.classList.remove(last); if (bar.scrollWidth <= bar.clientWidth) bad.push('shortened without need: ' + last); bar.classList.add(last); }
    if (Math.abs(R('#tabbar').t - t.b) > 1) bad.push('the tabs are not right below');
  }
  const parts = ['#searchBar', '#usage', '#rcSwitch', '#rcAssistant', '#rcWorkers', '#todoBtn'].filter((s) => q(s).offsetParent).map((s) => ({ s, ...R(s) })).sort((a, b) => a.l - b.l);
  if (parts.length < 4) bad.push('a control is missing');
  const order = parts.map((p) => p.s).join(' '), want = ['#searchBar', '#usage', '#rcSwitch', '#rcAssistant', '#rcWorkers', '#todoBtn'].filter((s) => q(s).offsetParent).join(' ');
  if (order !== want) bad.push('wrong order: ' + order);
  const todo = R('#todoBtn'), first = R('#searchBar');
  if (Math.abs(todo.r - innerWidth) > .5) bad.push('To do is not at the right end');
  const use = R('#usage');
  if (use.l - first.r > 12) bad.push('the search is not directly left of the usage: ' + (use.l - first.r));
  if (first.w > 461) bad.push('the search field is wider than 460: ' + first.w);
  // the empty room is at the left, and only once the field has its full width or nothing is shortened by need
  if (first.l > 12 && first.w < 459) bad.push('the search field gave up width though there is room: ' + first.w + ', left ' + first.l);
  if (!/^To do\\s*\\d*$/.test(q('#todoBtn').innerText.trim()) || (S.todos.length && !(R('#todoBtn .tn').w > 0))) bad.push('To do or its number is shortened: ' + q('#todoBtn').innerText);
  parts.forEach((p, i) => {
    if (p.l < 0 || p.r > innerWidth + .5) bad.push(p.s + ' leaves the window');
    if (t && (p.t < t.t || p.b > t.b)) bad.push(p.s + ' is not in the row');
    if (i && parts[i - 1].r > p.l + .5) bad.push(p.s + ' lies over ' + parts[i - 1].s);
    // cut text: an element whose text is wider than the button it stands in
    const e = q(p.s), w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) { const g = document.createRange(); g.selectNodeContents(n); const c = g.getBoundingClientRect(); if (c.width && (c.right > p.r + .5 || c.left < p.l - .5)) bad.push(p.s + ' cuts "' + n.data + '"'); }
    const hit = document.elementFromPoint(p.l + p.w / 2, p.t + p.h / 2); if (!hit || !hit.closest(p.s)) bad.push(p.s + ' is covered');
  });
  if (q('#tabs').clientWidth + q('#newTab').offsetWidth < q('#center').clientWidth - 1) bad.push('the tabs share their row');
  const heads = ['#tabbar', '#board .pane-head', ...(q('#side').offsetParent ? ['#side .pane-head'] : [])].map(R);
  if (heads.some((h) => Math.abs(h.t - heads[0].t) > .5 || Math.abs(h.b - heads[0].b) > .5)) bad.push('the headings are not level: ' + JSON.stringify(heads.map((h) => [h.t, h.b])));
  // the Board's heading: on one line, nothing cut
  const bh = q('#board .pane-head'), bx = bh.getBoundingClientRect();
  for (const e of bh.children) { const c = e.getBoundingClientRect(); if (c.width && !e.classList.contains('grow') && (c.height > 26 || c.right > bx.right - 4 || c.left < bx.left)) bad.push('the Board heading wraps or is cut: ' + e.textContent); }
  for (const x of terms.values()) {
    const p = x.fit.proposeDimensions(), s = x.el.querySelector('.xterm-screen').getBoundingClientRect(), z = R('#terms');
    if (p.cols !== x.term.cols || p.rows !== x.term.rows) bad.push('terminal ' + x.term.cols + 'x' + x.term.rows + ', fits ' + p.cols + 'x' + p.rows);
    if (s.bottom > z.b + .5 || s.right > z.r + .5) bad.push('the last line or column is cut');
    if (z.b - s.bottom > 2 * s.height / x.term.rows) bad.push('room for another line');
  }
  if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) bad.push('the page is larger than the window');
  return { bad: [...new Set(bad)], steps: bar ? bar.className : '', win: [innerWidth, innerHeight], head: [...bh.children].map((e) => e.innerText).filter(Boolean).join(' '), parts: parts.map((p) => [p.s, Math.round(p.l), Math.round(p.r)]), text: q('#searchBar').innerText.trim(), rows: terms.get(S.activeTabId).term.rows };`;
const look = (before = '') => js(before + LOOK);
// the side panel shown (or opened over the terminal in a narrow window) or hidden
const panel = (on) => js(`LAY.collapsed = ${!on}; overlay = false; applyLayout(); return 1;`);

const SIZES = [[2560, 1440], [1920, 1080], [1480, 900], [1280, 860], [1100, 700], [900, 600], [640, 420]];
// the search's box under its field: centred on it, moved only as far as a 12 px margin at the window's edges needs
const underField = (v) => Math.abs(v.p.l - Math.max(12, Math.min((v.f.l + v.f.r - v.p.w) / 2, v.win[0] - 12 - v.p.w))) < 1.5;
async function sizes(label, withShots) {
  for (const [w, h] of SIZES) {
    cmd({ type: 'size', width: w, height: h }); await sleep(400);
    for (const on of [true, false]) {
      panel(on); const v = look();
      ok(`${label}, ${w}x${h}, side panel ${on ? 'shown' : 'hidden'}: ${v.steps || 'nothing shortened'}`, !v.bad.length, v);
      if (withShots && on) shot(`${withShots}-${w}x${h}`);
    }
  }
}

// what is wrong with the tabs' names: every name whole or with 12 letters or more, its marks beside it, no room kept
// empty while a name is cut, the tab in front in full view, the fade where there are more tabs
const TABS = `${SETTLE}
  const bad = [], bar = q('#tabs'), z = bar.getBoundingClientRect(), shown = [], tabs = [...bar.querySelectorAll('.tab')];
  for (const el of tabs) {
    // "Project - task": the task is what must stay readable; the project before it may shrink to a few letters
    const nm = el.querySelector('.nm'), pj = nm.querySelector('.pj'), tk = nm.querySelector('.tk') || nm, n = tk.getBoundingClientRect(), e = el.getBoundingClientRect(), text = tk.firstChild, cut = tk.scrollWidth > tk.clientWidth;
    if (pj && pj.scrollWidth > pj.clientWidth && pj.clientWidth < 38) bad.push('nothing readable left of the project: ' + pj.textContent + ' ' + pj.clientWidth);
    if (pj && tk.scrollWidth > tk.clientWidth + 1 && pj.clientWidth > 60) bad.push('the task is cut while its project has room: ' + pj.textContent);
    let k = 0; for (; k < text.length; k++) { const g = document.createRange(); g.setStart(text, k); g.setEnd(text, k + 1); if (g.getBoundingClientRect().right > n.right - (cut ? 10 : 0) + .5) break; }
    shown.push(cut ? text.data.slice(0, k) + '…' : text.data);
    if (k < 12 && k < text.length) bad.push('only "' + text.data.slice(0, k) + '" of "' + text.data + '"');
    if (cut && bar.scrollWidth <= bar.clientWidth && Math.abs(tabs[tabs.length - 1].getBoundingClientRect().right - z.right) > 2) bad.push('a name is cut though there is room');
    const marks = [...el.querySelectorAll('.ctx, .qwait, .rmiss')].map((m) => m.getBoundingClientRect());
    if (marks.some((m) => m.left < n.right || m.right > e.right)) bad.push('a mark lies over the name or sticks out: ' + text.data);
    const end = Math.max(n.right, ...marks.map((m) => m.right)), x = el.querySelector('.x').getBoundingClientRect();
    if (!el.classList.contains('active') && !el.querySelector('.rmiss') && e.right - end > 12) bad.push('empty room at the end of ' + text.data + ': ' + Math.round(e.right - end));
    if (el.classList.contains('active') && (x.left < end || x.right > e.right || getComputedStyle(el.querySelector('.x')).visibility !== 'visible')) bad.push('the tab in front has no free ✕');
    if (!S.tabs.some((t) => el.title.startsWith(t.name + '\\n') && t.name.endsWith(text.data))) bad.push('the tooltip lacks the name');
  }
  const a = q('#tabs .tab.active').getBoundingClientRect();
  if (a.left < z.left - .5 || a.right > z.right + .5) bad.push('the tab in front is not in full view');
  const max = bar.scrollWidth - bar.clientWidth;
  if (bar.classList.contains('more-r') !== (max > 1 && bar.scrollLeft < max - 1) || bar.classList.contains('more-l') !== (max > 1 && bar.scrollLeft > 1)) bad.push('the fade is wrong');
  return { bad: [...new Set(bad)], n: tabs.length, inView: tabs.filter((t) => { const r = t.getBoundingClientRect(); return r.left >= z.left - 1 && r.right <= z.right + 1; }).length, shown };`;
async function names(tabs, label = '') {
  for (const [w, h] of [[1480, 900], [1920, 1080], [900, 600], [640, 420]]) {
    cmd({ type: 'size', width: w, height: h }); await sleep(400);
    const v = js(TABS);
    ok(`${tabs} tab${tabs > 1 ? 's' : ''} with long names${label}, ${w}x${h}: ${v.inView} in view, ${v.shown.slice(0, 3).join(' | ')}`, !v.bad.length && v.n === tabs, v);
    if (w !== 640) shot(`names-${tabs}-tabs${label && '-marks'}-${w}x${h}`);
  }
}
async function tabNames() {
  begin('names', 12, { long: true, active: 11 });
  try {
    console.log('the names on the tabs'); usage(42, 31);
    cmd({ type: 'assistant', tab: 'b0000002' }); // its ◆ takes some of the name's room
    let v = js(TABS); ok('after a start the tab in front, the last one, is in view', !v.bad.length, v);
    await names(12);
    cmd({ type: 'size', width: 1480, height: 900 }); await sleep(400);
    v = js(`${SETTLE} const b = q('#tabs'); b.scrollLeft = 0; renderTabs(); const still = b.scrollLeft; b.scrollLeft = 1e6; for (const t of S.tabs) t.ctx = 1234000; renderTabs(); await wait(50); const a = q('#tabs .tab.active').getBoundingClientRect(), z = b.getBoundingClientRect(); return { scrolls: b.scrollWidth > b.clientWidth, still, right: a.right <= z.right + 1, left: a.left >= z.left - 1, cls: q('#tabs .nm').clientWidth };`);
    ok('a row scrolled by hand stays; the tab in front stays in view when context numbers appear, and its name keeps its room', v.scrolls && v.still === 0 && v.right && v.left && v.cls >= 70, v);
    v = js(`S.tabs[0].resumeMissed = { why: 'x', busy: [] }; for (const i of [2, 11]) S.tabs[i].waitingNotes = { n: 2, why: 'x' }; renderTabs(); ${TABS}`);
    ok('names with a context number, "2 notes waiting" and "not sent": ' + v.shown.slice(0, 3).join(' | '), !v.bad.length, v); shot('names-12-tabs-marks-1480x900');
    js(`q('#tabs').scrollLeft = 0; renderTabs(); return 1;`); shot('names-12-tabs-marks-left-1480x900');
    stop(); launch(); cmd({ type: 'size', width: 900, height: 600 }); await sleep(400);
    v = js(TABS); ok('also after a restart in a small window', !v.bad.length, v);

    console.log('the ✕');
    cmd({ type: 'size', width: 1480, height: 900 }); await sleep(400); js(`q('#tabs').scrollLeft = 0; ${SETTLE} return 1;`);
    const tab = (i) => js(`const e = document.querySelectorAll('#tabs .tab')[${i}], r = e.getBoundingClientRect(), b = e.querySelector('.x'), x = b.getBoundingClientRect(), hit = document.elementFromPoint(r.right - 12, r.top + r.height / 2); return { name: e.querySelector('.nm').textContent, l: r.left, w: r.width, x: Math.round(r.right - 12), y: Math.round(r.top + r.height / 2), mid: Math.round(r.left + r.width / 3), seen: getComputedStyle(b).visibility === 'visible', over: hit === b, xw: x.width, xh: x.height, inside: x.left >= r.left && x.right <= r.right + 1, tabs: S.tabs.map((t) => t.name), front: S.tabs.find((t) => t.id === S.activeTabId).name, rename: !!q('#tabs input') };`);
    const was = tab(1);
    cmd({ type: 'move', x: was.mid, y: was.y }); let on; for (let i = 0; i < 10; i++) { on = tab(1); if (on.seen) break; await sleep(200); }
    ok('a tab keeps no room for its ✕; with the pointer on it the ✕ comes over its end, and no width changes', !was.seen && on.seen && on.over && on.inside && on.xw >= 24 && on.xh >= 24 && on.w === was.w && on.l === was.l && js(TABS).bad.filter((b) => !/in front is not/.test(b)).length === 0, { was, on });
    shot('names-hover-1480x900');
    cmd({ type: 'click', x: on.x, y: on.y }); await sleep(500); v = tab(0);
    ok('a click on it closes that tab', v.tabs.length === 11 && !v.tabs.includes(was.name), v.tabs);
    cmd({ type: 'move', x: 400, y: 500 }); await sleep(1500);
    const t2 = tab(2);
    cmd({ type: 'click', x: t2.x, y: t2.y, double: true }); await sleep(600); v = tab(0);
    ok('a quick double click at a tab\'s end opens it for renaming and closes nothing', v.tabs.length === 11 && v.front === t2.name && v.rename, v);
    js(`const i = q('#tabs input'); if (i) i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return 1;`);
    const keep = (n) => js(`for (const t of S.tabs.slice(${n})) hq.closeTab(t.id); await wait(600); return S.tabs.length;`);
    cmd({ type: 'activate', tab: 'b0000003' }); keep(6); await names(6);
    cmd({ type: 'activate', tab: 'b0000002' }); await sleep(300);
    js(`for (const t of S.tabs) if (t.role === 'lead') hq.rename(t.id, LONGNAME); await wait(400); return 1;`.replace('LONGNAME', JSON.stringify(LONG[0])));
    cmd({ type: 'activate', tab: 'a0ead001' }); keep(1); await names(1);
    ok('no page errors', js(`return window.__errs || [];`).length === 0, js(`return window.__errs || [];`));
  } finally { console.log(stop()); }
}

async function main() {
  if (argv.includes('--names')) return done(await tabNames());
  begin('twelve', 12);
  try {
    usage(42, 31);
    console.log('12 tabs'); await sizes('Remote: Lead and Workers', '12-tabs');
    cmd({ type: 'assistant', tab: 'b0000001' });
    await sizes('with the Assistant switch', '12-tabs-assistant');
    usage(100, 96, 88);
    await sizes('three limits, Assistant', '12-tabs-three-limits');

    // the most the Board's heading says, at its narrowest and widest
    js(`S.lessons = Array.from({ length: 12 }, (_, i) => ({ id: 'L' + i, status: 'proposed', flagged: true, text: 'x', title: 'x' })); S.running = Array.from({ length: 24 }, (_, i) => ({ id: 'R' + i, name: 'x', status: 'running' })); for (const t of S.tabs) S.board[t.id] = { ...S.board[t.id], needs: 'x', status: 'needs_input' }; return 1;`);
    for (const [w, h, b] of [[640, 420, 240], [1480, 900, 240], [1480, 900, 300], [1480, 900, 380]]) {
      cmd({ type: 'size', width: w, height: h }); await sleep(400);
      const v = look(`LAY.board = ${b}; applyLayout(); renderBoard();`);
      ok(`long Board heading, ${w}x${h}, board ${b}: ${v.head}`, !v.bad.length && /12 need you$/.test(v.head), v);
      if (w === 640) shot('long-board-heading-640x420');
    }
    js(`LAY.board = 380; applyLayout(); return 1;`);

    js(`window.__a = [...document.querySelectorAll('#runLink *, #pbLink *')]; renderBoard(); return 1;`);
    ok('the links in the Board heading keep their elements (a press during an update is not lost)', js(`const now = [...document.querySelectorAll('#runLink *, #pbLink *')]; return now.length === 4 && now.every((e, i) => e === __a[i]);`));
    console.log('a command with keys that still runs');
    const KEYS = `const t = S.tabs.find((x) => x.role === 'worker' && x.id !== S.activeTabId), was = { ...t }, card = S.board[t.id]; t.live = 'waiting'; S.board[t.id] = { ...card, status: 'working', needs: '', headline: 'x' }; const draw = () => { renderTabs(); renderBoard(); const el = [...document.querySelectorAll('#tabs .tab')][S.tabs.indexOf(t)], c = [...document.querySelectorAll('#cards .card')].find((e) => e.querySelector('.who') && e.querySelector('.who').title.startsWith(t.name + '\\n')); return { tab: el.querySelector('.dot').className, tip: el.title.split('\\n')[2], dot: c.querySelector('.dot').className, pill: [...c.querySelectorAll('.pill')].map((e) => e.textContent).join() }; };
      const ask = async (f) => { f(t); await wait(100); const m = q('.modal'), s = m ? m.innerText : ''; if (m) [...m.querySelectorAll('button')].pop().click(); await wait(50); return s; };`;
    const kr = js(KEYS + ` const idle = draw(); t.keysRunning = 1; const run = draw(); S.board[t.id].status = 'needs_input'; S.board[t.id].needs = 'x'; const needs = draw(); const restart = await ask(restartTab), close = await ask((x) => closeTab(x.id)); const there = S.tabs.includes(t); Object.assign(t, was); delete t.keysRunning; S.board[t.id] = card; renderTabs(); renderBoard(); return { idle, run, needs, restart, close, there };`);
    ok('its tab and card show it, and are idle without one', kr.idle.tab === 'dot waiting' && kr.idle.tip === 'Idle' && kr.idle.pill === '' && kr.run.tab === 'dot working' && kr.run.dot === 'dot working' && kr.run.tip === 'Command running (with keys)' && kr.run.pill === 'Command running', kr);
    ok('beside a request for the manager, not instead of it', kr.needs.pill === 'Needs you,Command running', kr.needs);
    ok('Restart Claude and Close ask first, and Cancel does nothing', /Restart "[\s\S]*A command with keys that it started is still running/.test(kr.restart) && /Close "[\s\S]*A command with keys/.test(kr.close) && kr.there, kr);
    console.log('the smallest window: presses and pop-ups');
    cmd({ type: 'size', width: 640, height: 420 }); await sleep(400); panel(true);
    js(`window.__lw = q('#rcSwitch .lbl').firstChild; return 1;`);
    await click('#rcSwitch'); await sleep(300);
    ok('a click turns Remote on; its label stays the same element (a press during an update is not lost)', js(`return S.remote.on && !!q('#topbar #rcSwitch.on') && q('#rcSwitch .lbl').firstChild === window.__lw && __lw.nodeType === 1;`));
    ok('the workers\' switch is on from the start and says what it does', js(`return S.remoteWorkers.on && q('#rcWorkers').classList.contains('on') && q('#rcWorkers').title;`).includes('answer its permission prompts from your phone'));
    await click('#rcWorkers'); ok('its question fits too', js(`return q('#rcWorkers').classList.contains('arm') && S.remoteWorkers.on;`) && !look().bad.length, look());
    // both presses in one command: the switch waits 4 s for the second, and a new command can take that long to come
    await sleep(4500); ok('the question is gone when no second click came', js(`return !q('#rcWorkers').classList.contains('arm') && S.remoteWorkers.on;`));
    await click('#rcWorkers', { again: 800 }); await sleep(300); ok('the second click turns it off', js(`return !S.remoteWorkers.on && !q('#rcWorkers').classList.contains('on');`));
    await click('#rcWorkers'); await sleep(300); ok('one click turns it on again', js(`return S.remoteWorkers.on;`));
    await click('#rcSwitch'); let v = look();
    ok('the question before turning it off fits', js(`return q('#rcSwitch').classList.contains('arm');`) && !v.bad.length, v);
    await sleep(4500);
    for (const [w, h] of [[640, 420], [900, 600], [1480, 900]]) {
      cmd({ type: 'size', width: w, height: h }); await sleep(400); js(SETTLE + ' return 1;');
      const at = `${w}x${h}: `;
      const pop = () => js(`const p = R('#usagePop'), t = R('#topbar'); return { open: p.w > 0, under: !!t && p.t >= t.b && p.t - t.b < 10, x: Math.round(p.l + 20), y: Math.round(p.t + 20), pinned: q('#usage').classList.contains('pinned') };`);
      const popIs = async (open) => { let p; for (let i = 0; i < 8; i++) { p = pop(); if (p.open === open) break; await sleep(200); } return p; }; // a hidden window sees the mouse about once a second
      const u = js(`const r = R('#usage'); return { x: Math.round(r.l + r.w / 2), y: Math.round(r.t + r.h / 2) };`);
      cmd({ type: 'move', ...u }); const over = await popIs(true);
      cmd({ type: 'move', x: over.x, y: over.y }); await sleep(1800); const inside = pop();
      cmd({ type: 'move', x: 30, y: h - 40 }); const away = await popIs(false);
      ok(at + 'hovering the usage shows the details under the row, also while the mouse is in them, and leaving closes them', over.open && over.under && !over.pinned && inside.open && !away.open, { over, inside, away });
      js(`focusTerm(S.activeTabId); return 1;`); await key('Ctrl+Shift+N');
      v = js(`const c = R('#capture'), t = R('#tabbar'); return { c, t, win: [innerWidth, innerHeight], typing: !!document.activeElement.closest('#capture'), row: !!q('#topbar') };`);
      ok(at + 'quick capture opens below both rows, in the middle', v.row && v.typing && v.c.t >= v.t.b && v.c.b <= v.win[1] && Math.abs(v.c.l + v.c.r - v.win[0]) < 2, v);
      if (w !== 900) shot(`popup-capture-${w}x${h}`);
      await key('Escape');
      await click('#usage');
      v = js(`const p = R('#usagePop'), b = R('#usage'), t = R('#topbar'); return { p, b, t, win: [innerWidth, innerHeight], pinned: q('#usage').classList.contains('pinned') };`);
      ok(at + 'the usage details open right under the row, inside the window', v.pinned && v.t && v.p.t >= v.t.b && v.p.t - v.t.b < 10 && v.p.l >= 0 && v.p.r <= v.win[0] && v.p.b <= v.win[1] && v.p.l < v.b.r && v.p.r > v.b.l, v);
      if (w !== 900) shot(`popup-usage-${w}x${h}`);
      await key('Escape');
      await click('#searchBar');
      v = js(`const p = R('#search'), t = R('#topbar'), f = R('#searchBar'); return { p, t, f, win: [innerWidth, innerHeight], open: !q('#search').classList.contains('hidden') };`);
      ok(at + 'the search opens right under the row, inside the window', v.open && v.t && v.p.t >= v.t.b && v.p.t - v.t.b < 10 && v.p.l >= 0 && v.p.r <= v.win[0] && v.p.b <= v.win[1], v);
      ok(at + 'its list is under the field: centred on it, or as near as the window allows', underField(v), v);
      if (w !== 900) shot(`popup-search-${w}x${h}`);
      await key('Escape');
      js(`window.__n = 0; if (!window.__on) { __on = 1; for (const x of terms.values()) x.term.onResize(() => __n++); } return 1;`);
      await click('#todoBtn');
      const drawer = () => js(`await wait(300); const p = R('#todo'), b = R('#todoBtn'), t = R('#topbar'); const free = ['#searchBar', '#usage', '#rcSwitch', '#rcAssistant', '#rcWorkers', '#todoBtn'].filter((s) => q(s).offsetParent).filter((s) => { const r = R(s); return !document.elementFromPoint(r.l + r.w / 2, r.t + r.h / 2).closest(s); }); return { p, b, t, win: [innerWidth, innerHeight], open: Todo.isOpen(), focus: q('#todo').contains(document.activeElement), covered: free, resizes: __n };`);
      v = drawer();
      ok(at + 'the to-do drawer opens under the row, right-aligned under its button, covers nothing in the row and resizes no terminal', v.open && v.focus && !v.covered.length && v.p.t === v.t.b && v.b.b <= v.p.t && Math.abs(v.b.r - v.p.r) < .5 && v.p.b === v.win[1] && v.p.r === v.win[0] && v.resizes === 0, v);
      if (w !== 900) shot(`popup-todo-${w}x${h}`);
      await click('#usage');
      v = js(`const p = R('#usagePop'), t = R('#topbar'), e = document.elementFromPoint(p.l + p.w / 2, p.t + p.h / 2); return { p, t, win: [innerWidth, innerHeight], pinned: q('#usage').classList.contains('pinned'), top: !!e.closest('#usagePop'), open: Todo.isOpen() };`);
      ok(at + 'with the drawer open the usage details open over it, under the row, and it stays open', v.open && v.pinned && v.top && v.p.t >= v.t.b && v.p.r <= v.win[0] && v.p.b <= v.win[1], v);
      if (w !== 900) shot(`popup-todo-usage-${w}x${h}`);
      await key('Escape');
      v = drawer();
      ok(at + 'Escape closes the usage details first, the drawer stays with the keyboard', v.open && v.focus && js(`return q('#usagePop').classList.contains('hidden');`), v);
      const was = js(`return S.remote.on;`);
      await click('#rcSwitch'); await sleep(300);
      if (was) { await click('#rcSwitch'); await sleep(300); }
      v = drawer();
      ok(at + 'the Remote switch works with the drawer open, which stays with the keyboard', v.open && v.focus && js(`return S.remote.on;`) === !was, v);
      const spot = js(`const t = R('#topbar'), a = R('#searchBar'); return { x: Math.round(a.l / 2), y: Math.round(t.t + t.h / 2), room: Math.round(a.l) };`);
      if (spot.room > 20) {
        cmd({ type: 'click', x: spot.x, y: spot.y }); await sleep(250);
        ok(at + 'a click on an empty spot of the row closes the drawer', !js(`return Todo.isOpen();`), spot);
        await click('#todoBtn');
      }
      await click('#searchBar');
      v = js(`const p = R('#search'), e = document.elementFromPoint(p.l + p.w / 2, p.t + 20); return { todo: Todo.isOpen(), open: !q('#search').classList.contains('hidden'), top: !!e.closest('#search') };`);
      ok(at + 'the search opens from the row with the drawer open, which closes', !v.todo && v.open && v.top, v);
      await key('Escape');
      await click('#todoBtn'); await click('#todoBtn');
      v = js(`return Todo.isOpen();`);
      ok(at + 'the To do button closes the drawer again', !v, v);
    }
    cmd({ type: 'size', width: 640, height: 420 }); await sleep(400);
    v = js(`showSection('folders'); await wait(300); const t = R('#topbar'), p = R('#panel'); return { t, p, win: innerHeight, over: document.body.classList.contains('panel-open') };`);
    ok('the side panel that opens over the terminal starts below the row', v.over && v.t && Math.abs(v.p.t - v.t.b) <= 1 && v.p.b === v.win, v);
    shot('folded-panel-640x420');
    cmd({ type: 'size', width: 1480, height: 900 }); await sleep(400);
    v = js(`const b = q('#board'); b.style.display = 'none'; await wait(50); const r = R('#searchBar'), seen = r.w > 50 && !!document.elementFromPoint(r.l + 20, r.t + 8).closest('#searchBar'); b.style.display = ''; return seen;`);
    ok('the search does not depend on the board being there', v);
    ok('no page errors', js(`return window.__errs || [];`).length === 0, js(`return window.__errs || [];`));
    console.log('Windows light / dark');
    const seen = [];
    for (const s of ['light', 'dark']) { cmd({ type: 'media', features: { 'prefers-color-scheme': s } }); await sleep(200); seen.push(js(`const c = q('#topbar') && getComputedStyle(q('#topbar')); return [matchMedia('(prefers-color-scheme: light)').matches, c && c.backgroundColor, getComputedStyle(q('#searchBar')).color];`)); shot('windows-' + s); }
    ok('the same colours on both (HQ has one, dark look)', seen[0][0] && !seen[1][0] && seen[0][1] && seen[0][1] === seen[1][1] && seen[0][2] === seen[1][2], seen);
  } finally { if (!argv.includes('--keep')) console.log(stop()); }
  if (!argv.includes('--keep')) {
    begin('one', 1);
    try { console.log('1 tab, usage not read'); await sizes('1 tab', '1-tab'); } finally { console.log(stop()); }
    begin('one-assistant', 1, { role: 'assistant' });
    try {
      console.log('1 tab, the Assistant'); usage(42, 31);
      js(`hq.closeTab(S.tabs.find((t) => t.role === 'lead').id); return 1;`); await sleep(600); // HQ always starts with a Team Lead
      await sizes('1 tab, Assistant', '1-tab-assistant');
      ok('all three switches are there', js(`return !!q('#topbar #rcWorkers') && !!q('#topbar #rcAssistant') && !!q('#rcAssistant').offsetParent && S.tabs.length === 1 && S.tabs[0].role === 'assistant';`), js(`return S.tabs.map((t) => [t.name, t.role]);`));
    } finally { console.log(stop()); }
  }
  if (!argv.includes('--keep')) await tabNames();
  done();
}
function done() {
  console.log(`top-check: ${passed} ok, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
main().catch((e) => { console.error('top-check: ' + e.message.slice(0, 1500)); process.exit(1); });
