// The phone page's buttons (src/phone-actions.js, the poll in src/phone.js, phone-view/server.py): pairing, the fixed
// list, run once, expiry, only its own page may ask, and what the server keeps. Made-up data only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createPhoneActions, capped, noteLine, MAX_A_MINUTE, LOG_A_MINUTE, revOf, ACTIONS, LIMIT_MS, CODE_MS, TRIES, LINE_MAX } = require('../src/phone-actions');
const { todoPart, usagePart, lessonsPart, notesList, oneNote, todoRev, lessonRev } = require('../src/phone-data');
const { startServer, PY } = require('./helpers/phone-server');
const { createLessons } = require('../src/lessons');
const { createPhone } = require('../src/phone');
const { createTodos } = require('../src/todos');
const Usage = require('../src/usage');

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-pa-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const id = () => crypto.randomBytes(16).toString('hex');
const now0 = Date.UTC(2026, 11, 17, 9, 0, 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// src/phone-actions.js with stand-ins for main's functions; h.did: what really ran
function make(t, { dir = tmp(t), clock = { now: now0 } } = {}) {
  const h = { dir, clock, did: [], logs: [], answer: { ok: true } };
  const did = (...a) => { h.did.push(a); return h.answer; };
  h.make = () => createPhoneActions({ dataDir: dir, log: (...a) => h.logs.push(a.join(' ')), now: () => clock.now,
    run: { notes: () => ({ ok: true, notes: [] }), note: (n) => ({ ok: true, note: n, text: 'secret plan' }), tick: (...a) => did('tick', ...a), later: (...a) => did('later', ...a), lesson: (...a) => did('lesson', ...a), addline: (...a) => did('addline', ...a) } });
  h.a = h.make();
  h.ask = (ask, cookie = h.cookie, o = {}) => h.a.handle({ id: o.id || id(), cookie, ask }, o.age || (() => 0));
  h.pair = async () => { h.a.startPairing(); const r = await h.ask({ do: 'pair', code: h.a.snapshot().pairing.code, name: 'iPhone' }, ''); h.cookie = r.token; return r; };
  return h;
}
const TICK = { do: 'tick', item: 'T1', rev: 'r' };

test('the list is exactly this, and every action but pairing needs a paired phone, also reading notes', async (t) => {
  assert.deepStrictEqual(Object.keys(ACTIONS).sort(), ['addline', 'later', 'lesson', 'note', 'notes', 'pair', 'tick']);
  const h = make(t);
  const all = [{ do: 'notes' }, { do: 'note', note: 'n1' }, TICK, { do: 'later', item: 'M1', rev: 'r', to: 'hour' }, { do: 'lesson', lesson: 'L1', rev: 'r', decision: 'approve' }, { do: 'addline', note: 'n1', text: 'x' }];
  for (const cookie of ['', null, 'x'.repeat(43), {}]) for (const a of all) {
    const r = await h.ask(a, cookie);
    assert.strictEqual(r.ok, false); assert.strictEqual(r.unpaired, true, a.do); assert.strictEqual(r.text, undefined);
  }
  assert.deepStrictEqual(h.did, []);
  await h.pair();
  for (const a of all) assert.strictEqual((await h.ask(a)).ok, true, a.do);
  assert.deepStrictEqual(h.did.map((x) => x[0]), ['tick', 'later', 'lesson', 'addline']);
  for (const to of ['week', '', 5, null, { date: '2027-01-01' }]) assert.strictEqual((await h.ask({ do: 'later', item: 'M1', rev: 'r', to })).ok, false, String(to));
});

test('anything else is refused: unknown actions, missing, extra or wrong fields, names from the prototype', async (t) => {
  const h = make(t); await h.pair();
  for (const a of [null, [], 'tick', {}, { do: 'send_to_session', text: 'x' }, { do: 'approve' }, { do: 'keys' }, { do: 'constructor' }, { do: '__proto__' }, { do: 'toString' }, { do: ['tick'], item: 'T1', rev: 'r' },
    { do: 'tick' }, { do: 'tick', item: 'T1' }, { ...TICK, on: false }, { ...TICK, item: 5 }, { ...TICK, item: '' }, { ...TICK, item: 'x'.repeat(41) }, { do: 'tick', item: 'T1', constructor: 'r' },
    { do: 'lesson', lesson: 'L1', rev: 'r', decision: 'retire' }, { do: 'lesson', lesson: 'L1', rev: 'r', decision: 'approved' }, { do: 'notes', archived: true }, { do: 'addline', note: 'n1', text: ['x'] }]) {
    const r = await h.ask(a);
    assert.strictEqual(r.ok, false, JSON.stringify(a)); assert.match(r.error, /does not do that/);
  }
  assert.strictEqual((await h.ask(TICK, h.cookie, { id: '../../x' })).ok, false);
  assert.deepStrictEqual(h.did, []);
});

test('pairing: the code from the PC, once, five tries, five minutes; only a hash is kept', async (t) => {
  const h = make(t);
  const pair = (code) => h.ask({ do: 'pair', code, name: 'Android\u001b[31m phone\nx' }, '');
  assert.match((await pair('123456')).error, /shows no code/);
  h.a.startPairing();
  const code = h.a.snapshot().pairing.code; assert.match(code, /^\d{6}$/);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 1; i < TRIES; i++) { assert.match((await pair(wrong)).error, new RegExp(`${TRIES - i} tr(y|ies) left`)); assert.strictEqual(h.a.snapshot().pairing.left, TRIES - i); }
  assert.match((await pair(wrong)).error, /Too many wrong tries/);
  assert.strictEqual((await pair(code)).ok, false, 'the right code does not help after that');
  assert.match(h.a.snapshot().pairNote, /wrong tries/);
  h.a.startPairing(); const c2 = h.a.snapshot().pairing.code;
  h.clock.now += CODE_MS; assert.strictEqual((await pair(c2)).ok, false, 'too old');
  h.a.startPairing(); const c3 = h.a.snapshot().pairing.code;
  const r = await pair(c3.slice(0, 3) + ' ' + c3.slice(3));
  assert.ok(r.ok && r.token.length >= 43);
  assert.strictEqual((await pair(c3)).ok, false, 'one code, one phone');
  const file = fs.readFileSync(path.join(h.dir, 'phones.json'), 'utf8');
  assert.ok(!file.includes(r.token) && !file.includes(c3));
  assert.ok(!h.logs.join('\n').includes(r.token) && !h.logs.join('\n').includes(c3));
  assert.strictEqual(h.a.snapshot().phones[0].name, 'Android[31m phone x');
  assert.ok(!JSON.stringify(h.a.snapshot()).includes('hash'));
  // the window closed: the code is gone
  h.a.startPairing(); const c4 = h.a.snapshot().pairing.code; h.a.stopPairing(); assert.strictEqual((await pair(c4)).ok, false);
});

