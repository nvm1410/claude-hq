// npm run test:top -- [--keep] [--shots <dir>]
// The top row (To do, search, usage, Remote: src/renderer/topbar.js) on a hidden HQ_DEV instance with made-up data and
// trusted clicks and keys: where it is, what shortens in which order at many window sizes, that nothing is cut or
// overlaps, where its pop-ups open, and that the terminals still fit. The tabs point at a missing folder, so no claude
// starts. --shots saves the screenshots there; --keep leaves the last instance running.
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
async function click(sel) { const p = js(`const r = R(${JSON.stringify(sel)}); return r && { x: Math.round(r.l + r.w / 2), y: Math.round(r.t + r.h / 2) };`); cmd({ type: 'click', ...p }); await sleep(250); }
async function key(keys) { cmd({ type: 'key', keys }); await sleep(250); }

const NAMES = ['Bakery website', 'Newsletter', 'Photo archive', 'Garden shop', 'Invoices 2026', 'Ticket printer', 'Weather page', 'Book club', 'Bike rental', 'Museum map', 'Recipe cards'];
function begin(name, tabs, o = {}) {
  dir = path.join(root, name); dd = ['--data', dir.replace(/\\/g, '/')];
  const nowhere = path.join(dir, 'no-such-folder').replace(/\\/g, '/'), now = Date.now();
  const id = (i) => (i ? 'b' + String(i).padStart(7, '0') : 'a0ead001');
  const all = Array.from({ length: tabs }, (_, i) => ({ id: id(i), name: i ? NAMES[i - 1] : 'Team Lead', cwd: nowhere, sessionId: '00000000-0000-4000-8000-0000' + id(i), ...(i ? { assignedBy: 'a0ead001' } : { role: o.role || 'lead' }) }));
  fs.mkdirSync(path.join(dir, 'claude', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    roots: [nowhere], expanded: [], selected: nowhere, activeTabId: 'a0ead001', layout: { section: 'folders', collapsed: false, widths: {}, board: 380 }, tabs: all,
    board: Object.fromEntries(all.map((t, i) => [t.id, { status: 'working', headline: i ? 'Working on the ' + t.name.toLowerCase() : 'Coordinating the projects', summary: '', needs: i === 2 ? 'Send me the final price of the Christmas box.' : '', next: '', progress: 40, updatedAt: now, history: [] }])),
  }));
  fs.writeFileSync(path.join(dir, 'todos.json'), JSON.stringify({ version: 1, items: Array.from({ length: 11 }, (_, i) => ({ id: 'T' + (0x1000 + i).toString(16), text: 'Made-up item ' + (i + 1), project: '', session: null, createdAt: now, createdBy: 'Team Lead', doneAt: null, doneBy: null })) }));
  console.log(run('dev-hidden.js', [...dd, '--claude-dir', path.join(dir, 'claude'), '--no-ci', '--env', 'HQ_DEV_NO_USAGE=1']).trim().split('\n')[0]);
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
  const parts = ['#todoBtn', '#searchBar', '#usage', '#rcSwitch', '#rcAssistant'].filter((s) => q(s).offsetParent).map((s) => ({ s, ...R(s) })).sort((a, b) => a.l - b.l);
  if (parts.length < 4) bad.push('a control is missing');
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

const SIZES = [[1920, 1080], [1480, 900], [1280, 860], [1100, 700], [900, 600], [640, 420]];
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

async function main() {
  begin('twelve', 12);
  try {
    usage(42, 31);
    console.log('12 tabs'); await sizes('one Remote switch', '12-tabs');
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
    console.log('the smallest window: presses and pop-ups');
    cmd({ type: 'size', width: 640, height: 420 }); await sleep(400); panel(true);
    js(`window.__lw = q('#rcSwitch .lbl').firstChild; return 1;`);
    await click('#rcSwitch'); await sleep(300);
    ok('a click turns Remote on; its label stays the same element (a press during an update is not lost)', js(`return S.remote.on && !!q('#topbar #rcSwitch.on') && q('#rcSwitch .lbl').firstChild === window.__lw && __lw.nodeType === 1;`));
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
      cmd({ type: 'move', x: 100, y: h - 120 }); const away = await popIs(false);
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
      v = js(`const p = R('#search'), t = R('#topbar'); return { p, t, win: [innerWidth, innerHeight], open: !q('#search').classList.contains('hidden') };`);
      ok(at + 'the search opens right under the row', v.open && v.t && v.p.t >= v.t.b && v.p.t - v.t.b < 10 && v.p.l >= 0 && v.p.r <= v.win[0] && v.p.b <= v.win[1], v);
      if (w !== 900) shot(`popup-search-${w}x${h}`);
      await key('Escape');
      js(`window.__n = 0; if (!window.__on) { __on = 1; for (const x of terms.values()) x.term.onResize(() => __n++); } return 1;`);
      await click('#todoBtn');
      v = js(`await wait(300); const p = R('#todo'), b = R('#todoBtn'); return { p, b, win: [innerWidth, innerHeight], open: Todo.isOpen(), left: !!q('#topbar .tleft #todoBtn'), resizes: __n };`);
      ok(at + 'the to-do drawer has the full height, leaves its button free and resizes no terminal', v.open && v.left && v.b.r <= v.p.l && v.p.t === 0 && v.p.b === v.win[1] && v.p.r === v.win[0] && v.resizes === 0, v);
      if (w !== 900) shot(`popup-todo-${w}x${h}`);
      await key('Escape');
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
      ok('both switches are there', js(`return !!q('#topbar #rcAssistant') && !!q('#rcAssistant').offsetParent && S.tabs.length === 1 && S.tabs[0].role === 'assistant';`), js(`return S.tabs.map((t) => [t.name, t.role]);`));
    } finally { console.log(stop()); }
  }
  console.log(`top-check: ${passed} ok, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
main().catch((e) => { console.error('top-check: ' + e.message.slice(0, 1500)); process.exit(1); });
