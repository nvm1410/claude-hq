// npm run test:phone -- [--shots <dir>]
// The phone page (phone-view/) the whole way, with made-up data: a hidden HQ_DEV instance, the real server.py on
// 127.0.0.1 and a headless phone browser. Pairing in the Phone window, a tick, lessons, a line for a note while somebody
// types in it, a page closed right after a press, a removed phone, the PC off, and the layout at 360 and 390 px, light
// and dark, with long names. Needs Python, and Playwright from D:\Code\dev-kit (DEV_KIT_DIR for another place).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const D = require('./dev-lib');
const READY = require('../src/ready');
const RD = require('../src/reminder-dates');
const { startServer } = require('../test/helpers/phone-server');
const here = import.meta.dirname, kit = await import(pathToFileURL(`${process.env.DEV_KIT_DIR ?? 'D:/Code/dev-kit'}/test-kit/index.mjs`).href);
const { chromium } = await kit.loadPlaywright();
const argv = process.argv.slice(2), SHOTS = argv.includes('--shots') ? path.resolve(argv[argv.indexOf('--shots') + 1]) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dir = path.join(os.tmpdir(), 'hq-phone-check-' + Date.now()), dd = ['--data', dir.replace(/\\/g, '/')];
const cleanup = [];
const server = await startServer({ after: (f) => cleanup.push(f) }, { PC_GONE_S: 24 });
const run = (script, args) => execFileSync(process.execPath, [path.join(here, script), ...args], { encoding: 'utf8', env: { ...D.cleanEnv(), HQ_PHONE_URL: server.own, HQ_PHONE_TOKEN: server.token } });
const cmd = (j) => run('dev-cmd.js', [...dd, JSON.stringify(j)]);
const js = (code) => { const out = cmd({ type: 'js', code: `(async () => { ${code} })()` }); try { return JSON.parse(out); } catch { throw new Error(out.slice(0, 300) + ' in: ' + code.slice(0, 200)); } };
const stop = () => run('dev-cmd.js', [...dd, 'stop']).trim();
const file = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const noteFile = (f) => fs.readFileSync(path.join(dir, 'notes', f), 'utf8').replace(/\r\n/g, '\n');
let failed = 0, passed = 0;
function ok(name, good, seen) { if (good) { passed++; console.log('  ok    ' + name); } else { failed++; console.log('  FAIL  ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 500))); } }
async function until(f, ms = 12000) { const t0 = Date.now(); for (;;) { let v; try { v = await f(); } catch {} if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(150); } }

const LONG = 'Bakery website - new opening hours for Christmas and the first two weeks of January';
const URL120 = 'https://example.com/' + 'abcdefghij'.repeat(10), XSS = '<img src=x onerror="window.__hit=1"><b>bold</b>';
function makeData() {
  const nowhere = path.join(dir, 'no-such-folder').replace(/\\/g, '/'), now = Date.now(), H = 3600e3;
  const card = (headline, o = {}) => ({ status: 'working', headline, summary: '', needs: '', next: '', progress: 40, updatedAt: now - 12 * 60e3, history: [], ...o });
  const tab = (id, name, o = {}) => ({ id, name, cwd: nowhere, sessionId: '00000000-0000-4000-8000-0000' + id, ...o });
  fs.mkdirSync(path.join(dir, 'claude', 'projects'), { recursive: true });
  const shop = path.join(dir, 'Code', 'garden-shop'), LP = 'Bakery website with a long name for the summer season'; fs.mkdirSync(path.join(shop, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ version: 1, next: 3, seen: {}, items: [{ id: 'P1', name: 'Garden shop', aka: [], folders: [shop], lastAt: now - H }, { id: 'P2', name: LP, aka: [], folders: [path.join(dir, 'Code', 'bakery')], lastAt: now - H }] }));
  fs.writeFileSync(path.join(dir, 'decisions.json'), JSON.stringify({ version: 1, next: 2, items: [{ id: 'D1', kind: 'question', text: 'Which cover?', answer: 'the green one ' + URL120, ref: 'b0000004', at: now - H, who: null, folders: [shop], project: '' }] }));
  fs.writeFileSync(path.join(dir, 'project-files.json'), JSON.stringify({ version: 1, items: [{ path: path.join(shop, 'Catalogue draft.md'), folder: shop, rel: '', at: now }] })); fs.writeFileSync(path.join(shop, 'Catalogue draft.md'), 'x');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    roots: [nowhere], expanded: [], selected: nowhere, activeTabId: 'a0ead001', layout: { section: 'notes', collapsed: false, widths: {}, board: 380 },
    remoteControl: { on: false, owed: false }, remoteAssistant: { on: false, owed: false }, remoteWorkers: { on: false },
    tabs: [tab('a0ead001', 'Team Lead', { role: 'lead' }), tab('b0000001', LONG, { assignedBy: 'a0ead001' }), tab('b0000002', 'Newsletter', { assignedBy: 'a0ead001' }), tab('b0000003', 'Photo archive', { assignedBy: 'a0ead001', cwd: path.join(shop, 'gone') }), tab('b0000004', 'Garden shop', { assignedBy: 'a0ead001', cwd: path.join(shop, 'gone') })],
    board: { b0000004: { ...card('The spring catalogue is ready'), ...READY.put({}, READY.make({ on_yes: 'the catalogue replaces the autumn one.', links: [{ url: 'https://github.com/acme/garden/pull/8' }] })) }, a0ead001: card('Coordinating three projects'), b0000001: card('New opening hours are on the test page', { status: 'needs_input', needs: 'Choose the photo for the front page: the oven or the counter?' }),
      b0000002: card('December issue is written ' + XSS, { status: 'done', progress: 100, summary: 'Text and pictures are in.\n' + URL120 }), b0000003: card('Sorting 2,300 pictures by year', { progress: 65 }) } }));
  const item = (i, text, o = {}) => ({ id: 'T' + (0x1000 + i).toString(16), text, project: '', session: null, createdAt: now - i * H, createdBy: 'Team Lead', doneAt: null, doneBy: null, ...o });
  fs.writeFileSync(path.join(dir, 'todos.json'), JSON.stringify({ version: 1, items: [
    item(1, 'Pay the domain renewal (18 euros, due on Friday).', { project: 'bakery', session: { id: 'b0000001', name: LONG } }),
    item(2, 'Press Publish on the test page once you like it: ' + URL120, { project: 'bakery' }), item(3, 'Ask Anna which week the shop is closed. ' + XSS, { project: 'newsletter' }),
    item(4, 'Optional: try the new order form on your phone.', { project: 'bakery' }), item(6, 'Renew the parking permit.', { showOn: '2099-03-04' }), item(5, 'Sign in to the newsletter service again.', { doneAt: now - 2 * H, doneBy: 'manager', told: true }) ] }));
  // reminders: two that came due while HQ was off, one still to come
  const day = (n) => RD.localDay(now + n * 24 * H), rem = (id, text, o) => ({ id, text, repeat: 'once', until: '', by: 'manager', lead: false, createdAt: now - 99 * H, settled: '', seen: '', told: '', missed: 0, missedLast: null, skip: [], ...o });
  fs.writeFileSync(path.join(dir, 'reminders.json'), JSON.stringify({ version: 1, items: [rem('M1', 'Send the report to the accountant ' + URL120, { date: day(-1), time: '09:00', by: 'the Team Lead', lead: true }),
    rem('M2', 'Read the booking inbox', { date: day(-3), time: '08:30', repeat: 'daily', settled: day(-3) }), rem('M3', 'Pay the shop rent', { date: day(9), time: '10:00' })], done: [] }));
  const lesson = (id, title, text, o = {}) => ({ id, title, text, why: 'It went wrong once in November.', scope: 'all', category: 'Testing', source: 'worker', from: LONG, status: 'proposed', createdAt: now - 5 * H, ...o });
  fs.writeFileSync(path.join(dir, 'lessons.json'), JSON.stringify({ lessons: [
    lesson('L1', 'Check opening hours on a phone', 'Open the page on a phone before you report new opening hours as done.', { flagged: true, flagNote: 'This changes how every website task ends.' }),
    lesson('L2', 'Ask before ordering pictures', 'Ask the manager before you order pictures that cost money.', { createdAt: now - 6 * H }),
    lesson('L3', 'One lesson about links', 'Write links in full. ' + URL120, { createdAt: now - 7 * H, replaces: ['L8', 'L9'] }),
    lesson('L8', 'Links A', 'Write links in full in mails.', { status: 'approved', decidedBy: 'manager' }), lesson('L9', 'Links B', 'Write links in full in posts.', { status: 'approved', decidedBy: 'manager' }) ], approvedSinceCompact: 0 }));
  const nd = path.join(dir, 'notes'); fs.mkdirSync(path.join(nd, 'archive'), { recursive: true });
  fs.writeFileSync(path.join(nd, 'Ideas.md'), '# Ideas\n\n- [ ] a table by the window\n- bread subscription ' + URL120 + '\n' + XSS);
  fs.writeFileSync(path.join(nd, 'Shopping.md'), 'flour\nbutter\n'); fs.writeFileSync(path.join(nd, 'archive', 'Old plans.md'), 'old and private');
  const n = (title, f, o = {}) => ({ title, file: f, createdAt: now, ...o });
  fs.writeFileSync(path.join(nd, 'index.json'), JSON.stringify({ order: ['n0000001', 'n0000002'], active: 'n0000001', cursors: {}, notes: { n0000001: n('Ideas', 'Ideas.md'), n0000002: n('Shopping', 'Shopping.md'), n0000003: n('Old plans', 'Old plans.md', { archived: true, archivedAt: now }) } }));
}