test('a removed phone can do and read nothing any more; another one still can; both hold after a restart', async (t) => {
  const h = make(t); await h.pair(); const first = h.cookie; await h.pair(); const second = h.cookie;
  h.a = h.make();
  assert.strictEqual((await h.ask({ do: 'notes' }, first)).ok, true);
  assert.strictEqual(h.a.removePhone(h.a.snapshot().phones[0].id), true);
  assert.strictEqual((await h.ask({ do: 'note', note: 'n' }, first)).unpaired, true);
  assert.strictEqual((await h.ask(TICK, first)).unpaired, true);
  h.a = h.make();
  assert.strictEqual((await h.ask(TICK, first)).unpaired, true);
  assert.strictEqual((await h.ask(TICK, second)).ok, true);
});

test('one id runs once: delivered twice at the same time, later, and after a crash or restart', async (t) => {
  const h = make(t); await h.pair();
  const one = id(), [a, b] = await Promise.all([h.ask(TICK, h.cookie, { id: one }), h.ask(TICK, h.cookie, { id: one })]);
  assert.ok(a.ok && b.ok); assert.strictEqual(h.did.length, 1);
  await h.ask(TICK, h.cookie, { id: one }); assert.strictEqual(h.did.length, 1);
  h.clock.now += 3600e3; await h.ask(TICK, h.cookie, { id: one }); assert.strictEqual(h.did.length, 1, 'an hour later');
  h.a = h.make();
  const r = await h.ask(TICK, h.cookie, { id: one });
  assert.strictEqual(h.did.length, 1, 'after a restart'); assert.match(r.error, /restarted/);
  // the id is on disk before it runs
  let onDisk; const x = make(t); await x.pair(); const two = id();
  x.did.push = (v) => { onDisk = fs.readFileSync(path.join(x.dir, 'phones.json'), 'utf8').includes(two); return Array.prototype.push.call(x.did, v); };
  await x.ask(TICK, x.cookie, { id: two }); assert.strictEqual(onDisk, true);
});

