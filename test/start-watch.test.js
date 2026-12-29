// Sessions that do not come up (src/start-watch.js), with a clock the test moves; the lines in main.js that use it, as they
// stand there; and what counts as a program (src/claude-bin.js). The whole way with a stand-in for Claude: npm run test:start
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { partOf } = require('./helpers/part-of');
const bin = require('../src/claude-bin');
const W = require('../src/start-watch');

// One session. begin(): somebody starts it; each start makes a process that does nothing until the test says so
function bench({ owes = 1, why = '' } = {}) {
  const tab = { id: 't', name: 'One' }, r = {}, jobs = [], b = { r, tab, owes, why, open: true, asks: false, shown: false, box: false, waits: 0, starts: 0, ended: 0, notes: [], ups: [], logs: [], now: 1e6 };
  const timers = { setTimeout: (f, ms) => { jobs.push({ at: b.now + ms, f }); } };
  b.begin = () => { if (r.proc) return; if (w.hold(tab, 80, 24)) return; r.proc = {}; r.ready = false; r.startedAt = b.now; r.lastOut = 0; b.starts++; w.spawned(tab); };
  const w = b.w = W.createStartWatch({ log: (...a) => b.logs.push(a.join(' ')), R: () => r, alive: () => b.open, notStartable: () => { b.looks = (b.looks || 0) + 1; return b.why; }, lookAgain: (cb) => cb(b.why), timers, now: () => b.now,
    start: () => b.begin(), end: () => { r.proc = null; b.ended++; }, owes: () => b.owes, asking: () => b.asks, shows: () => b.shown, mayAsk: () => { if (b.box) return false; b.waits++; return true; },
    waiting: (_t, x) => b.logs.push('waiting ' + x), failed: (_t, x, tell) => { b.failed = x; if (tell) b.notes.push(x); }, cameUp: (_t, told) => b.ups.push(told) });
  b.exit = (code = 1, began = true) => { r.proc = null; return w.exited(tab, code, began); };
  b.up = () => { w.up(tab); r.ready = true; };
  b.pass = (s) => { for (const end = b.now + s * 1000; b.now < end;) { b.now += 250; for (const j of jobs.filter((x) => x.at <= b.now)) { jobs.splice(jobs.indexOf(j), 1); j.f(); } if (b.prints) r.lastOut = b.now; if (b.now % 1000 === 0) w.tick(tab); } };
  return b;
}