let page, errors, browser, context;
const show = (tab) => page.click(`nav button[data-tab="${tab}"]`);
const text = (sel = '#main') => page.locator(sel).innerText();
const shot = async (name, full = true) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: full }); } };
const hqShot = (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true });
  js(`for (const x of terms.values()) { x.term.reset(); x.term.write('\\x1b[?25l\\r\\n  (made-up data for this picture)'); } return 1;`); run('dev-cmd.js', [...dd, 'shot', path.join(SHOTS, name + '.png').replace(/\\/g, '/')]); } };
async function openPage() { page = await context.newPage(); errors = kit.watchPageErrors(page); page.on('request', (r) => { if (/api\/ask$/.test(r.url())) asks.push(JSON.parse(r.postData())); }); await page.goto(server.own); await page.waitForSelector('#main > *'); }
const card = (sel, t) => page.locator(sel, { hasText: t }).first();
// lessons and to-dos take a second tap on the same one
const twice = async (b) => { await b().click(); await page.waitForTimeout(450); await b().click(); };
const asks = []; // every ask the page sent
// A finger down on a button; the page redraws with something new on top; the finger up. sel(): the button; change(data):
// the new snapshot
async function movedTap(sel, change) {
  const cdp = await context.newCDPSession(page), b = await sel().boundingBox(), p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.route('**/data.json', async (r) => { const a = await r.fetch(), d = await a.json(); change(d.snapshot); d.changedAt++; await r.fulfill({ response: a, json: d }); });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
  await page.evaluate(() => poll());
  const under = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y), c = e && e.closest('.card'); return { tag: e && e.closest('button') ? 'button' : '', card: c ? c.innerText : '' }; }, p);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(700);
  return { under, p, cdp };
}
const sentSince = (n) => asks.slice(n).filter((a) => !/^notes?$/.test(a.do));

