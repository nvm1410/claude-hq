// npm run test:lock -- [--shots <dir>] [--no-lock]
// A worker's tab in the window (src/renderer/worker-lock.js) on a hidden HQ_DEV instance with made-up data and trusted
// clicks and keys. The tabs point at a missing folder, so no claude starts: every key is kept, and what the page sends to a
// session is read in hq.log and on the bar. What a worker or the Team Lead really gets is test/type-lock.test.js.
// --no-lock: the worker's tab counts as the manager's own; the checks of the bar must then fail. About a minute.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const D = require('./dev-lib');

const argv = process.argv.slice(2);
const SHOTS = argv.includes('--shots') ? path.resolve(argv[argv.indexOf('--shots') + 1]) : null;
const NO_LOCK = argv.includes('--no-lock');
const sleep = D.sleep;
const dir = path.join(os.tmpdir(), 'hq-lock-check-' + Date.now() + '-' + process.pid);
const run = (script, args) => execFileSync(process.execPath, [path.join(__dirname, script), '--data', dir.replace(/\\/g, '/'), ...args], { encoding: 'utf8', env: D.cleanEnv() });
// straight through dev-cmd.json: one node start per command would take most of the time
async function cmd(c, out) {
  const f = path.join(dir, 'dev-cmd.json'), o = out && path.join(dir, out);
  const gone = async (p, want, what) => { for (let i = 0; fs.existsSync(p) !== want; i++) { if (i > 600) throw new Error(what + ': ' + JSON.stringify(c).slice(0, 200)); await sleep(20); } };
  if (o) fs.rmSync(o, { force: true });
  await gone(f, false, 'HQ is busy');
  fs.writeFileSync(f + '.new', JSON.stringify(c)); fs.renameSync(f + '.new', f);
  await gone(f, false, 'HQ did not take it');
  if (!o) return '';
  await gone(o, true, 'no answer'); await sleep(40);
  return fs.readFileSync(o, 'utf8');
}
const js = async (code) => { const o = await cmd({ type: 'js', code: `(async () => { ${code} })()` }, 'js-out.txt'); try { return JSON.parse(o); } catch { throw new Error(o.slice(0, 300) + ' in: ' + code.slice(0, 200)); } };
const WAIT = 2500;
let failed = 0, passed = 0;
function ok(name, good, seen) { if (good) { passed++; console.log('  ok    ' + name); } else { failed++; console.log('  FAIL  ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 900))); } }

const LONG = 'Bakery website - new opening hours, order form and the Christmas page for all three shops';
function makeData() {
  const nowhere = path.join(dir, 'no-such-folder'), now = Date.now();
  const tab = (id, name, o = {}) => ({ id, name, cwd: nowhere, sessionId: '00000000-0000-4000-8000-0000' + id, role: 'worker', assignedBy: null, ...o });
  const card = (headline) => ({ status: 'working', headline, summary: '', needs: '', next: '', progress: 40, updatedAt: now - 12 * 60e3, history: [] });
  const by = { assignedBy: NO_LOCK ? null : 'a0ead001' };
  fs.mkdirSync(path.join(dir, 'claude', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ roots: [nowhere], expanded: [], selected: nowhere, activeTabId: 'a0ead001', layout: { section: 'folders', collapsed: false, widths: {}, board: 380 },
    tabs: [tab('a0ead001', 'Team Lead', { role: 'lead' }), tab('b0000001', 'Newsletter', by), tab('b0000002', LONG, by), tab('b0000003', 'My own session'), tab('b0000004', 'Helper', { role: 'assistant' })],
    board: { a0ead001: card('Coordinating two projects'), b0000001: card('December issue is written'), b0000002: card('New opening hours are on the test page'), b0000003: card('New session'), b0000004: card('Sorting your notes') } }));
}
const look = () => js(`const bar = document.querySelector('#wlock'), strip = document.querySelector('#wstrip'), T = document.querySelector('#terms').getBoundingClientRect(), a = document.activeElement, t = a.closest('.term');
  const vis = (e) => !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0, box = (e) => { const r = e.getBoundingClientRect(); return [r.left - T.left, r.top - T.top, T.right - r.right, T.bottom - r.bottom].map(Math.round); };
  const ax = terms.get(S.activeTabId), cut = [...bar.querySelectorAll('button')].filter(vis).filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > T.right || b.getBoundingClientRect().bottom > T.bottom).map((b) => b.textContent);
  return { active: S.activeTabId, strip: vis(strip) ? strip.innerText.replace(/\\s+/g, ' ') : null, nameShown: strip.querySelector('.wname').clientWidth, stripBox: vis(strip) && box(strip), bar: vis(bar), text: bar.querySelector('.wtext').textContent, head: bar.querySelector('.whead').textContent, barBox: vis(bar) && box(bar), cut,
    buttons: [...bar.querySelectorAll('button')].filter(vis).map((b) => b.textContent), focus: t ? 'terminal ' + t.dataset.id : bar.contains(a) ? 'button ' + a.textContent : a.id || a.tagName, top: box(ax.el)[1], size: [ax.term.cols, ax.term.rows], errs: window.__errs || [], over: document.documentElement.scrollWidth > innerWidth };`);
const go = async (id) => { await cmd({ type: 'activate', tab: id }); await sleep(250); await js('focusTerm(S.activeTabId); return 1;'); };
const type = async (text) => { await cmd({ type: 'type', text }); await sleep(120); };
// Right after its start the page can stop for a second (0.21.1 did too): keys arrive late then, none is lost. So key() waits
// until the page has had them, and check() until what it looks for is there
const key = async (keys, only) => {
  await js(`if (window.__had === undefined) { window.__had = 0; for (const n of ['keydown', 'keyup']) window.addEventListener(n, () => window.__had++, true); } window.__had = 0; return 1;`);
  await cmd({ type: 'key', keys, ...(only ? { only } : {}) });
  const want = [].concat(keys).length * (only ? 1 : 2);
  for (const t0 = Date.now(); Date.now() - t0 < WAIT && await js('return window.__had;') < want;) await sleep(50);
  await sleep(120);
};
async function check(name, good, seen = (v) => v) {
  let v = await look();
  for (const t0 = Date.now(); !good(v) && Date.now() - t0 < WAIT;) { await sleep(100); v = await look(); }
  ok(name, good(v), seen(v));
  return v;
}
async function click(what) {
  const p = await js(`const b = [...document.querySelectorAll('#wlock button')].find((x) => x.dataset.do === ${JSON.stringify(what)}); if (!b) return null; const r = b.getBoundingClientRect(); return r.width ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null;`);
  if (!p) return ok('the button "' + what + '" is there', false);
  await cmd({ type: 'click', ...p }); await sleep(300);
}
async function shot(name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await js(`for (const x of terms.values()) { x.term.reset(); x.term.write('\\x1b[?25l\\r\\n  \\x1b[90m(made-up data for this picture)\\x1b[0m\\r\\n\\r\\n\\x1b[38;5;173m●\\x1b[0m The new opening hours are on the test page.\\r\\n\\r\\n  Next I check it on a phone and in two other browsers.\\r\\n'); } return 1;`);
  await cmd({ type: 'shot' }, 'shot.png'); await cmd({ type: 'shot' }, 'shot.png'); // the first of two can be an old frame
  fs.copyFileSync(path.join(dir, 'shot.png'), path.join(SHOTS, name + '.png'));
}

async function main() {
  fs.mkdirSync(dir, { recursive: true });
  makeData();
  console.log(run('dev-hidden.js', ['--claude-dir', path.join(dir, 'claude'), '--no-ci', '--env', 'HQ_DEV_NO_USAGE=1']).trim().split('\n')[0]);
  try {
    await cmd({ type: 'size', width: 1480, height: 900 }); await sleep(1500);
    let v;
    console.log('whose tab it is');
    for (const id of ['a0ead001', 'b0000003', 'b0000004']) { await go(id); v = await look(); ok('no strip on tab ' + id, !v.strip && v.top === 0, v); if (id === 'a0ead001') await shot('01-team-lead'); }
    await go('b0000001'); v = await look();
    ok('the strip names the worker and says that typing is locked', v.strip === 'WORKER Newsletter Typing is locked' && v.top === 26 && v.stripBox[1] === 0, v);
    ok('no bar before anything is typed', !v.bar, v);
    await shot('02-worker-strip');
    const size = v.size;

    console.log('typing');
    await type('kiểm tra trang giá'); v = await check('the bar shows what was typed, over the bottom, and the terminal keeps its size and the keyboard', (v) => v.bar && v.text === 'kiểm tra trang giá' && v.barBox[3] === 10 && JSON.stringify(v.size) === JSON.stringify(size) && v.focus === 'terminal b0000001');
    await shot('03-bar');
    await key(['Backspace', 'Backspace']); v = await check('Backspace works on it', (v) => v.text === 'kiểm tra trang g', (v) => v.text);
    await js(`const t = terms.get(S.activeTabId).term; t.reset(); t.write('select me please'); await new Promise((r) => setTimeout(r, 200)); t.select(0, 0, 9); return 1;`);
    await key('Backspace'); v = await check('Backspace with text selected in the terminal takes one letter of the kept text, nothing else', (v) => v.text === 'kiểm tra trang ', (v) => v.text);
    await js(`const t = document.querySelector('.term.active'), d = new DataTransfer(); d.setData('application/x-hq-path', 'C:\\\\Temp\\\\a plan.pdf'); t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d })); return 1;`); await sleep(150);
    v = await check('a dropped file is kept too', (v) => v.text === 'kiểm tra trang [a plan.pdf]', (v) => v.text);
    await go('a0ead001'); v = await check('no bar on the Team Lead\'s tab', (v) => !v.bar);
    await go('b0000001'); v = await check('back on the worker\'s tab the text is still there', (v) => v.text === 'kiểm tra trang [a plan.pdf]', (v) => v.text);

    console.log('by keyboard');
    await key('Tab'); v = await check('Tab goes to the first button', (v) => v.focus === 'button Write to Team Lead', (v) => v.focus);
    await shot('04-keyboard');
    await key('Tab'); v = await check('Tab again to the second', (v) => v.focus === 'button Type here anyway', (v) => v.focus);
    await key('x'); v = await check('a letter typed on a button goes on into the text', (v) => v.text.endsWith(']x') && v.focus === 'terminal b0000001');
    await key('Tab'); await key('Escape', 'down'); v = await look(); const before = v.bar; await key('Escape', 'up'); v = await check('Esc puts the bar away when it is let go, back to the terminal', (v) => before && !v.bar && v.focus === 'terminal b0000001');
    await type('y'); v = await check('the text is still kept', (v) => v.text.endsWith(']xy'), (v) => v.text);
    await click('drop'); v = await check('Throw away: the bar is gone', (v) => !v.bar && v.focus === 'terminal b0000001');
    await type('z'); v = await check('and the text too', (v) => v.text === 'z', (v) => v.text);
    await key('Tab'); await key('Tab'); await key('Enter', 'down'); await key('Enter', 'down'); v = await check('a held Enter does nothing yet', (v) => v.strip.includes('locked') && v.bar);
    await key('Enter', 'up'); v = await check('let go: this tab is open, the strip says so', (v) => v.strip === 'WORKER Newsletter You can type here until you leave this tab' && v.focus === 'terminal b0000001');
    await shot('05-unlocked');
    await go('b0000002'); await go('b0000001'); v = await check('left and back: locked again', (v) => v.strip === 'WORKER Newsletter Typing is locked', (v) => v.strip);

    console.log('narrow, long name');
    await go('b0000002'); await type('Please make the pictures on the front page smaller and send me the new prices for the Christmas box, all three shops, by Friday evening. ' + 'https://example.com/' + 'abcdefghij'.repeat(8));
    for (const [w, h] of [[1480, 900], [1100, 700], [900, 620]]) {
      await cmd({ type: 'size', width: w, height: h }); await sleep(1800); v = await check(`${w} px: the bar lies inside the terminal, no button is cut, the name stays readable`, (v) => v.bar && v.barBox.every((n) => n >= 8) && !v.cut.length && v.buttons.length === 3 && v.nameShown >= 60 && !v.over);
      await shot('06-long-name-' + w);
    }
    await cmd({ type: 'size', width: 1480, height: 900 }); await sleep(1500);
    await cmd({ type: 'media', features: { 'prefers-color-scheme': 'light' } }); await shot('07-windows-in-light-mode'); await cmd({ type: 'media', features: {} });

    console.log('to the Team Lead');
    await click('lead'); v = await check('its tab comes up with the keyboard', (v) => v.active === 'a0ead001' && v.focus === 'terminal a0ead001');
    v = await check('it does not run here: the text waits, and says so', (v) => v.bar && v.head === 'Your text is kept' && !v.buttons.length);
    await shot('08-team-lead-not-ready');
    ok('no error in the page', !v.errs.length, v.errs);
  } finally { console.log(run('dev-cmd.js', ['stop']).trim()); }
  console.log(`\n${passed} passed, ${failed} failed`);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e.stack); try { run('dev-cmd.js', ['stop']); } catch {} process.exit(1); });