test('a start during an update of Claude Code waits, and is made once when the program is there', () => {
  const b = bench({ why: 'updating' });
  b.begin(); b.begin(); b.pass(6);
  assert.strictEqual(b.starts, 0);
  b.why = ''; b.pass(2); b.up(); b.pass(100);
  assert.deepStrictEqual([b.starts, b.notes, b.ups], [1, [], [false]]);
});
test('an update that never ends: the Team Lead is told, and the next message starts it', () => {
  const b = bench({ why: 'updating' });
  b.begin(); b.pass(60); b.begin(); // another message or a click does not start the wait anew
  b.pass(55); assert.deepStrictEqual(b.notes, []);
  b.pass(10); assert.deepStrictEqual(b.notes, ['updating']);
  b.why = ''; b.owes = 2; b.begin(); assert.strictEqual(b.starts, 1);
  b.up(); assert.deepStrictEqual(b.ups, [true], 'told that it came up after all');
});
test('while one session waits, a second one does not look at the file itself (that blocks HQ while the virus scanner reads it)', () => {
  const b = bench({ why: 'updating' }), two = { proc: null }, started = [];
  const w = W.createStartWatch({ log: () => {}, R: (id) => (id === 't' ? b.r : two), alive: () => true, notStartable: () => { b.looks = (b.looks || 0) + 1; return b.why; }, lookAgain: (cb) => cb(b.why), start: (t) => { if (!w.hold(t)) started.push(t.id); }, end: () => {}, owes: () => 1, asking: () => false, shows: () => false, mayAsk: () => true,
    waiting: () => {}, failed: () => {}, cameUp: () => {}, timers: { setTimeout: (f) => { (b.later = b.later || []).push(f); } }, now: () => 1 });
  w.hold({ id: 't', name: 'One' }); b.why = ''; assert.strictEqual(w.hold({ id: 'u', name: 'Two' }), true); assert.strictEqual(b.looks, 1);
  for (let i = 0; i < 6; i++) { const l = b.later; b.later = []; l.forEach((f) => f()); }
  assert.deepStrictEqual(started, ['t', 'u'], 'they do not hold each other up');
  assert.strictEqual(w.hold({ id: 't', name: 'One' }), false, 'nobody waits any more: looked at again'); assert.strictEqual(b.looks, 2);
});
test('a waiting start is dropped when the tab is closed or HQ quits', () => {
  const b = bench({ why: 'updating' });
  b.begin(); b.open = false; b.why = ''; b.pass(5);
  assert.strictEqual(b.starts, 0);
  b.open = true; b.begin(); assert.strictEqual(b.starts, 1, 'reopened: starts at once');
});
test('no process began: started once more, also without a message; then the Team Lead is told once', () => {
  const b = bench({ owes: 0 });
  b.begin(); assert.strictEqual(b.exit(216, false), true); b.pass(4); assert.strictEqual(b.starts, 2);
  b.owes = 1; assert.strictEqual(b.exit(216, false), false); b.pass(60);
  assert.strictEqual(b.starts, 2); assert.strictEqual(b.notes.length, 1); assert.match(b.notes[0], /error 216: the file is not a program/);
  b.begin(); b.exit(216, false); b.pass(4); b.exit(216, false); assert.strictEqual(b.notes.length, 1, 'a click tells nothing new');
  b.owes = 2; b.begin(); b.exit(216, false); b.pass(4); b.exit(216, false); assert.strictEqual(b.notes.length, 2, 'another message does');
});
test('Claude ends before it reported: again only when something waits for it', () => {
  const a = bench(); a.begin(); assert.strictEqual(a.exit(3), true); a.pass(4); a.up(); assert.deepStrictEqual([a.starts, a.notes], [2, []]);
  const c = bench({ owes: 0 }); c.begin(); assert.strictEqual(c.exit(3), false); c.pass(60); assert.strictEqual(c.starts, 1);
});
test('no report after 20 seconds: ended and started once more, then told and left running', () => {
  const b = bench();
  b.begin(); b.pass(19); assert.strictEqual(b.starts, 1);
  b.pass(2); assert.deepStrictEqual([b.starts, b.ended], [2, 1]);
  b.pass(18); assert.deepStrictEqual(b.notes, []);
  b.pass(60); assert.deepStrictEqual([b.starts, b.ended, b.notes.length], [2, 1, 1]);
  assert.strictEqual(b.exit(1), false, 'no third start when it ends later');
});
test('anything on its screen may be a question: never ended, it waits for the manager', () => {
  const b = bench(); b.shown = true;
  b.begin(); b.pass(19); assert.strictEqual(b.waits, 0);
  b.pass(100); assert.deepStrictEqual([b.starts, b.ended, b.waits, b.notes], [1, 0, 1, []]);
  assert.strictEqual(b.exit(0), false, 'ended there: not started again'); b.pass(60); assert.strictEqual(b.starts, 1);
  assert.strictEqual(b.notes.length, 1); assert.match(b.notes[0], /ended at what it asked or showed at its start/);
  const c = bench(); c.shown = c.prints = true; c.begin(); c.pass(58); assert.strictEqual(c.waits, 0); c.pass(5); assert.deepStrictEqual([c.ended, c.waits], [0, 1]);
  const d = bench(); d.shown = d.box = true; d.begin(); d.pass(30); assert.deepStrictEqual([d.starts, d.ended, d.waits, d.notes.length], [1, 0, 0, 1], 'its input box is there: no question, but told');
});
test('a session the manager ended at its question, or after typing in it, is not started again', () => {
  for (const set of [(b) => { b.asks = true; b.pass(2); b.asks = false; }, (b) => { b.r.lastManagerInput = b.now + 1; }]) {
    const b = bench(); b.begin(); set(b); assert.strictEqual(b.exit(0), false); b.pass(60);
    assert.deepStrictEqual([b.starts, b.notes.length], [1, 1]);
  }
  const b = bench(); b.begin(); b.asks = true; b.pass(2); b.exit(0); b.asks = false; b.begin(); assert.strictEqual(b.exit(3), true, 'the next start counts anew');
});
test('the Team Lead is always tried twice, also when nothing waits for it', () => {
  const b = bench({ owes: 0 }); b.tab.role = 'lead';
  b.begin(); assert.strictEqual(b.exit(1), true); b.pass(4); assert.strictEqual(b.exit(1), false); b.pass(60);
  assert.strictEqual(b.starts, 2); assert.match(b.failed, /exit code 1/);
});
test('one that still prints is never ended; after a minute the Team Lead is told', () => {
  const b = bench(); b.prints = true;
  b.begin(); b.pass(58); assert.deepStrictEqual([b.starts, b.ended, b.notes.length], [1, 0, 0]);
  b.pass(60); assert.deepStrictEqual([b.starts, b.ended, b.notes.length], [1, 0, 1]);
  b.up(); assert.deepStrictEqual(b.ups, [true]);
});
test('left alone: a question on its screen, nothing waiting for it, a session that is up', () => {
  for (const set of [(b) => { b.asks = true; }, (b) => { b.owes = 0; }, (b) => b.up()]) {
    const b = bench(); b.begin(); set(b); b.pass(100);
    assert.deepStrictEqual([b.starts, b.ended, b.notes], [1, 0, []]);
  }
});
test('after keys of the manager or an answered question it is never ended, but told when it does not report', () => {
  const a = bench(); a.begin(); a.r.lastManagerInput = a.now + 1; a.pass(19); assert.strictEqual(a.notes.length, 0); a.pass(60);
  assert.deepStrictEqual([a.starts, a.ended, a.notes.length], [1, 0, 1]);
  const b = bench(); b.begin(); b.asks = true; b.pass(60); b.r.startOut = 'trust?'; assert.strictEqual(b.w.answered(b.r), true); b.asks = false;
  assert.strictEqual(b.r.startOut, ''); b.pass(19); assert.strictEqual(b.notes.length, 0, 'the 20 seconds begin again');
  b.pass(5); assert.deepStrictEqual([b.starts, b.ended, b.notes.length], [1, 0, 1]);
  const d = bench(); d.begin(); assert.strictEqual(d.w.answered(d.r), false, 'nothing on its screen: no answer');
  const c = bench(); c.shown = true; c.begin(); c.pass(30); assert.strictEqual(c.w.answered(c.r), false, 'nothing was asked: it still waits for the manager');
  c.asks = true; assert.strictEqual(c.w.answered(c.r), false);
});
test('a PC that slept does not count as time without a report', () => {
  const b = bench(); b.begin(); b.pass(5); b.now += 3600e3; b.pass(10);
  assert.strictEqual(b.starts, 1);
});
test('a session that was up and is started again later has two tries again', () => {
  const b = bench(); b.begin(); b.exit(1); b.pass(4); b.up(); b.exit(0); b.begin();
  assert.strictEqual(b.exit(216, false), true);
});