async function layout(name) {
  const bad = [];
  for (const [w, h] of [[360, 740], [390, 844]]) for (const scheme of ['light', 'dark']) {
    await page.setViewportSize({ width: w, height: h }); await page.emulateMedia({ colorScheme: scheme });
    for (const tab of ['todo', 'board', 'notes', 'lessons', 'running', 'project']) {
      if (tab === 'project') { await show('board'); await page.click('.chip >> nth=0'); } else await show(tab); await page.waitForTimeout(tab === 'notes' ? 900 : 60);
      for (const d of await page.locator('details').all()) await d.evaluate((e) => { e.open = true; });
      const r = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cut: [...document.querySelectorAll('nav button, .btn, .pill, #usage span')].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent),
        out: [...document.querySelectorAll('#main *')].filter((e) => { const b = e.closest('.chips') ? { width: 0 } : e.getBoundingClientRect(); return b.width && (b.right > innerWidth + 0.5 || b.left < -0.5); }).map((e) => e.className || e.tagName).slice(0, 4),
        small: [...document.querySelectorAll('#main .btn, #main .tick, #main .note-row, #main .chip, #main .back')].filter((e) => e.getBoundingClientRect().height < 43).map((e) => e.textContent) }));
      if (r.over > 0 || r.cut.length || r.out.length || r.small.length) bad.push([w, scheme, tab, r]);
      await shot(`${name}-${tab}-${w}-${scheme}`);
    }
  }
  ok(`${name}: nothing sticks out, no label is cut, buttons are big enough (5 tabs and a project, 360 and 390 px, light and dark)`, !bad.length, bad);
  await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ colorScheme: 'light' });
}

