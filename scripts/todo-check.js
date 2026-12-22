// npm run test:todo -- [--keep] [--shots <dir>]
// The to-do drawer (src/renderer/todo.js) on a hidden HQ_DEV instance with made-up data and trusted clicks and keys
// (Electron's sendInputEvent, through scripts/dev-cmd.js). The tabs point at a missing folder, so no claude starts:
// what a terminal would send to Claude is read from xterm's onData, and what the Team Lead is told from its queue in
// state.json. --shots saves the screenshots there; --keep leaves the instance running.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const D = require('./dev-lib');

const run = (script, args) => execFileSync(process.execPath, [path.join(__dirname, script), ...args], { encoding: 'utf8', env: { ...D.cleanEnv(), ...PHONE } });
const PHONE = {}; // where this instance sends its phone page: a stand-in server on this PC, with a made-up token
const argv = process.argv.slice(2);
const SHOTS = argv.includes('--shots') ? path.resolve(argv[argv.indexOf('--shots') + 1]) : null;
const LONG = 'x'.repeat(220), URL120 = 'https://example.com/' + 'abcdefghij'.repeat(10);
const sleep = D.sleep;

const dir = path.join(os.tmpdir(), 'hq-todo-check-' + Date.now());
const dd = ['--data', dir.replace(/\\/g, '/')];
const cmd = (j) => run('dev-cmd.js', [...dd, JSON.stringify(j)]);
const js = (code) => { const out = cmd({ type: 'js', code: `(async () => { ${code} })()` }); try { return JSON.parse(out); } catch { throw new Error(out.slice(0, 300) + ' in: ' + code.slice(0, 200)); } };
const start = () => run('dev-hidden.js', [...dd, '--claude-dir', path.join(dir, 'claude'), '--no-ci', '--env', 'HQ_DEV_NO_USAGE=1']);
const stop = () => run('dev-cmd.js', [...dd, 'stop']).trim();
const readState = () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
const readTodos = () => JSON.parse(fs.readFileSync(path.join(dir, 'todos.json'), 'utf8')).items;
const leadNotes = () => ((readState().queues || {}).a0ead001 || []);
// the stand-in for the phone view's server: keeps the last page HQ sent, in a process of its own (the calls above block)
const phoneFile = path.join(dir, 'phone.json');
async function phoneServer() {
  const code = `require('http').createServer((q, r) => { let b = ''; q.on('data', (d) => b += d); q.on('end', () => { if (b.includes('"board"')) require('fs').writeFileSync(process.argv[1], b); r.end('{}'); }); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`;
  const p = spawn(process.execPath, ['-e', code, phoneFile], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const port = await new Promise((res) => p.stdout.once('data', (d) => res(String(d).trim())));
  Object.assign(PHONE, { HQ_PHONE_URL: 'http://127.0.0.1:' + port, HQ_PHONE_TOKEN: 'made-up' });
  return p;
}
async function phoneCard(id, since) {
  for (let i = 0; i < 60; i++) {
    try { if (fs.statSync(phoneFile).mtimeMs > since) return JSON.parse(fs.readFileSync(phoneFile, 'utf8')).board.find((x) => x.id === id); } catch {}
    await sleep(250);
  }
  return null;
}
let failed = 0, passed = 0;
function ok(name, good, seen) {
  if (good) { passed++; console.log('  ok    ' + name); } else { failed++; console.log('  FAIL  ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 400))); }
}
function shot(name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  // the terminals only say that the folder is missing: something nicer for the picture
  js(`for (const x of terms.values()) { x.term.reset(); x.term.write('\\x1b[?25l\\r\\n  \\x1b[90m(made-up data for this picture)\\x1b[0m\\r\\n\\r\\n\\x1b[38;5;173m●\\x1b[0m The new opening hours are on the test page.\\r\\n\\r\\n  Next I check it on a phone and in two other browsers.\\r\\n'); } return 1;`);
  run('dev-cmd.js', [...dd, 'shot', path.join(SHOTS, name + '.png').replace(/\\/g, '/')]);
}
// the middle of an element, in CSS pixels, and what a click there would hit
const at = (sel) => js(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };`);
async function click(sel, extra = {}) { const p = typeof sel === 'string' ? at(sel) : sel; if (!p) throw new Error('not there: ' + sel); cmd({ type: 'click', ...p, ...extra }); await sleep(250); }
async function key(keys, only) { cmd({ type: 'key', keys, ...(only ? { only } : {}) }); await sleep(250); }
const look = () => js(`const b = document.querySelector('#todo'), r = b.getBoundingClientRect(), a = document.activeElement, t = a && a.closest('.term');
  return { open: Todo.isOpen(), seen: getComputedStyle(b).visibility === 'visible', box: [r.left, r.top, r.right, r.bottom].map(Math.round), win: [innerWidth, innerHeight], board: Math.round(document.querySelector('#board').getBoundingClientRect().width),
    focus: t ? 'terminal ' + t.dataset.id : b.contains(a) ? 'drawer' : a ? a.id || a.tagName : '', active: S.activeTabId, keys: window.__keys || [], resizes: __resizes, btn: document.querySelector('#todoBtn').innerText.replace(/\\s+/g, ' ').trim(),
    orange: document.querySelector('#todoBtn').classList.contains('wait'), rows: b.querySelectorAll('.trow').length, groups: [...b.querySelectorAll('.tgroup')].map((e) => e.textContent), errs: window.__errs || [] };`);
// watch what the terminals would send, and every change of their size
const WATCH = `window.__keys = []; window.__resizes = 0;
  for (const [id, x] of terms) { x.term.onData((d) => __keys.push(id + ':' + d)); x.term.onResize(() => __resizes++); } return terms.size;`;
// waits until the last change of the window or the board has reached the terminals, then starts watching them
async function watch() {
  let last = '';
  for (let i = 0; i < 20; i++) { await sleep(300); const d = JSON.stringify(dims()); if (d === last) break; last = d; }
  js(WATCH);
}
const dims = () => js(`return [...terms].map(([id, x]) => [id, x.term.cols, x.term.rows, x.el.clientWidth, x.el.clientHeight, x.el.style.top]);`);

function makeData() {
  const nowhere = path.join(dir, 'no-such-folder').replace(/\\/g, '/'), now = Date.now();
  const card = (headline, o = {}) => ({ status: 'working', headline, summary: '', needs: '', next: '', progress: 40, updatedAt: now - 12 * 60e3, history: [], ...o });
  const tab = (id, name, o = {}) => ({ id, name, cwd: nowhere, sessionId: '00000000-0000-4000-8000-0000' + id, ...o });
  fs.mkdirSync(path.join(dir, 'claude', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    roots: [nowhere], expanded: [], selected: nowhere, activeTabId: 'a0ead001', layout: { section: 'folders', collapsed: false, widths: {}, board: 380, todoFolded: true },
    tabs: [tab('a0ead001', 'Team Lead', { role: 'lead' }), tab('b0000001', 'Bakery website', { assignedBy: 'a0ead001' }), tab('b0000002', 'Newsletter', { assignedBy: 'a0ead001' }), tab('b0000003', 'Photo archive', { assignedBy: 'a0ead001' })],
    board: { a0ead001: card('Coordinating three projects'), b0000001: card('New opening hours are on the test page', { status: 'needs_input', needs: 'Choose the photo for the front page: the oven or the counter?' }),
      b0000002: card('December issue is written', { needs: 'Send me the final price of the Christmas box.' }), b0000003: card('Sorting 2,300 pictures by year', { progress: 65 }) },
  }));
  const item = (i, text, o = {}) => ({ id: 'T' + (0x1000 + i).toString(16), text, project: '', session: null, createdAt: now - i * 3600e3, createdBy: 'Team Lead', doneAt: null, doneBy: null, ...o });
  // as 0.18.0 wrote them: no field says which are optional
  fs.writeFileSync(path.join(dir, 'todos.json'), JSON.stringify({ version: 1, items: [
    item(0, 'Optional: try the new order form on your phone.', { project: 'bakery' }),
    item(1, 'Press Publish on the test page once you like it: https://example.com/bakery', { project: 'bakery', session: { id: 'b0000001', name: 'Bakery website' } }),
    item(2, 'Pay the domain renewal (18 euros, due on Friday).', { project: 'bakery' }),
    item(3, 'No hurry: look through the 40 pictures without a date.', { project: 'photos' }),
    item(4, 'Ask Anna which week the shop is closed.', { project: 'newsletter' }),
    item(5, 'Sign in to the newsletter service again.', { project: 'newsletter', doneAt: now - 7200e3, doneBy: 'manager', told: true }),
  ] }));
}

async function main() {
  fs.mkdirSync(dir, { recursive: true });
  makeData();
  const phone = await phoneServer();
  console.log(start().trim().split('\n')[0]);
  try {
    cmd({ type: 'size', width: 1480, height: 900 }); await watch();
    let v = look();
    console.log('closed after a start');
    ok('starts closed, nothing of the old panel above the terminal', !v.open && !v.seen && dims()[0][5] === '', v);
    ok('the button counts what is asked (2 cards, 3 items; not the 2 optional ones) and is not orange', v.btn === 'To do 5' && !v.orange, v.btn);
    for (const t of ['b0000001', 'b0000003', 'a0ead001']) { cmd({ type: 'activate', tab: t }); await sleep(200); ok('the button is in sight from tab ' + t, js(`const r = document.querySelector('#todoBtn').getBoundingClientRect(); return r.width > 40 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('#todoBtn') !== null;`)); }
    shot('01-closed');

    console.log('open and close');
    js(`focusTerm(S.activeTabId); return 1;`);
    const before = dims();
    await click('#todoBtn'); v = look();
    ok('a click opens it', v.open && v.seen, v);
    ok('under the top row down to the bottom, at the right edge, about the board\'s width', v.box[1] === 32 && v.box[3] === v.win[1] && v.box[2] === v.win[0] && Math.abs(v.box[2] - v.box[0] - v.board) <= 6, v);
    ok('it has the keyboard', v.focus === 'drawer', v.focus);
    ok('groups in order, old Optional / No hurry items last', JSON.stringify(v.groups) === JSON.stringify(['Asked by a session · 2', 'From the Team Lead · 3', 'Optional, no hurry · 2']), v.groups);
    shot('02-open');
    cmd({ type: 'type', text: 'yes' }); await sleep(200); await key('Space'); await key('Enter');
    v = look();
    ok('typed letters, Space and Enter go to no terminal and tick nothing', v.keys.length === 0 && readTodos().filter((x) => !x.doneAt).length === 5, v.keys);
    await key('Escape', 'down'); await key('Escape', 'down');
    v = look(); ok('a held Escape does nothing yet', v.open && v.keys.length === 0, v);
    await key('Escape', 'up');
    v = look(); ok('Escape let go closes it, the focus is back in the terminal', !v.open && v.focus === 'terminal a0ead001', v);
    ok('Escape never reached a terminal', v.keys.length === 0, v.keys);
    await key('Escape');
    ok('(with the drawer closed the same Escape does reach it, so this check can fail)', look().keys.length === 1, look().keys);
    js('__keys.length = 0; return 1;');
    await key('Ctrl+Shift+6'); v = look(); ok('Ctrl+Shift+6 opens it from a terminal', v.open && v.focus === 'drawer' && !v.keys.length, v);
    await key('Ctrl+Shift+6'); v = look(); ok('and closes it, focus back', !v.open && v.focus === 'terminal a0ead001' && !v.keys.length, v);
    await click('#todoBtn'); await click('#todoBtn'); v = look();
    ok('the button again closes it', !v.open && v.focus === 'terminal a0ead001', v);
    // another tab's label is under the click
    const tab = at('#tabs .tab:nth-child(3)');
    await click('#todoBtn'); await click(tab); v = look();
    ok('a click outside closes it and does not press the tab under it', !v.open && v.active === 'a0ead001', v);
    ok('the focus is back in the terminal', v.focus === 'terminal a0ead001', v.focus);
    await sleep(500); await click('#todoBtn'); await click(tab, { double: true }); v = look();
    ok('a double click outside presses nothing either', !v.open && v.active === 'a0ead001' && !js(`return !!document.querySelector('#tabs input');`), v);
    await sleep(500); await click(tab); ok('the next click works as always', look().active === 'b0000002', look().active);
    cmd({ type: 'activate', tab: 'a0ead001' }); await sleep(300);
    ok('no terminal changed size', JSON.stringify(dims()) === JSON.stringify(before) && look().resizes === 0, { before, now: dims(), resizes: look().resizes });
    js(`document.querySelector('#askText').focus(); return 1;`);
    await click('#todoBtn'); await key('Escape'); ok('the focus goes back to the Ask box when it was there', look().focus === 'askText', look().focus);
    js(`focusTerm(S.activeTabId); return 1;`);
    await key('Ctrl+Shift+6'); await key('Ctrl+Shift+F'); v = look();
    ok('the search opens from the drawer, which closes', !v.open && js(`return !document.querySelector('#search').classList.contains('hidden');`), v);
    await key('Ctrl+Shift+6'); v = look(); ok('and the other way round', v.open && v.focus === 'drawer' && js(`return document.querySelector('#search').classList.contains('hidden');`), v);
    await key('Ctrl+Tab');
    // a tab shown for the first time gets the focus with the next frame, and a hidden window draws about once a second
    for (let i = 0; i < 15 && (v = look()).focus !== 'terminal b0000001'; i++) await sleep(200);
    ok('an app shortcut closes the drawer and works', !v.open && v.active === 'b0000001' && v.focus === 'terminal b0000001', v);
    cmd({ type: 'activate', tab: 'a0ead001' }); await sleep(300);
    await key('Ctrl+Shift+6'); cmd({ type: 'activate', tab: 'b0000003' }); await sleep(400); v = look();
    ok('another tab coming to the front takes no focus from the open drawer', v.open && v.focus === 'drawer' && v.active === 'b0000003', v);
    await key('Escape'); ok('closing it then goes to the tab in front', look().focus === 'terminal b0000003', look().focus);
    cmd({ type: 'activate', tab: 'a0ead001' }); await sleep(300);

    console.log('done, remove, undo');
    await click('#todoBtn');
    const item = (text) => readTodos().find((x) => x.text.startsWith(text));
    await click('#todo-' + item('Ask Anna').id); await sleep(300);
    ok('a tick finishes the item', item('Ask Anna').doneAt && !item('Ask Anna').removed && look().btn === 'To do 4', look().btn);
    const rm = (id) => `#todo [data-k="x${id}"]`;
    await click(rm(item('Pay the domain').id)); await sleep(300);
    let x = item('Pay the domain');
    ok('✕ removes the item: kept in the file as removed', x.removed === true && !!x.doneAt && look().btn === 'To do 3', x);
    shot('03-removed-undo');
    ok('a click on the toast does not close the drawer', (await click('#toast a'), look().open));
    ok('Undo brings it back', !item('Pay the domain').doneAt && !item('Pay the domain').removed && look().btn === 'To do 4', item('Pay the domain'));
    await click(rm(item('Press Publish').id)); await sleep(7600);
    let notes = leadNotes();
    ok('the Team Lead is told once: done and not wanted, apart', notes.length === 1 && /ticked an item off.*Ask Anna/.test(notes[0]) && /removed an item.*don't want to do it.*Press Publish/.test(notes[0]) && /Don't add it to the list again/.test(notes[0]), notes);
    ok('and nothing about the one that was undone', !/Pay the domain/.test(notes.join()), notes);
    ok('todo_add refuses the removed text with the reason', /The manager removed this.*don't want to do it/.test(cmd({ type: 'tool', name: 'todo_add', args: { text: 'press publish on the test page once you like it: https://example.com/bakery' } })));
    const list = cmd({ type: 'tool', name: 'todo_list', args: { done: true } });
    ok('todo_list shows removed apart from finished', /Done lately:[^]*Ask Anna[^]*Removed by the manager[^]*Press Publish/.test(list), list);
    await click('#todo .tmore'); await sleep(200);
    ok('Recently finished lists them', js(`return [...document.querySelectorAll('#todo .past')].map((e) => e.innerText.replace(/\\s+/g, ' '));`).length === 3);
    shot('04-recently-finished');
    await click(`#todo [data-k="bremove${item('Press Publish').id}"]`); await sleep(300);
    notes = leadNotes();
    ok('brought back after the note: the Team Lead gets a correction', !item('Press Publish').doneAt && notes.length === 2 && /took back the removal.*Press Publish/.test(notes[1]), notes);

    console.log('later');
    const id = item('Pay the domain').id, on = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const part = () => js(`const g = document.querySelector('#todo [data-k="later"]'); return { later: g && g.textContent, open: !!g && g.getAttribute('aria-expanded') === 'true', shown: !!document.querySelector('#todo-${id}'), text: (document.querySelector('#todo [data-k="c${id}"]') || { closest: () => ({ innerText: '' }) }).closest('.trow').innerText.replace(/\\s+/g, ' ') };`);
    ok('nothing postponed, no group', !part().later && look().btn === 'To do 4', part());
    await click(`#todo [data-k="l${id}"]`);
    await click(`#todo [data-k="ld${id}"]`); ok('a click on the date puts the cursor there', js(`return document.activeElement.type;`) === 'date');
    js(`const i = document.querySelector('#todo [data-k="ld${id}"]'); i.value = '${on(40)}'; i.dispatchEvent(new Event('input')); hq.rename('b0000003', 'Photo archive 2'); await wait(400); return 1;`.replace('await wait(400)', 'await new Promise((f) => setTimeout(f, 400))'));
    ok('a change elsewhere does not lose the date typed in', js(`const i = document.querySelector('#todo [data-k="ld${id}"]'); return i && i.value;`) === on(40));
    shot('04b-later-choose');
    await click(`#todo [data-k="ls${id}"]`); await sleep(300); v = part();
    ok('the item is folded away under Later until its day and not counted', item('Pay the domain').showOn === on(40) && /Later · 1, next /.test(v.later) && !v.open && !v.shown && look().btn === 'To do 3', { v, btn: look().btn });
    ok('the Team Lead sees it in todo_list, and is not told', /Postponed[^]*Pay the domain[^]*shown again on/.test(cmd({ type: 'tool', name: 'todo_list' })) && leadNotes().length === 2);
    await click('#todo [data-k="later"]'); v = part(); ok('opened, it shows its day', v.shown && /shown again /.test(v.text), v); shot('04c-later');
    js(`S.todos.find((x) => x.id === '${id}').showOn = '${on(0)}'; renderTodo(); return 1;`); v = part();
    ok('on its day it is back by itself and counted', v.shown && !v.later && /back since /.test(v.text) && look().btn === 'To do 4', v);
    cmd({ type: 'tool', name: 'todo_update', args: { id, show_on: on(3) } }); await sleep(300);
    ok('the Team Lead can postpone too', !!part().later && look().btn === 'To do 3', part());
    if (!part().open) await click('#todo [data-k="later"]');
    await click(`#todo [data-k="l${id}"]`); await sleep(300);
    ok('"Show now" brings it back', !part().later && !item('Pay the domain').showOn && look().btn === 'To do 4', part());
    ok('todo_add refuses a day that is over', /not after today/.test(cmd({ type: 'tool', name: 'todo_add', args: { text: 'Made-up', show_on: on(-2) } })));

    console.log('a card\'s request');
    let onPhone = await phoneCard('b0000001', 0);
    ok('the phone page showed the request before', !!onPhone && /the oven/.test(onPhone.needs), onPhone);
    await click(rm('need:b0000001Choose the photo for the front page: the oven or the counter?').replace(/\?"/, '?"')); await sleep(400);
    const b = () => js(`const c = S.board.b0000001; return { needs: c.needs, status: c.status, skipped: c.skipped || '', bucket: bucket(S.tabs.find((t) => t.id === 'b0000001'), c), counts: document.querySelector('#boardCounts').textContent, badge: document.querySelector('#actbar .act[data-sec="folders"] .abadge').textContent };`);
    let c = b();
    ok('hidden in the drawer, on the card, in the counts and on the badge', !c.needs && c.status === 'idle' && c.bucket !== 0 && !/need you/.test(c.counts) && c.badge === '' && look().btn === 'To do 3', { c, btn: look().btn });
    await sleep(7600);
    ok('the Team Lead is told that it was skipped', /skipped what the board card of "Bakery website" asks.*the oven or the counter/.test(leadNotes().at(-1)), leadNotes());
    const ask = (needs, o = {}) => cmd({ type: 'tool', name: 'board_update', tab: 'b0000001', args: { status: 'needs_input', headline: 'Waiting for a photo', needs_from_manager: needs, ...o } });
    ask('Choose the photo for the front page:  the oven or the counter?'); await sleep(300);
    ok('the same request again stays hidden', !b().needs && b().bucket !== 0, b());
    await key('Escape');
    stop(); console.log('  restart'); const again = Date.now(); start();
    cmd({ type: 'size', width: 1480, height: 900 }); await watch();
    onPhone = await phoneCard('b0000001', again);
    ok('and does not any more', !!onPhone && onPhone.needs === '' && onPhone.status === 'idle', onPhone);
    ok('still hidden after a restart, and the drawer starts closed', !b().needs && b().skipped !== '' && !look().open, b());
    ask('Is 7:30 right for Sundays?'); await sleep(300);
    ok('a different request shows again', b().needs === 'Is 7:30 right for Sundays?' && b().bucket === 0, b());
    ask('Choose the photo for the front page: the oven or the counter?'); await sleep(300);
    ok('and so does the first one after that', /the oven/.test(b().needs), b());

    console.log('a session waiting at a prompt');
    cmd({ type: 'prompt', tab: 'b0000003', text: 'Bash command\nmove-pictures --year 2019\nDo you want to proceed?', options: ['1. Yes', '2. Yes, and don\'t ask again', '3. No'] }); await sleep(300);
    v = look(); ok('the button is orange and counts it', v.orange && v.btn === 'To do 5', v.btn);
    shot('05-orange-closed');
    js(`focusTerm(S.activeTabId); return 1;`);
    await click('#todoBtn'); v = look();
    ok('it comes first, without a ✕', v.groups[0] === 'Waiting for your answer · 1' && js(`return document.querySelectorAll('#todo .wait .tx').length;`) === 0, v.groups);
    shot('06-orange-open');
    js(`document.querySelector('#todo .wait .go').focus(); return 1;`); await key('Enter', 'down'); await key('Enter', 'down');
    ok('a held Enter on "Go to it" does nothing yet', look().open && look().active === 'a0ead001', look());
    await key('Enter', 'up'); await sleep(200); v = look();
    ok('it opens the session and answers nothing', !v.open && v.active === 'b0000003' && v.focus === 'terminal b0000003' && v.keys.length === 0, v);
    cmd({ type: 'prompt', tab: 'b0000003' }); await sleep(300); ok('answered: not orange any more', !look().orange);
    cmd({ type: 'activate', tab: 'a0ead001' }); await sleep(300);

    console.log('40 items, long texts, small windows');
    stop();
    const t = JSON.parse(fs.readFileSync(path.join(dir, 'todos.json'), 'utf8'));
    for (let i = 0; i < 40; i++) t.items.push({ id: 'T2' + String(i).padStart(3, '0'), text: i === 0 ? LONG : i === 1 ? URL120 : `Made-up item number ${i + 1} of a long list`, project: i === 0 ? 'p'.repeat(80) : 'demo', session: i === 0 ? { id: 'b0000001', name: 'w'.repeat(60) } : null, createdAt: Date.now(), createdBy: 'Team Lead', doneAt: null, doneBy: null });
    fs.writeFileSync(path.join(dir, 'todos.json'), JSON.stringify(t));
    start(); await sleep(400);
    cmd({ type: 'tool', name: 'board_update', tab: 'b0000002', args: { status: 'working', headline: 'x', needs_from_manager: LONG } });
    cmd({ type: 'prompt', tab: 'b0000003', text: LONG + '\n' + LONG, options: ['1. ' + LONG, '2. No'] });
    for (const [w, hgt, board] of [[1480, 900, 240], [1480, 900, 760], [900, 600, 380], [640, 420, 380]]) {
      cmd({ type: 'size', width: w, height: hgt }); await sleep(400);
      js(`LAY.board = ${board}; applyLayout(); return 1;`); await watch();
      const d0 = dims();
      await click('#todoBtn'); v = look();
      const out = js(`const b = document.querySelector('#todo'), r = b.getBoundingClientRect(), y = document.querySelector('#todo .tbody'), bad = [];
        for (const e of b.querySelectorAll('*')) { const p = e.getBoundingClientRect(); if (p.width && (p.right > r.right + 1 || p.left < r.left - 1)) bad.push(e.className + ' sticks out'); if (getComputedStyle(e).display !== 'inline' && e.clientWidth && e.scrollWidth > e.clientWidth + 1) bad.push(e.className + ' is wider than its box'); }
        const q = document.querySelector('#todoBtn').getBoundingClientRect(); y.scrollTop = 1e6; await new Promise((f) => setTimeout(f, 100));
        const last = y.lastElementChild.getBoundingClientRect(), end = last.bottom <= r.bottom + 1 && last.top >= 0; y.scrollTop = 0;
        return { bad: [...new Set(bad)].slice(0, 8), scrolls: y.scrollHeight > y.clientHeight, end, asked: document.querySelector('#todo .tq').scrollHeight <= document.querySelector('#todo .tq').clientHeight + 1, tabs: document.querySelector('#tabs').clientWidth, page: document.documentElement.scrollWidth <= innerWidth, btnFree: q.width > 40 && q.bottom <= r.top + 1 && Math.abs(q.right - r.right) < 1 };`);
      const name = `${v.win[0]}x${v.win[1]}, board ${v.board}px, drawer ${v.box[2] - v.box[0]}px`;
      ok(name + ': inside the window, under the top row', v.box[0] >= 0 && v.box[1] === 32 && v.box[2] === v.win[0] && v.box[3] === v.win[1] && out.page, { v, out });
      ok(name + ': nothing sticks out, the list scrolls to its end, the button stays in sight', !out.bad.length && out.scrolls && out.end && out.btnFree && out.asked && out.tabs >= 100, out);
      if (w === 640 || (w === 900)) shot(`07-small-${w}x${hgt}`);
      if (board === 760) shot('08-forty-items');
      await key('Escape');
      ok(name + ': the terminals kept their size', JSON.stringify(dims()) === JSON.stringify(d0) && look().resizes === 0, { d0, now: dims() });
    }

    console.log('Windows light / dark, animations off');
    cmd({ type: 'size', width: 1480, height: 900 }); js('LAY.board = 380; applyLayout(); return 1;'); cmd({ type: 'prompt', tab: 'b0000003' });
    const look2 = () => js(`const s = (e) => { const c = getComputedStyle(document.querySelector(e)); return [c.backgroundColor, c.color]; }; return { light: matchMedia('(prefers-color-scheme: light)').matches, still: matchMedia('(prefers-reduced-motion: reduce)').matches, dur: getComputedStyle(document.querySelector('#todo')).transitionDuration, c: [s('#todo'), s('#todo .ttext'), s('#todoBtn')] };`);
    const seen = {};
    for (const scheme of ['light', 'dark']) {
      cmd({ type: 'media', features: { 'prefers-color-scheme': scheme, 'prefers-reduced-motion': scheme === 'light' ? 'reduce' : 'no-preference' } }); await sleep(200);
      await click('#todoBtn'); await sleep(200); seen[scheme] = look2(); ok(`opens with Windows on ${scheme}`, look().open && look().seen); shot('09-windows-' + scheme); await key('Escape');
      let w = look(); for (let i = 0; i < 8 && w.seen; i++) { await sleep(250); w = look(); } // a hidden window animates slowly
      ok('and closes', !w.open && !w.seen, w);
    }
    ok('the same colours on both (HQ has one, dark look)', seen.light.light && !seen.dark.light && JSON.stringify(seen.light.c) === JSON.stringify(seen.dark.c), seen);
    ok('no slide with animations off, a short one otherwise', seen.light.still && /^0s/.test(seen.light.dur) && /^0\.16s/.test(seen.dark.dur), seen);
    ok('no page errors', look().errs.length === 0, look().errs);
  } finally {
    if (!argv.includes('--keep')) console.log(stop());
    phone.kill();
  }
  console.log(`todo-check: ${passed} ok, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
main().catch((e) => { console.error('todo-check: ' + e.message.slice(0, 1500)); process.exit(1); });