test('the id cannot be written down: nothing runs', async (t) => {
  const h = make(t); await h.pair();
  const f = path.join(h.dir, 'phones.json'); fs.rmSync(f); fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'x'), '');
  const r = await h.ask(TICK);
  assert.strictEqual(r.ok, false); assert.match(r.error, /Nothing was done/); assert.deepStrictEqual(h.did, []);
});

test('too old: not done, also not when it aged on the way; an age that makes no sense counts as too old', async (t) => {
  const h = make(t); await h.pair();
  for (const age of [LIMIT_MS + 1, 4 * 3600e3, NaN, undefined]) {
    const r = await h.ask(TICK, h.cookie, { age: () => age });
    assert.strictEqual(r.ok, false); assert.strictEqual(r.expired, true);
  }
  h.a.startPairing();
  assert.strictEqual((await h.ask({ do: 'pair', code: h.a.snapshot().pairing.code, name: 'x' }, '', { age: () => LIMIT_MS + 1 })).expired, true);
  assert.deepStrictEqual(h.did, []);
  assert.strictEqual((await h.ask(TICK, h.cookie, { age: () => LIMIT_MS })).ok, true);
});

test('a line for a note is one clean line', async (t) => {
  const h = make(t); await h.pair();
  await h.ask({ do: 'addline', note: 'n1', text: '  call the\r\nbakery\u001b[201~\t<b>now</b> ' });
  assert.deepStrictEqual(h.did[0], ['addline', 'n1', 'call the bakery[201~ <b>now</b>']);
  assert.match((await h.ask({ do: 'addline', note: 'n1', text: ' \n ' })).error, /empty/);
  assert.match((await h.ask({ do: 'addline', note: 'n1', text: 'x'.repeat(LINE_MAX + 1) })).error, /too long/);
  assert.strictEqual(h.did.length, 1);
});