async function main() {
  fs.mkdirSync(dir, { recursive: true }); makeData();
  console.log(run('dev-hidden.js', [...dd, '--claude-dir', path.join(dir, 'claude'), '--no-ci', '--env', 'HQ_DEV_NO_USAGE=1']).trim().split('\n')[0]);
  cmd({ type: 'size', width: 1480, height: 900 });
  const reset = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  cmd({ type: 'usage', fake: { at: 0, payload: { subscription_type: 'max', rate_limits_available: true, rate_limits: { five_hour: { utilization: 42, resets_at: reset(2.2) }, seven_day: { utilization: 83, resets_at: reset(70) }, seven_day_opus: { utilization: 31, resets_at: reset(70) } } } } });
  browser = await chromium.launch(); // headless
  context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15' });
  await until(() => server.get('/data.json').then((r) => r.json.snapshot && r.json.pc), 45000);
  await openPage();
  await page.route('**/evil', (r) => r.abort());

  console.log('not paired');
  ok('the to-do list has the drawer\'s groups', /ASKED BY A SESSION \(1\)[\s\S]*FROM THE TEAM LEAD \(3\)[\s\S]*OPTIONAL, NO HURRY \(1\)/i.test(await text()), await text());
  ok('a postponed item only under Later, and not counted: 3 items, 2 requests and 2 reminders', /Later \(1\)/.test(await text()) && !/OPTIONAL[\s\S]*Renew the parking permit[\s\S]*Later/.test(await text()) && await text('#n-todo') === '7', [await text('#n-todo'), await text()]);
  ok('due reminders stand in their own group, coming ones folded', /REMINDERS \(2\)[\s\S]*Missed: [\s\S]*set by the Team Lead[\s\S]*ASKED BY A SESSION/i.test(await text()) && /Coming reminders \(1\)/.test(await text()) && !/FROM THE TEAM LEAD[\s\S]*Read the booking inbox/i.test(await text()), await text());
  ok('the boxes are off, and it says what to do', await page.locator('.tick:not([disabled])').count() === 0 && /pair this phone first/.test(await text()));
  ok('usage: both limits, the weekly one marked', /5h 42%.*Week 83%/s.test(await text('#usage')) && await page.locator('#usage .warn').count() === 1, await text('#usage'));
  for (const tab of ['todo', 'board']) { await show(tab); ok(`${tab}: ready for review, with what the yes starts and no button`, (await page.locator('.card.ready').count()) === 1 && /With your yes: the catalogue replaces the autumn one/.test(await text('.card.ready')) && !(await page.locator('.card.ready button').count()) && /ready for review \(1\)/i.test(await text()), await text('.card.ready')); }
  await page.click('#usage'); ok('all limits after a tap', /Opus/.test(await text('#usageMore'))); await shot('usage-open', false); await page.click('#usage');
  await show('lessons'); ok('lessons: the buttons are off', await page.locator('.acts .btn:not([disabled])', { hasText: /Approve|Reject/ }).count() === 0);
  await show('notes'); ok('notes: only the pairing form', await page.locator('#code').count() === 1 && !/Ideas|Shopping/.test(await text()));
  await show('board'); const chips = await page.locator('.chip').allInnerTexts().then((l) => l.map((x) => x.replace(/\s+/g, ' ')));
  ok('the Board has the projects, who waits first, "No project" last', chips.length === 3 && /^Bakery .* ?2$/.test(chips[0]) && /^Garden shop ?1$/.test(chips[1]) && /^No project/.test(chips[2]), chips);
  await page.click('.chip >> nth=1');
  ok('a tap opens the project: what waits with its yes, who is at rest; nothing to press but Back', /Garden shop[\s\S]*The spring catalogue is ready[\s\S]*With your yes: the catalogue replaces[\s\S]*Decisions[\s\S]*Open, at rest/.test(await text()) && await page.locator('#main button').count() === 1, await text());
  await page.locator('#main details', { hasText: 'Decisions' }).locator('summary').click(); ok('a decision says that the session wrote the answer', /Which cover\? The session wrote: the green one/.test(await text()), await text());
  await page.click('.back'); ok('Back shows the Board again', await page.locator('.chip').count() === 3, await text()); await page.click('.chip >> nth=0'); await show('board'); ok('so does a tap on Board', await page.locator('.chip').count() === 3);
  const html = await page.evaluate(() => fetch('data.json').then((r) => r.text()));
  ok('no note, prompt text or archived title in what lies on the server', !/Shopping|Old plans|old and private|bread subscription|Catalogue draft|Code.{1,4}garden-shop/.test(html));
  await layout('1-before-pairing');

  console.log('pairing');
  js(`document.querySelector('#appMenu').click(); [...document.querySelectorAll('#menu > div')].find((d) => d.textContent === 'Phone…').click(); return 1;`);
  js(`[...document.querySelectorAll('#phoneBox button')].find((b) => b.textContent === 'Pair a phone').click(); return 1;`);
  const code = await until(() => js(`return document.querySelector('#phoneBox .pcode').textContent.replace(/\\D/g, '');`));
  ok('the window says it is connected', js(`return document.querySelector('#phoneBox .mbody').textContent.startsWith('Connected');`));
  ok('Claude HQ shows a 6-digit code', /^\d{6}$/.test(code || ''), code);
  hqShot('hq-phone-window-code');
  await show('notes'); await page.fill('#code', code === '111111' ? '222222' : '111111'); await page.locator('.btn.go').click();
  ok('a wrong code is refused with the tries left', !!await until(async () => /not the code. 4 tries left/.test(await text())), await text());
  await page.fill('#code', code); await page.locator('.btn.go').click();
  ok('the right one pairs, and the notes come', !!await until(async () => /Ideas[\s\S]*Shopping/.test(await text())), await text());
  ok('the archived note is not there', !/Old plans/.test(await text()));
  ok('the page cannot read its own pass', await page.evaluate(() => document.cookie) === '');
  ok('the Phone window names it, and the code is gone', js(`const b = document.querySelector('#phoneBox'); return [b.querySelector('.pname span').textContent, b.querySelector('.pcode').textContent];`).join() === 'iPhone,');
  hqShot('hq-phone-window-paired');
  js(`dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' })); return 1;`);
  ok('Escape closes the window', js(`return !document.querySelector('#phoneBox');`));

  console.log('to do');
  await show('todo');
  // a new item comes on top between finger down and finger up
  let n0 = asks.length;
  const addTodo = (s) => { s.todo.items.unshift({ ...s.todo.items[0], id: 'T9999', rev: 'x', text: 'A new item nobody has read yet' }); };
  let m = await movedTap(() => page.locator('.todo .tick').first(), addTodo);
  ok('a tap that lands on an item that slid under the finger ticks nothing', /A new item nobody/.test(m.under.card) && m.under.tag === 'button' && !sentSince(n0).length, [m.under, sentSince(n0)]);
  ok('it only asks for a second tap there', /Tap the box again/.test(await text()), await text()); await shot('todo-second-tap');
  await page.unroute('**/data.json'); await page.evaluate(() => poll());
  ok('and that is forgotten when the item is gone', !/Tap the box again/.test(await text()));
  let t0 = Date.now(); await twice(() => card('.todo', 'domain renewal').locator('.tick'));
  ok('it says "sent" at once', /Sent to your PC/.test(await card('.todo', 'domain renewal').innerText()));
  ok('done within 5 seconds, and gone from the list', !!await until(async () => /Recently finished/.test(await text()) && await page.locator('.todo', { hasText: 'domain renewal' }).count() === 0, 5000), await text());
  console.log(`        (${Date.now() - t0} ms)`);
  const done = file('todos.json').items.find((x) => x.id === 'T1001');
  ok('recorded as the manager\'s, on the phone', done.doneBy === 'manager' && done.doneVia === 'phone', done);
  ok('the Team Lead is told, as after a tick on the PC', !!await until(() => JSON.stringify(file('state.json').queues || {}).includes('ticked an item off their to-do list'), 15000));
  const rems = () => file('reminders.json'), hour = () => card('.todo', 'booking inbox').locator('.btn', { hasText: /In 1 hour|Tap again/ });
  n0 = asks.length; await hour().click(); ok('"In 1 hour" asks for a second tap', await hour().innerText() === 'Tap again' && !sentSince(n0).length, sentSince(n0)); await shot('reminder-second-tap');
  await page.waitForTimeout(450); await hour().click(); ok('put off for an hour, this one time', !!await until(() => { const r = rems().items.find((x) => x.id === 'M2'); return r.later && !r.later.due; }, 5000) && !!await until(async () => await page.locator('.todo', { hasText: 'booking inbox' }).count() === 0, 5000), rems().items);
  await twice(() => card('.todo', 'accountant').locator('.tick')); ok('a reminder is ticked, and the Team Lead is not told', !!await until(() => !rems().items.some((x) => x.id === 'M1') && rems().done[0].via === 'phone', 5000) && !JSON.stringify(file('state.json').queues || {}).includes('accountant'), rems().done);
  ok('text with HTML in it is shown as text', /<img src=x/.test(await text()) && await page.evaluate(() => !window.__hit && !document.querySelector('#main img, #main b.x')));

  console.log('lessons');
  await show('lessons');
  ok('a merge names what it replaces', /Merges and replaces:[\s\S]*Links A[\s\S]*Links B/.test(await card('.card', 'One lesson about links').innerText()));
  const approve = (t) => () => card('.card', t).locator('.btn', { hasText: /approve/i });
  const addLesson = (s) => { const a = s.lessons.find((l) => l.id === 'L1'); s.lessons.push({ ...a, id: 'L999', rev: 'x', title: a.title, text: a.text.replace('opening hours', 'pictures'), createdAt: Date.now() }); };
  n0 = asks.length; m = await movedTap(approve('new opening hours'), addLesson);
  ok('a tap that lands on a lesson that slid under the finger approves nothing', /before you report new pictures/.test(m.under.card) && m.under.tag === 'button' && !sentSince(n0).length, [m.under, sentSince(n0)]);
  // the second tap meant for L1, and the new lesson is under the finger
  await page.unroute('**/data.json'); await page.evaluate(() => poll()); await approve('new opening hours')().click(); await page.waitForTimeout(450);
  ok('the first tap says what the second does', await approve('new opening hours')().innerText() === 'Tap again to approve'); await shot('lesson-second-tap');
  m = await movedTap(approve('new opening hours'), addLesson);
  ok('also when it was the second tap', /before you report new pictures/.test(m.under.card) && !sentSince(n0).length, [m.under, sentSince(n0)]);
  await page.unroute('**/data.json'); await page.evaluate(() => poll());
  await approve('new opening hours')().click(); await page.waitForTimeout(5400);
  ok('the first tap is forgotten after a few seconds', await approve('new opening hours')().innerText() === 'Approve');
  await approve('new opening hours')().click(); await page.waitForTimeout(450); await page.route('**/data.json', async (r) => { const a = await r.fetch(), d = await a.json(); d.snapshot.lessons.find((l) => l.id === 'L1').rev = 'changed'; d.changedAt += 2; await r.fulfill({ response: a, json: d }); });
  await page.evaluate(() => poll()); ok('and when the lesson changes', await approve('new opening hours')().innerText() === 'Approve'); await page.unroute('**/data.json'); await page.evaluate(() => poll());
  await approve('new opening hours')().dblclick(); ok('a double tap is one tap', await approve('new opening hours')().innerText() === 'Tap again to approve' && !sentSince(n0).length, sentSince(n0)); await page.waitForTimeout(5400);
  await twice(approve('opening hours on a phone'));
  ok('approved', !!await until(() => file('lessons.json').lessons.some((l) => l.id === 'L1' && l.status === 'approved' && l.decidedBy === 'manager' && l.decidedVia === 'phone'), 5000));
  ok('one press, for that lesson', sentSince(n0).length === 1 && sentSince(n0)[0].lesson === 'L1', sentSince(n0));
  await twice(() => card('.card', 'ordering pictures').locator('.btn', { hasText: /reject/i }));
  ok('rejected', !!await until(() => !file('lessons.json').lessons.some((l) => l.id === 'L2'), 5000));
  // the text changes on the PC and the phone presses before it knows
  await page.route('**/data.json', (r) => r.abort());
  js(`return hq.lessonUpdate('L3', { text: 'Never write links at all.' });`);
  await twice(approve('One lesson about links'));
  ok('a lesson that changed meanwhile is not approved', !!await until(async () => /changed since your phone showed it/.test(await text())) && file('lessons.json').lessons.find((l) => l.id === 'L3').status === 'proposed', await text());
  await shot('lesson-failed');
  await page.unroute('**/data.json');

  console.log('notes');
  js(`document.querySelector('#nedwrap [contenteditable]').focus(); return 1;`);
  await show('notes'); await card('.note-row', 'Ideas').click();
  ok('its text, as text', !!await until(async () => /a table by the window[\s\S]*<img src=x/.test(await text('.note-text'))));
  const before = noteFile('Ideas.md');
  await page.fill('#line', 'ask about the old oven');
  // somebody types at the top of that note on the PC all the while (a letter every 12 ms)
  const typed = 'Typed on the PC meanwhile, a long sentence that goes on and on and on and on and on and on until well after the line came. ';
  cmd({ type: 'key', keys: ['Control+Home'] });
  js(`let n = 0; const s = ${JSON.stringify(typed.repeat(3))}, t = setInterval(() => { if (n === s.length) return clearInterval(t); document.execCommand('insertText', false, s[n++]); }, 12); return 1;`);
  await page.locator('.btn.go', { hasText: 'Add' }).click();
  const mid = await until(() => js(`const t = document.querySelector('#nedwrap [contenteditable]').innerText; return t.includes('old oven') && t;`));
  console.log('        (typed so far when the line came: ' + (mid.split('meanwhile').length - 1) + ' of 3 sentences)');
  ok('added', !!await until(async () => /Added to the note/.test(await text())), await text());
  const after = await until(() => { const s = noteFile('Ideas.md'); return s.includes(typed.repeat(3)) && s.includes('old oven') && s; });
  ok('the line is at the end, the typed words are all there, nothing else changed', after === typed.repeat(3) + before + '\nask about the old oven', after || noteFile('Ideas.md'));
  ok('the window shows the same', js(`return document.querySelector('#nedwrap [contenteditable]').innerText.includes('old oven');`));
  await page.click('.back'); await card('.note-row', 'Shopping').click(); await page.waitForSelector('#line');
  await page.fill('#line', 'salt'); await page.locator('.btn.go', { hasText: 'Add' }).click();
  ok('also to a note that is not open on the PC', !!await until(() => noteFile('Shopping.md') === 'flour\nbutter\nsalt'), noteFile('Shopping.md'));
  js(`Notes.open ? 0 : 0; [...document.querySelectorAll('#ntabs *')].find((e) => e.textContent.trim() === 'Shopping').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); [...document.querySelectorAll('#ntabs *')].find((e) => e.textContent.trim() === 'Shopping').click(); return 1;`);
  await sleep(400); js(`document.querySelector('#nedwrap [contenteditable]').focus(); return 1;`);
  cmd({ type: 'key', keys: ['Control+End'] }); cmd({ type: 'type', text: ' and pepper' });
  ok('and typing there afterwards keeps the line', !!await until(() => noteFile('Shopping.md') === 'flour\nbutter\nsalt and pepper'), noteFile('Shopping.md'));
  await layout('2-paired');
  await show('notes'); if (await page.locator('.back').count()) await page.click('.back'); await page.waitForTimeout(900); await shot('notes-list');

  console.log('a prompt, and a page that is closed right after a press');
  cmd({ type: 'prompt', tab: 'b0000003', text: 'Bash: rm -rf /very/secret/path', options: ['Yes', 'No'] });
  await show('todo');
  ok('a waiting session is named, what it asks is not, and nothing there can be pressed', !!await until(async () => /WAITING FOR YOUR ANSWER \(1\)\s+Photo archive\s+Waits for your answer to a question/i.test(await text()), 60000) && !/very\/secret/.test(await page.content()) && await page.locator('.card.need button').count() === 0, await text());
  await shot('todo-with-prompt');
  await twice(() => card('.todo', 'Press Publish').locator('.tick')); await page.waitForTimeout(80); await page.close();
  ok('done with no page open', !!await until(() => file('todos.json').items.find((x) => x.id === 'T1002').doneAt, 5000));
  await openPage(); ok('the page opened again shows it', !!await until(async () => !/Press Publish/.test(await page.locator('.todo').allInnerTexts().then((a) => a.join()))));
  ok('and forgets the press', !!await until(() => page.evaluate(() => JSON.parse(localStorage.getItem('hq-asks') || '[]').length === 0)));

  console.log('removed, and the PC off');
  js(`openPhone(); const b = document.querySelector('#phoneBox .prow button'); b.click(); await new Promise((r) => setTimeout(r, 100)); b.click(); return 1;`);
  ok('removed in Claude HQ after a second click', !!await until(() => file('phones.json').phones.length === 0));
  await twice(() => card('.todo', 'Ask Anna').locator('.tick'));
  ok('its next press does nothing and says why', !!await until(async () => /not paired/.test(await text())) && !file('todos.json').items.find((x) => x.id === 'T1003').doneAt, await text());
  await show('notes'); ok('the notes are gone from the page', await page.locator('#code').count() === 1 && !/Ideas/.test(await text()));
  // a refresh that never gets an answer (a phone between two networks) must not hold up the next ones
  await page.route('**/data.json', () => {}); await page.evaluate(() => { poll(); }); await page.waitForTimeout(300);
  const stuck = await page.evaluate(() => busy); await page.unroute('**/data.json');
  ok('a refresh that hangs is given up, and the page goes on', stuck && !!await until(() => page.evaluate(() => !busy), 20000));
  errors.check();
  console.log(stop().split('\n').pop());
  await page.reload(); await show('todo');
  ok('the PC is off: the page says so and the boxes are off', !!await until(async () => /your PC is off or asleep/.test(await text()), 50000) && await page.locator('.tick:not([disabled])').count() === 0, await text());
  await shot('pc-off');
}

try { await main(); } catch (e) { failed++; console.log('  FAIL  ' + (e && e.stack || e)); if (page && SHOTS) await shot('crash').catch(() => {}); } finally {
  if (browser) await browser.close().catch(() => {});
  try { stop(); } catch {}
  for (const f of cleanup) await f();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