test('what npm leaves at claude.exe during an update is not a program', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-bin-')), file = path.join(dir, 'claude.exe');
  for (const why of [bin.notStartable, bin.notStartableSoon]) {
    fs.rmSync(file, { force: true }); assert.match(await why({ file }), /gone for a moment/);
    fs.writeFileSync(file, 'echo "Error: claude native binary not installed." >&2\n'); assert.match(await why({ file }), /not there yet/);
    fs.writeFileSync(file, ''); assert.match(await why({ file }), /not there yet/);
    assert.strictEqual(await why({ file: process.execPath, pre: [] }), '');
    assert.match(await why({ file: process.execPath, pre: [path.join(dir, 'cli.js')] }), /gone for a moment/);
    assert.match(await why({ file: null }), /not found/);
  }
});

// ------------------------------------------------------------ main.js
const cardTalked = partOf('main.js', 'const cardTalked = ', {}, { end: ';\n', wrap: (s) => s.slice(s.indexOf('= ') + 2).replace(/;\s*$/, '') });
function start({ sessionId = 'old', hold = false, retry = true, pid = 7, role = 'worker', resume = true, talked, card } = {}) {
  const tab = { id: 't', name: 'One', cwd: __dirname, role, sessionId, initialTask: 'the task', talked }, r = { queue: [] }, seen = { live: [], spawns: 0 };
  const fake = { pid, onData() {}, onExit(f) { seen.exit = f; }, write() {} };
  const no = () => {};
  const base = { fs, path, crypto: { randomUUID: () => 'new' }, R: () => r, endingSessions: false, ending: new Map(), lastSize: { cols: 80, rows: 24 }, CLAUDE: { file: 'x', pre: [] }, SESS_DIR: os.tmpdir(), TAB_ENV_DROP: [], TRACE: null,
    writeSessionFiles: () => ({ mcpPath: 'm', setPath: 's' }), transcripts: { find: () => (resume ? 'f' : null) }, roles: { sessionArgs: () => [] }, remotes: { args: () => [], spawned: no, exited: no }, runConfig: () => ({}), runTag: () => '',
    lessons: { compose: () => ({ text: '', held: [] }) }, lessonMemory: { begins: no }, prompts: { system: () => '', brief: (t) => 'BRIEF ' + t.initialTask }, idleNote: { started: no }, stepGate: { started: no }, typeLock: { output: no }, state: { board: { t: card } }, cardTalked, log: no, save: no,
    emit: (_i, s) => { seen.said = (seen.said || '') + s; }, setLive: (_t, l) => seen.live.push(l), createScreen: () => ({}), pty: { spawn: (_f, a) => { seen.spawns++; seen.args = a; return fake; } }, tabById: () => tab, setTimeout: no, hasTalked: (t) => { t.talked = t.sessionId; }, leadFileGone: () => { seen.gone = true; },
    resolveLessonFolder: no, worktree: { known: () => __dirname }, START_PROMPT_RX: /x/, termText: String, colourCheck: no,
    startWatch: { hold: () => hold, spawned: () => { seen.watched = true; }, exited: (_t, code, began) => { seen.ended = [code, began]; return retry; } } };
  fs.mkdirSync(path.join(os.tmpdir(), 't'), { recursive: true });
  const f = partOf('main.js', 'function startPty(', base); base.startPty = f; f(tab);
  return { tab, r, seen };
}
test('main: no start while Claude Code is being updated', () => { assert.strictEqual(start({ hold: true }).seen.spawns, 0); });
test('main: a start is watched, and a new worker\'s task stays until Claude is up', () => {
  const { tab, seen } = start({ resume: false });
  assert.ok(seen.watched); assert.strictEqual(tab.initialTask, 'the task'); assert.ok(seen.args.includes('BRIEF the task'));
  const up = partOf('main.js', 'function startedUp(', { save: () => {}, tellLead: (m) => { seen.note = m; } });
  up(tab, true); assert.strictEqual(tab.initialTask, undefined); assert.match(seen.note, /"One" has come up now/);
});
test('main: when Windows made no process, the conversation is kept and the start goes to the watch', () => {
  const a = start({ role: 'lead', pid: 0 }); a.seen.exit({ exitCode: 216 });
  assert.deepStrictEqual([a.tab.sessionId, a.seen.ended, a.seen.live.at(-1)], ['old', [216, false], 'starting']);
  const b = start({ pid: 0, retry: false }); b.seen.exit({ exitCode: 216 });
  assert.strictEqual(b.seen.live.at(-1), 'exited'); assert.doesNotMatch(b.seen.said || '', /Claude exited/);
});
test('main: the Team Lead never gets a new conversation by itself; a worker only when the old one is gone', () => {
  const go = (role, said) => { const a = start({ role }); if (said) a.r.startOut = said; a.seen.exit({ exitCode: 1 }); return [a.tab.sessionId, a.seen.ended]; };
  assert.deepStrictEqual(go('lead'), ['old', [1, true]]);
  assert.deepStrictEqual(go('lead', 'No conversation found'), ['old', [1, true]]);
  assert.deepStrictEqual(go('worker'), ['old', [1, true]]);
  assert.deepStrictEqual(go('worker', 'No conversation found'), ['new', undefined]);
});
test('main: the Team Lead is not started when the file of its conversation is gone; a new one without a file is', () => {
  const go = (o) => { const a = start(o); return [a.seen.spawns, !!a.seen.gone, a.tab.talked]; };
  assert.deepStrictEqual(go({ role: 'lead' }), [1, false, 'old'], 'the file is there: remembered');
  assert.deepStrictEqual(go({ role: 'lead', resume: false, talked: 'old' }), [0, true, 'old']);
  assert.deepStrictEqual(go({ role: 'lead', resume: false, talked: 'another' }), [1, false, 'another']);
  assert.deepStrictEqual(go({ role: 'lead', resume: false }), [1, false, undefined]);
  assert.deepStrictEqual(go({ resume: false, talked: 'old' }), [1, false, 'old'], 'a worker as before');
  // the first start after an update from a version that kept no mark: the card tells
  for (const card of [{ status: 'working', summary: '' }, { status: 'idle', summary: 'Three projects' }]) assert.deepStrictEqual(go({ role: 'lead', resume: false, card }), [0, true, undefined]);
  assert.deepStrictEqual(go({ role: 'lead', resume: false, card: { status: 'idle', summary: '' } }), [1, false, undefined], 'a new conversation\'s card');
  const r = {}, out = [], base = { R: () => r, log: () => {}, setLive: (_t, l) => out.push(l), emit: (_i, s) => out.push(s), notify: () => out.push('note') };
  const gone = partOf('main.js', 'function leadFileGone(', base), t = { id: 'l', name: 'Team Lead', sessionId: 'old' };
  gone(t); assert.deepStrictEqual([out[0], out.length, out[2]], ['exited', 3, 'note']); assert.match(out[1], /old\.jsonl/);
  gone(t); assert.strictEqual(out.length, 4, 'HQ trying again says nothing new');
  r.enterAt = Date.now(); gone(t); assert.strictEqual(out.length, 6, 'Enter gets the answer again');
  const tab = { role: 'lead', sessionId: 'x' }, saved = []; const talk = partOf('main.js', 'function hasTalked(', { save: () => saved.push(1) }, { end: '\n' }); talk(tab); talk(tab); assert.deepStrictEqual([tab.talked, saved.length], ['x', 1]);
  const ctx = partOf('main.js', 'function updateContext(', { R: () => ({}), transcripts: { lastContext: (id) => (id === 'x' ? 5 : null) }, changed: () => {}, hasTalked: (y) => saved.push(y.sessionId) });
  ctx({ role: 'lead', sessionId: 'x' }, true); ctx({ role: 'lead', sessionId: 'new' }, true); assert.deepStrictEqual(saved, [1, 'x']);
});
test('main: a key in a start that hangs does not make it look at work', () => {
  const r = { proc: { write: () => {} }, live: 'needs_approval' }, set = []; let yes = false;
  const key = partOf('main.js', 'function managerKeys(', { R: () => r, startPty: () => {}, notices: { answered: () => {} }, notTyping: () => false, typing: { hold: () => false }, remotes: { hold: () => false }, setLive: (_t, l) => set.push(l), startWatch: { answered: () => yes } });
  key({ id: 't' }, '\r'); assert.deepStrictEqual([set, r.ready], [[], undefined]);
  yes = true; key({ id: 't' }, 'a'); assert.deepStrictEqual(set, []); key({ id: 't' }, '\r'); assert.deepStrictEqual([set, r.ready], [['starting'], undefined]);
  r.startUp = true; key({ id: 't' }, '\r'); assert.deepStrictEqual([set, r.ready], [['starting', 'working'], true]);
});
// the real watch settings of main.js on a real headless screen
test('main: what counts as a question, and what the Team Lead is told', async () => {
  const { createScreen, inputText } = require('../src/screen'), { readPrompt } = require('../src/prompt-watch');
  const r = { live: 'starting', startOut: '' }, set = [];
  const o = partOf('main.js', 'const startWatch = createStartWatch(', { createStartWatch: (x) => x, log: () => {}, R: () => r, startOwes: () => 1, startFailed: () => {}, startedUp: () => {}, readPrompt, inputText, termText: String, START_PROMPT_RX: /trust this folder/, setLive: (_t, l) => set.push(l) }, { end: '\n});', wrap: (s) => s.replace('const startWatch = ', '').replace(/;$/, '') });
  const see = async (text) => { r.screen = createScreen(100, 20); r.screen.write(text); await r.screen.settle(); return [o.asking(r), o.shows(r)]; };
  assert.deepStrictEqual(await see(''), [false, false]);
  assert.deepStrictEqual(await see('\x1b[2J\x1b[H\x1b[?25l'), [false, false], 'only escape codes: nothing is to be seen');
  assert.deepStrictEqual(await see(' Choose the text style\r\n\r\n ❯ 1. Dark mode\r\n   2. Light mode\r\n'), [true, true]);
  assert.deepStrictEqual(await see('Paste code here >'), [false, true]);
  assert.strictEqual(o.mayAsk({ id: 't' }), true); assert.deepStrictEqual([set.at(-1), r.startMayAsk], ['needs_approval', true]);
  const rule = '─'.repeat(80); await see(`● Done.\r\n\r\n${rule}\r\n❯ \r\n${rule}\r\n\x1b[4;3H`); assert.strictEqual(o.mayAsk({ id: 't' }), false);
  const why = partOf('main.js', 'function waitReason(', { planLimit: { holds: () => false }, R: () => r, prompting: new Map([['t', {}]]) }); r.proc = {}; r.live = 'starting';
  assert.match(why({ id: 't' }, true), /only the manager can answer/); assert.strictEqual(why({ id: 'u' }, true), 'the session is starting');
  const waits = partOf('main.js', 'function startWaits(', { R: () => r, startOwes: () => 1, START_WAY_OUT: 'WAY OUT' });
  assert.match(waits({ id: 't' }), /once it is up\. Don't send it again\. WAY OUT/); r.startMayAsk = false; assert.match(waits({ id: 't' }), /once that is answered\. Don't send it again\.$/);
  assert.match(waits({ id: 't' }), /a message\) is not delivered yet/); r.startUp = true; assert.strictEqual(waits({ id: 't' }), '');
});
test('main: SessionStart and the first hq call both say that it is up', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(s, /case 'SessionStart':\n\s+if \(r\.proc\) startWatch\.up\(tab\);/);
  assert.match(s, /case 'tools\/list': \{\n[^\n]+\n\s+if \(r\.proc\) startWatch\.up\(tab\);/);
  assert.match(s, /setInterval\(\(\) => \{ for \(const t of state\.tabs\.slice\(\)\) if \(rt\.has\(t\.id\)\) startWatch\.tick\(t\); \}, START_TICK_MS\)/);
});
test('main: the note names the session and says that nothing was delivered; send_to_session does not claim success', async () => {
  const lead = { id: 'l', name: 'Team Lead', role: 'lead' }, t = { id: 't', name: 'One', cwd: 'D:\\x' }, r = { live: 'paused', queue: [] }, notes = [];
  const base = { R: () => r, rt: new Map([['t', r]]), emit: () => {}, setLive: (_t, l) => { r.live = l; }, waitingHint: () => {}, tellLead: (m) => notes.push(m), notify: (...a) => notes.push('to the manager: ' + a[0]), startOwes: () => 1, START_WAY_OUT: 'WAY OUT', prompting: new Map() };
  const fail = partOf('main.js', 'function startFailed(', base);
  fail(t, 'it hung', true); assert.match(notes[0], /"One" did not come up: it hung\. The message for it was not delivered/); assert.strictEqual(r.live, 'exited');
  fail(t, 'it hung', false); assert.strictEqual(notes.length, 1); assert.match(notes[0], /any short message/);
  r.proc = {}; fail(t, 'it hung', true); assert.match(notes.pop(), /Its Claude still runs\. WAY OUT/); r.proc = null;
  fail(lead, 'it hung', false); assert.match(notes[1], /^to the manager: The Team Lead did not start/);
  let after = () => {};
  const call = partOf('main.js', 'async function callTool(', { ...base, isLead: () => true, findSessionStrict: () => t, canType: () => false, liveLabel: (l) => l, sendText: () => after(), steps: { way: () => '' }, log: () => {}, keys: {}, state: { tabs: [] }, pending: () => [], planLimit: { holds: () => false } });
  const say = (f) => { r.live = 'paused'; r.startFailed = ''; r.startWait = null; r.proc = null; after = f; return call(lead, 'send_to_session', { session: 'One', message: 'x' }); };
  assert.match(await say(() => { r.proc = {}; r.live = 'starting'; }), /^Not delivered yet: One was paused\. It is being started now/);
  assert.match(await say(() => { r.startWait = { why: 'updating' }; r.live = 'starting'; }), /^Not delivered yet: One was paused\. updating; it starts right after/);
  for (const k of ['startTold', 'startMayAsk']) { assert.match(await say(() => { r.proc = {}; r[k] = true; }), /^Not delivered yet: One was started and has not reported since\. .*does not start it again by itself\. WAY OUT$/); r[k] = false; }
  base.prompting.set('t', {}); assert.match(await say(() => { r.proc = {}; }), /asks something at its start that only the manager can answer/);
  assert.match(await say(() => { r.live = 'exited'; }), /^NOT DELIVERED: One could not be started \(its folder was not found: D:\\x\)/);
});
// "Switch back to the previous conversation", then the start that follows it
function switchBack({ entry, there = [], times = 1, talked = 'now', card = { status: 'working', summary: 'x' } }) {
  const t = { id: 't', name: 'Team Lead', role: 'lead', sessionId: 'now', talked }, r = {}, no = () => {}, state = { prevLeadSessions: [entry], board: { t: card } };
  const transcripts = { find: (id) => (there.includes(id) ? 'f' : null) }, base = { state, transcripts, cardTalked, crypto: { randomUUID: () => 'new' }, leadTab: () => t, killPty: no, R: () => r, capPrevLeads: no, freshCard: () => ({ status: 'idle', summary: '' }), log: no, changed: no, win: null };
  base.leadEntry = partOf('main.js', 'const leadEntry = ', base, { end: ';\n', wrap: (s) => s.slice(s.indexOf('= ') + 2).replace(/;\s*$/, '') });
  const f = partOf('main.js', 'function newLeadConversation(', base);
  for (let i = 0; i < times; i++) { f(true); if (times > 1) there = []; } // the files go away after the first switch
  const a = start({ role: 'lead', resume: there.includes(t.sessionId), talked: t.talked, card: state.board.t, sessionId: t.sessionId });
  return [t.sessionId, a.seen.spawns, !!a.seen.gone];
}
test('main: "Switch back" to a conversation whose file is gone starts nothing; one that never began does', () => {
  assert.deepStrictEqual(switchBack({ entry: { sessionId: 'old', talked: true } }), ['old', 0, true]);
  assert.deepStrictEqual(switchBack({ entry: { sessionId: 'old', talked: true }, there: ['old'] }), ['old', 1, false]);
  assert.deepStrictEqual(switchBack({ entry: { sessionId: 'old', talked: false, card: { status: 'idle' } } }), ['old', 1, false]);
  assert.deepStrictEqual(switchBack({ entry: { sessionId: 'old', card: { status: 'done' } } }), ['old', 0, true], 'kept by an older version: its card tells');
  assert.deepStrictEqual(switchBack({ entry: { sessionId: 'old', card: { status: 'idle' } } }), ['old', 1, false]);
  assert.deepStrictEqual(switchBack({ entry: { sessionId: 'old', talked: true }, times: 2 }), ['now', 0, true], 'and back again: the mark went with it');
  const begun = { entry: { sessionId: 'old' }, times: 2, talked: 'an earlier one', card: { status: 'idle' } }; // begun since its last start: only its file tells
  assert.deepStrictEqual(switchBack({ ...begun, there: ['now'] }), ['now', 0, true]);
  assert.deepStrictEqual(switchBack(begun), ['now', 1, false]);
});