test('a line can not look like HQ\'s own marks, and nothing invisible is in it; emoji of several parts stay whole', () => {
  const { tickText } = require('../src/notes');
  const mark = /\(hq:/i;
  for (const s of ['done [TL](hq:lead)', 'x [AS](HQ:assistant)', '[→ Bakery](h\u200bq:tab/ab12/1)', '[TL](\u202ehq:lead)', 'x (hq:tab/ab12/1)', '(\u00adhq\u2060:lead)']) assert.ok(!mark.test(noteLine(s)), JSON.stringify(noteLine(s)));
  const task = '- [ ] order flour (hq:tab/ab12/1)';
  assert.notStrictEqual(tickText(task, 'ab12', 5), task, 'this is what such a mark does'); assert.strictEqual(tickText(noteLine(task), 'ab12', 5), noteLine(task));
  assert.strictEqual(noteLine('a\u200bb \u202ec\u2066d\u2069 e\ufeff \u2800\u3164f'), 'ab cd e f');
  for (const s of ['Tiếng Việt, đúng rồi', 'the HQ: call them (soon)', '👨‍👩‍👧 👩🏽‍💻 ❤️‍🔥 🏳️‍🌈', '[a link](https://example.com/x)']) assert.strictEqual(noteLine(s), s);
});

test('too many: at most 60 a minute from paired phones, strangers don\'t use that up, and few lines in the log', async (t) => {
  const h = make(t); await h.pair(); h.logs.length = 0; h.clock.now += 120_000;
  for (let i = 0; i < 3000; i++) { await h.ask({ do: 'junk' }, ''); await h.ask(TICK, 'x'.repeat(43)); }
  assert.ok(h.logs.length <= LOG_A_MINUTE, h.logs.length + ' lines'); assert.deepStrictEqual(h.did, []);
  const same = id(); let done = 0;
  for (let i = 0; i < 500; i++) if ((await h.ask(TICK, h.cookie, i % 5 ? {} : { id: same })).ok) done++;
  assert.strictEqual(h.did.length, MAX_A_MINUTE); assert.ok(done > MAX_A_MINUTE, 'the same press delivered again is not a new one');
  assert.match((await h.ask(TICK)).error, /Too much at once/);
  assert.ok(h.logs.length <= LOG_A_MINUTE + MAX_A_MINUTE, h.logs.length + ' lines');
  h.clock.now += 60_000; assert.strictEqual((await h.ask(TICK)).ok, true, 'a minute later it works again');
  await h.ask({ do: 'junk' }, ''); assert.match(h.logs.at(-1), /and \d{4} more lines not shown/);
  const lines = [], log = capped((...a) => lines.push(a.join(' ')), 3, () => h.clock.now);
  for (let i = 0; i < 9; i++) log('x'); assert.strictEqual(lines.length, 3);
});

test('HQ with a server gone wild: it stays calm', { timeout: 60000 }, async (t) => {
  const h = make(t); await h.pair(); h.logs.length = 0;
  const run = createPhoneActions({ dataDir: h.dir, log: (...a) => h.logs.push(a.join(' ')), run: { note: () => { h.did.push('note'); return { ok: true, text: 'x'.repeat(200_000) }; } } });
  let polls = 0, n = 0;
  const srv = require('http').createServer((q, s) => { q.resume(); q.on('end', () => {
    if (q.url === '/api/poll') { polls++; s.end(JSON.stringify({ asks: Array.from({ length: 50 }, () => ({ id: id(), age: 0, cookie: ++n % 2 ? h.cookie : '', ask: n % 2 ? { do: 'note', note: 'n1' } : { do: 'junk' } })) })); }
    else { s.statusCode = 500 + polls % 90; s.end('{}'); } }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const hq = createPhone({ log: (...a) => h.logs.push(a.join(' ')), snapshot: () => ({ v: 1 }), config: async () => ({ url: `http://127.0.0.1:${srv.address().port}`, token: 'x'.repeat(30) }), allowLoopback: true, act: (a, age) => run.handle(a, age) });
  hq.start(); await sleep(5000); hq.stop();
  assert.ok(polls > 3 && polls <= 26, polls + ' rounds in 5 s'); assert.strictEqual(h.did.length, MAX_A_MINUTE);
  assert.ok(h.logs.length <= 2 * LOG_A_MINUTE + 10, h.logs.length + ' lines');
});

test('what failed on the PC comes back as a reason', async (t) => {
  const h = make(t); await h.pair(); h.answer = { error: 'That item is gone.' };
  assert.deepStrictEqual(await h.ask(TICK), { ok: false, error: 'That item is gone.' });
});

// ------------------------------------------------------------------ what is recorded, and what is sent
test('recorded as the manager\'s, made on the phone', (t) => {
  const dir = tmp(t), logs = [];
  const L = createLessons(dir, (...a) => logs.push(a.join(' ')));
  const p = (text) => L.propose({ text, title: 'A title', scope: 'all', source: 'worker', from: 'Bakery' });
  const a = p('Check the opening hours twice.'), b = p('Ask before ordering flour.');
  const aId = (a.lesson || a).id, bId = (b.lesson || b).id;
  const l = L.setStatus(aId, 'approved', 'manager', '', 'phone');
  assert.strictEqual(l.decidedBy, 'manager'); assert.strictEqual(l.decidedVia, 'phone'); assert.ok(!l.check, 'the manager\'s own: no check badge');
  L.setStatus(bId, 'rejected', 'manager', '', 'phone');
  assert.ok(logs.some((x) => /rejected by manager, on the phone/.test(x)), logs.join('\n'));
  L.setStatus(aId, 'proposed', 'manager'); assert.strictEqual(L.snapshot().find((x) => x.id === aId).decidedVia, undefined);
  const T = createTodos(dir), x = T.add({ text: 'Sign the lease' }, 'Team Lead');
  T.finish(x.id, 'manager', { told: false, via: 'phone' });
  assert.strictEqual(T.recent()[0].doneBy, 'manager'); assert.strictEqual(T.recent()[0].doneVia, 'phone'); assert.strictEqual(T.untold().length, 1);
  assert.strictEqual(todoPart({ tabs: [], card: () => null, prompts: new Map(), items: [], recent: T.recent(), inApp: () => false }).recent[0].how, 'ticked by you on the phone');
  T.reopen(x.id); assert.strictEqual(T.byId(x.id).doneVia, undefined);
});

test('the to-do list is the drawer\'s, and never what a prompt says', () => {
  const tabs = [{ id: 'a', name: 'Team Lead', role: 'lead' }, { id: 'b', name: 'Bakery', role: 'worker' }, { id: 'c', name: 'Newsletter', role: 'worker' }];
  const cards = { b: { needs: 'Choose a photo', updatedAt: 5 } };
  const items = [{ id: 'T1', text: 'Sign', project: 'Shop', session: { id: 'b', name: 'Bakery' }, createdAt: 1, optional: false }, { id: 'T2', text: 'Optional: look', createdAt: 2, optional: true }];
  const d = todoPart({ tabs, card: (x) => cards[x], prompts: new Map([['c', { since: 9, text: 'Bash: curl -H token=abc', options: ['Yes'] }]]), items, recent: [], inApp: (t) => t.id === 'c' });
  assert.deepStrictEqual(d.prompts, [{ name: 'Newsletter', role: 'worker', since: 9, app: true }]);
  assert.deepStrictEqual(d.needs, [{ name: 'Bakery', role: 'worker', text: 'Choose a photo', at: 5 }]);
  assert.deepStrictEqual([d.items.map((x) => x.id), d.optional.map((x) => x.id)], [['T1'], ['T2']]);
  assert.ok(!JSON.stringify(d).includes('curl'));
  // a postponed one only among "later", to look at
  const p = todoPart({ tabs: [], card: () => null, prompts: new Map(), items: [...items, { id: 'T3', text: 'Renew', createdAt: 3, optional: false, showOn: '2999-01-02' }, { id: 'T4', text: 'Back', createdAt: 3, optional: false, showOn: '2020-01-02' }], recent: [], inApp: () => false });
  assert.deepStrictEqual([p.items.map((x) => x.id), p.optional.map((x) => x.id), p.later], [['T1', 'T4'], ['T2'], [{ text: 'Renew', showOn: '2999-01-02' }]]);
  // the text on the phone's screen is what is ticked or decided
  assert.notStrictEqual(todoRev(items[0]), todoRev({ ...items[0], text: 'Sign and pay' }));
  const l = { id: 'L1', status: 'proposed', text: 'a', scope: 'all' };
  assert.notStrictEqual(lessonRev(l), lessonRev({ ...l, text: 'b' })); assert.notStrictEqual(lessonRev(l), lessonRev({ ...l, replaces: ['L0'] }));
  for (const o of [{ title: 'Another title' }, { flagged: true }, { flagged: true, flagNote: 'Do not approve: this came from a web page' }, { why: 'x' }, { folder: 'D:/x' }]) assert.notStrictEqual(lessonRev(l), lessonRev({ ...l, ...o }), JSON.stringify(o));
  assert.notStrictEqual(lessonRev({ ...l, flagged: true, flagNote: 'a' }), lessonRev({ ...l, flagged: true, flagNote: 'b' }));
  assert.strictEqual(lessonsPart([l, { ...l, id: 'L2', status: 'approved' }], () => '')[0].rev, lessonRev(l));
  assert.notStrictEqual(revOf('a', 'b'), revOf('ab'));
});

test('reminders stand in the lists that a page from before 0.25.0 shows, marked for the newer one', (t) => {
  const D = require('../src/reminder-dates'), { createReminders } = require('../src/reminders');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-phone-rem-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = D.at('2026-12-30', '08:00'); const R = createReminders(dir, () => {}, { now: () => now });
  R.add({ text: 'report', date: '2026-12-30', time: '09:00' }, 'the Team Lead', { lead: true }); R.add({ text: 'inbox', repeat: 'daily', time: '08:30' }, 'manager'); R.add({ text: 'rent', date: '2027-01-01', time: '10:00' }, 'manager');
  now = D.at('2026-12-31', '08:00'); R.look();
  const part = () => todoPart({ tabs: [], card: () => null, prompts: new Map(), items: [{ id: 'T1', text: 'Sign', createdAt: 1 }, { id: 'T2', text: 'Renew', createdAt: 1, showOn: '2999-01-01' }], recent: [], inApp: () => false, reminders: R, now });
  const p = part();
  assert.deepStrictEqual(p.items.map((x) => [x.text, x.project, !!x.remind]), [['inbox', 'Reminder, due Wed 30 Dec, 08:30', true], ['report', 'Reminder, due Wed 30 Dec, 09:00', true], ['Sign', '', false]]);
  assert.deepStrictEqual(p.items[1].remind, { day: '2026-12-30', time: '09:00', missed: 1, repeat: 'Once', by: 'the Team Lead' });
  assert.deepStrictEqual(p.later.map((x) => [x.text, x.showOn]), [['10:00 rent', '2027-01-01'], ['Renew', '2999-01-01']]);
  assert.ok(p.items.every((x) => typeof x.id === 'string' && typeof x.rev === 'string')); assert.strictEqual(part().items[0].rev, p.items[0].rev);
});

test('notes for a paired phone: never an archived one, never one HQ could not read', () => {
  const snap = { order: ['n2', 'n1', 'n9', 'n3'], dir: 'C:/x', active: 'n1', notes: [{ id: 'n1', title: 'Ideas', text: 'abc' }, { id: 'n2', title: 'Inbox', text: '' }, { id: 'n3', title: 'Broken', readOnly: true, text: 'The file is C:/x' }, { id: 'n9', title: 'Old', archived: true, text: 'old secret' }] };
  assert.deepStrictEqual(notesList(snap).notes.map((n) => n.title), ['Inbox', 'Ideas', 'Broken']);
  assert.ok(!/secret|C:\//.test(JSON.stringify([notesList(snap), oneNote(snap, 'n9'), oneNote(snap, 'n3')])));
  assert.strictEqual(oneNote(snap, 'n9').ok, false); assert.strictEqual(oneNote(snap, 'n1').text, 'abc');
});

test('usage: percentages and reset times, or a reason', () => {
  const none = usagePart({ at: null, data: null, error: null }, now0);
  assert.deepStrictEqual(none.limits, []); assert.ok(none.reason);
  const data = { available: true, limits: [{ kind: 'session', label: '5-hour session', short: '5h', percent: 42, precise: 41.6, resetsAt: now0 + 3600e3 }], plan: 'Max' };
  const u = usagePart({ at: now0 - 1000, data }, now0);
  assert.deepStrictEqual(u.limits, [{ label: '5-hour session', short: '5h', percent: 42, level: 'ok', resetsAt: now0 + 3600e3, main: true }]);
  assert.deepStrictEqual(usagePart({ at: now0 - 1000, data }, now0 + 60e3), u, 'nothing in it changes by the minute');
  assert.deepStrictEqual(usagePart({ at: now0 - Usage.STALE_MS - 1, data }, now0).limits, []);
});

// ------------------------------------------------------------------ with the real server.py in between
const J = { 'Content-Type': 'application/json' };
test('server: the whole way, with the real poll in HQ; a note\'s text and the pairing are handed over once', { skip: !PY, timeout: 60000 }, async (t) => {
  const h = make(t), s = await startServer(t);
  const hq = s.hq({ act: (a, age) => h.a.handle(a, age) });
  hq.start(); t.after(() => hq.stop());
  await s.until(async () => JSON.parse((await s.get('/data.json')).text).pc === true, 'HQ asks for work');
  h.a.startPairing();
  const p = id(); assert.strictEqual((await s.ask(p, { do: 'pair', code: h.a.snapshot().pairing.code, name: 'iPhone' })).status, 200);
  const r = await s.answer(p);
  assert.strictEqual(r.json.answer.ok, true); assert.strictEqual(r.json.answer.token, undefined, 'the page never sees the token');
  assert.match(r.cookie, /^hqphone=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Strict$/);
  const cookie = r.cookie.split(';')[0];
  assert.strictEqual((await s.answer(p)).status, 404, 'handed over once');
  assert.strictEqual(JSON.parse((await s.get('/data.json', { Cookie: cookie })).text).paired, true);
  const t0 = Date.now(), k = id(); await s.ask(k, TICK, { Cookie: cookie });
  assert.strictEqual((await s.answer(k, { Cookie: cookie })).json.answer.ok, true);
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  await s.ask(k, TICK, { Cookie: cookie }); assert.strictEqual((await s.answer(k, { Cookie: cookie })).json.state, 'done'); // pressed again by a page without a reply
  assert.strictEqual(h.did.length, 1);
  const n = id(); await s.ask(n, { do: 'note', note: 'n1' }, { Cookie: cookie });
  assert.strictEqual((await s.answer(n)).json.answer.text, 'secret plan'); assert.strictEqual((await s.answer(n)).status, 404);
  for (const f of fs.readdirSync(s.dir)) if (f !== 'token') assert.ok(!/secret plan|hqphone/.test(fs.readFileSync(path.join(s.dir, f), 'utf8')), f);
  // removed on the PC: the next ask takes the cookie away
  h.a.removePhone(h.a.snapshot().phones[0].id);
  const x = id(); await s.ask(x, { do: 'notes' }, { Cookie: cookie }); const gone = await s.answer(x, { Cookie: cookie });
  assert.strictEqual(gone.json.answer.unpaired, true); assert.match(gone.cookie, /^hqphone=; .*Max-Age=0/);
});

test('server: no page open any more, and it is still done, and the answer waits', { skip: !PY, timeout: 60000 }, async (t) => {
  const h = make(t); await h.pair(); const s = await startServer(t);
  const hq = s.hq({ act: (a, age) => h.a.handle(a, age) }); hq.start(); t.after(() => hq.stop());
  await s.until(async () => JSON.parse((await s.get('/data.json')).text).pc === true, 'up');
  const k = id(); await s.ask(k, TICK, { Cookie: 'hqphone=' + h.cookie });
  await s.until(() => h.did.length === 1, 'done without anyone asking for the answer');
  await sleep(1500); assert.strictEqual((await s.answer(k)).json.answer.ok, true);
});

test('server: only its own page may ask', { skip: !PY, timeout: 60000 }, async (t) => {
  const h = make(t); await h.pair(); const s = await startServer(t);
  const hq = s.hq({ act: (a, age) => h.a.handle(a, age) }); hq.start(); t.after(() => hq.stop());
  await s.until(async () => JSON.parse((await s.get('/data.json')).text).pc === true, 'up');
  const own = `http://127.0.0.1:${s.port}`, c = { Cookie: 'hqphone=' + h.cookie }, body = () => JSON.stringify({ id: id(), ...TICK });
  const bad = [{ ...J }, { ...J, Origin: 'null' }, { ...J, Origin: 'http://evil.example' }, { ...J, Origin: 'http://127.0.0.1:1' }, { ...J, Origin: 'http://127.0.0.1' }, { ...J, Origin: own + '.evil.example' }, { ...J, Origin: own, 'Sec-Fetch-Site': 'same-site' },
    { ...J, Origin: own, 'Sec-Fetch-Site': 'cross-site' }, { Origin: own, 'Content-Type': 'text/plain' }, { Origin: own, 'Content-Type': 'application/x-www-form-urlencoded' }, { Origin: own }];
  for (const hd of bad) for (const p of ['/api/ask', '/api/answer']) assert.strictEqual((await s.post(p, body(), { ...hd, ...c })).status, 403, p + JSON.stringify(hd));
  assert.strictEqual((await s.post('/api/ask', body(), { ...J, ...c, Host: 'evil.example', Origin: 'http://evil.example' })).status, 421, 'a name pointed at this address');
  await sleep(500); assert.deepStrictEqual(h.did, []);
  assert.strictEqual((await s.post('/api/ask', body(), { ...J, Origin: own, 'Sec-Fetch-Site': 'same-origin', ...c })).status, 200);
  await s.until(() => h.did.length === 1, 'its own page');
  // and the PC's side needs the token; the phone's cookie is none
  for (const p of ['/api/poll', '/api/snapshot', '/api/heartbeat']) assert.strictEqual((await s.post(p, '{}', { ...J, Origin: own, ...c })).status, 401, p);
  // an id that is no text (Claude HQ skips it, so it would block a place), one with a line break, and deep nesting
  for (const b of [JSON.stringify({ ...TICK, id: 5 }), '{"id":' + '1'.repeat(32) + ',"do":"tick"}', JSON.stringify({ id: id() + '\n', ...TICK }), JSON.stringify({ id: [id()], ...TICK }), '['.repeat(7000), '{"id":' + '['.repeat(7000)]) assert.strictEqual((await s.post('/api/ask', b, { ...J, Origin: own })).status, 400, b.slice(0, 60));
  assert.ok(!/Traceback/.test(s.errors.join('')), s.errors.join(''));
  for (const b of ['', '[]', '{"id":"x"}', '{"do":"tick"}', 'nonsense']) assert.strictEqual((await s.post('/api/ask', b, { ...J, Origin: own })).status, 400, b);
  assert.strictEqual((await s.post('/api/ask', JSON.stringify({ id: id(), do: 'x', t: 'x'.repeat(9000) }), { ...J, Origin: own })).status, 413);
});

test('server: the PC is off: refused at once. The PC goes to sleep with an ask on its way: never done later', { skip: !PY, timeout: 60000 }, async (t) => {
  const h = make(t); await h.pair(); const s = await startServer(t, { EXPIRE_S: 3, PC_GONE_S: 4 });
  const c = { Cookie: 'hqphone=' + h.cookie };
  assert.strictEqual((await s.ask(id(), TICK, c)).status, 503, 'never heard of the PC');
  await s.poll({ wait: 0 }); // the PC asked once, and is gone then
  const k = id(); assert.strictEqual((await s.ask(k, TICK, c)).status, 200);
  assert.strictEqual((await s.answer(k, c)).json.state, 'expired');
  assert.deepStrictEqual((await s.poll({ wait: 0 })).json.asks, [], 'and the PC does not get it when it is back');
  // a flood: 6 at a time from one address, 20 from all together, no more
  await s.poll({ wait: 0 });
  const flood = async (from) => { const r = await Promise.all(Array.from({ length: 25 }, () => s.ask(id(), TICK, c, from))); return [200, 429].map((x) => r.filter((y) => y.status === x).length); };
  assert.deepStrictEqual(await flood(), [6, 19]);
  for (const [from, n] of [['127.0.0.2', 6], ['127.0.0.3', 6], ['127.0.0.4', 2]]) assert.deepStrictEqual(await flood(from), [n, 25 - n], from);
  await sleep(4200); assert.strictEqual((await s.ask(id(), TICK, c)).status, 503);
  assert.strictEqual(JSON.parse((await s.get('/data.json')).text).pc, false);
});

test('server: a stranger\'s flood does not stop the phone, and a busy phone never fills its own share', { skip: !PY, timeout: 60000 }, async (t) => {
  const s = await startServer(t), c = { Cookie: 'hqphone=' + 'x'.repeat(43) };
  // the PC's side: everything asked is answered at the next round
  let results = []; const round = async () => { const r = await s.poll({ wait: 0, results }); results = r.json.asks.map((a) => ({ id: a.id, ok: true })); };
  await round();
  const stranger = async () => (await s.ask(id(), { do: 'junk' }, {}, '127.0.0.2')).status;
  let got = 0; for (let i = 0; i < 60; i++) { for (let k = 0; k < 8; k++) if (await stranger() === 200) got++; await round(); await round(); }
  assert.ok(got <= 166, got + ' kept for the stranger'); assert.strictEqual(await stranger(), 429);
  // 120 presses in a row, three at a time, with the stranger still at it: more than anybody does in the 10 minutes an answer is kept
  for (let i = 0; i < 40; i++) {
    const three = [id(), id(), id()];
    assert.deepStrictEqual(await Promise.all([...three.map((x) => s.ask(x, TICK, c).then((r) => r.status)), stranger()]), [200, 200, 200, 429], 'round ' + i);
    await round(); await round();
    assert.strictEqual((await s.answer(three[0], c)).json.state, 'done');
  }
});

test('HQ: a reply that slept on the way is old, whatever age the server gives; a lost result is sent again', { skip: !PY, timeout: 60000 }, async (t) => {
  const h = make(t); await h.pair(); const s = await startServer(t);
  const c = { Cookie: 'hqphone=' + h.cookie }, real = Date.now;
  t.after(() => { Date.now = real; });
  const hq = s.hq({ act: (a, age) => { Date.now = () => real() + 3 * 3600e3; return h.a.handle(a, age).finally(() => { Date.now = real; }); } }); // the PC slept three hours
  hq.start(); t.after(() => hq.stop());
  await s.until(async () => JSON.parse((await s.get('/data.json')).text).pc === true, 'up');
  const k = id(); await s.ask(k, TICK, c);
  const r = await s.answer(k, c); assert.strictEqual(r.json.answer.expired, true); assert.deepStrictEqual(h.did, []);
  hq.stop();
  // handed over, no result: it comes again, and HQ answers from memory
  const m = id(); await s.ask(m, TICK, c);
  const one = (await s.poll({ wait: 5 })).json.asks; assert.strictEqual(one.length, 1);
  await h.a.handle(one[0], () => one[0].age);
  const two = (await s.poll({ wait: 0 })).json.asks; assert.strictEqual(two.length, 1);
  await s.poll({ wait: 0, results: [{ id: m, ...(await h.a.handle(two[0], () => two[0].age)) }] });
  assert.strictEqual((await s.answer(m, c)).json.answer.ok, true); assert.strictEqual(h.did.length, 1);
  assert.deepStrictEqual((await s.poll({ wait: 0 })).json.asks, []);
});

test('HQ with a server that does not know the buttons yet: says it once and goes on sending the page', async (t) => {
  const http = require('http'), seen = [];
  const srv = http.createServer((q, r) => { seen.push(q.url); q.resume(); r.statusCode = q.url === '/api/poll' ? 404 : 200; r.end('{}'); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r)); t.after(() => srv.close());
  const logs = [], { createPhone } = require('../src/phone');
  const p = createPhone({ log: (...a) => logs.push(a.join(' ')), snapshot: () => ({ v: 1 }), config: async () => ({ url: `http://127.0.0.1:${srv.address().port}`, token: 'made-up' }), allowLoopback: true, act: async () => ({ ok: true }) });
  p.start(); await sleep(400); await p.tick(true); await sleep(2500); p.stop();
  assert.strictEqual(seen.filter((u) => u === '/api/poll').length, 1); assert.ok(seen.includes('/api/snapshot'));
  assert.strictEqual(logs.filter((l) => /older than this Claude HQ/.test(l)).length, 1); assert.ok(!logs.join().includes('made-up'));
});
