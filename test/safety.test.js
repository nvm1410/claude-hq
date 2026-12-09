// Tests for the 0.11.0 safety helpers and for loading damaged files. Made-up data in temp folders only.
// Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanCtl, cleanLine } = require('../src/safe-text');
const { atomicWrite, loadJson } = require('../src/fsutil');
const { tabToken, authOk, isUuid, transcriptOk } = require('../src/hq-auth');
const { openAction } = require('../src/open-path');
const { findClaude, fromShim } = require('../src/claude-bin');
const { createLessons } = require('../src/lessons');
const { createNotes } = require('../src/notes');

const tmp = (p = 'hq-safety-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const ESC = '\u001b';

// ---------------------------------------------------------------- control characters
test('cleanCtl drops ESC and every C0/C1 control except newline and tab', () => {
  const evil = `done${ESC}[201~!rm -rf x\r${ESC}[Z\u0003\u0090\u009b2J\u007f`;
  const c = cleanCtl(evil);
  assert.ok(!/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/.test(c), JSON.stringify(c));
  assert.strictEqual(c, 'done[201~!rm -rf x\n[Z2J');
  assert.strictEqual(cleanCtl('a\r\nb\rc\td'), 'a\nb\nc\td');
  const intl = 'café € Tiếng Việt 🙂 日本語';
  assert.strictEqual(cleanCtl(intl), intl);
  assert.strictEqual(cleanLine('one\ntwo\tthree'), 'one two three');
});

test('a message typed into a session can never end the bracketed paste early', () => {
  const { pasteOf } = require('../src/typing');
  const p = pasteOf(`headline ${ESC}[201~ then keys`);
  assert.strictEqual(p.split(ESC).length - 1, 2, 'only the two markers HQ adds');
  assert.ok(p.startsWith(`${ESC}[200~`) && p.endsWith(`${ESC}[201~`));
});

// ---------------------------------------------------------------- typing queue
function fakeTimers() {
  const q = [];
  return { setTimeout: (f, ms) => { q.push({ f, ms }); return q.length; }, clearTimeout: () => {}, run: () => { while (q.length) q.shift().f(); }, step: () => { const x = q.shift(); if (x) x.f(); return !!x; } };
}
const fakeProc = () => { const out = []; return { out, write: (s) => out.push(s) }; };

test('typing: only while idle, one at a time, in order, Enter only after a re-check', () => {
  const T = fakeTimers();
  const { createTyping } = require('../src/typing');
  const ty = createTyping({ timers: T });
  const proc = fakeProc();
  const r = { proc, ready: true, live: 'working', queue: ['a', 'b', 'c'] };
  assert.strictEqual(ty.flush(r), false, 'never while working');
  r.live = 'waiting';
  assert.strictEqual(ty.flush(r), true);
  T.step(); // paste a
  T.step(); // Enter
  // a permission prompt comes up during b's paste -> Enter is held, c stays queued
  T.step(); // paste b
  r.live = 'needs_approval'; r.permSeq = 1;
  T.step(); // Enter check: refused
  assert.deepStrictEqual(proc.out.map((s) => s.replace(/\u001b\[20[01]~/g, '')), ['a', '\r', 'b']);
  assert.ok(r.enterOwed);
  assert.deepStrictEqual(r.queue, ['c']);
  // nothing is typed while that Enter is owed
  assert.strictEqual(ty.canType(r), false);
  // back to idle: the held Enter goes first, then c
  r.live = 'waiting';
  ty.flush(r); T.run();
  assert.deepStrictEqual(proc.out.map((s) => s.replace(/\u001b\[20[01]~/g, '')), ['a', '\r', 'b', '\r', 'c', '\r']);
  assert.deepStrictEqual(r.queue, []);
});

test('typing: a held Enter is left to the manager if they typed meanwhile; a restart keeps the message', () => {
  const T = fakeTimers();
  const { createTyping } = require('../src/typing');
  const ty = createTyping({ timers: T });
  const proc = fakeProc();
  const r = { proc, ready: true, live: 'waiting', queue: ['x'] };
  ty.flush(r); T.step(); r.live = 'working'; T.step();
  assert.ok(r.enterOwed);
  r.lastManagerInput = Date.now() + 1; r.live = 'waiting';
  ty.flush(r); T.run();
  assert.deepStrictEqual(proc.out.filter((s) => s === '\r'), [], 'no Enter pressed for HQ');
  // the session stops between paste and Enter: the message goes back to the front
  const p2 = fakeProc();
  const r2 = { proc: p2, ready: true, live: 'waiting', queue: ['m1', 'm2'] };
  ty.flush(r2); T.step(); r2.proc = null; T.step();
  assert.deepStrictEqual(r2.queue, ['m1', 'm2']);
});

test('typing: a quiet "working" session with a message waiting counts as idle (Esc sends no Stop)', () => {
  const { quietIdle, QUIET_MS } = require('../src/typing');
  const now = 1_000_000;
  const r = { proc: {}, ready: true, live: 'working', queue: ['m'], lastOut: now - QUIET_MS, lastHookAt: now - QUIET_MS };
  assert.ok(quietIdle(r, now));
  assert.ok(!quietIdle({ ...r, lastOut: now - 2000 }, now), 'still printing: working');
  assert.ok(!quietIdle({ ...r, lastHookAt: now - 2000 }, now), 'a recent hook: wait');
  assert.ok(!quietIdle({ ...r, queue: [] }, now), 'nothing waiting: leave the state alone');
  assert.ok(!quietIdle({ ...r, live: 'needs_approval' }, now), 'a prompt is never taken as idle');
});

// ---------------------------------------------------------------- per-tab tokens and hook values
test('each tab has its own token, accepted only on its own URL', () => {
  const secret = 'made-up-secret-0123456789';
  const a = tabToken(secret, 'aaaa1111'), b = tabToken(secret, 'bbbb2222');
  assert.notStrictEqual(a, b);
  assert.ok(authOk('Bearer ' + a, secret, 'aaaa1111'));
  assert.ok(!authOk('Bearer ' + a, secret, 'bbbb2222'), 'my token on another tab\'s path is refused');
  assert.ok(!authOk('Bearer ' + secret, secret, 'aaaa1111'), 'the old shared secret no longer works');
  assert.ok(!authOk(undefined, secret, 'aaaa1111'));
  assert.ok(!authOk('Bearer ' + a + 'x', secret, 'aaaa1111'));
});

test('session ids must be UUIDs; transcripts must be under the projects folder', () => {
  assert.ok(isUuid('0f8fad5b-d9cb-469f-a165-70867728950e'));
  assert.ok(!isUuid('0f8fad5b-d9cb-469f-a165-70867728950e --dangerously-skip-permissions'));
  assert.ok(!isUuid('../../x'));
  const base = path.join(os.tmpdir(), 'fake-claude', 'projects');
  assert.ok(transcriptOk(path.join(base, 'D--Code-x', 'abc.jsonl'), base));
  assert.ok(transcriptOk(path.join(base, 'D--Code-x', 'abc.jsonl').toUpperCase().replace('.JSONL', '.jsonl'), base), 'case-insensitive');
  assert.ok(!transcriptOk(path.join(base, '..', 'secrets.jsonl'), base));
  assert.ok(!transcriptOk(base + '-evil' + path.sep + 'a.jsonl', base), 'separator boundary');
  assert.ok(!transcriptOk(path.join(base, 'x', 'notes.txt'), base));
  assert.ok(!transcriptOk('relative/a.jsonl', base));
});

// ---------------------------------------------------------------- opening paths
test('open:path opens folders and harmless kinds only; everything else is revealed', () => {
  for (const f of ['notes.md', 'a.txt', 'shot.PNG', 'doc.pdf', 'rec.mp4', 'data.json']) assert.strictEqual(openAction('C:\\x\\' + f, false), 'open', f);
  for (const f of ['setup.exe', 'run.cmd', 'x.ps1', 'a.js', 'help.chm', 'c.msc', 'p.pif', 'x.scf', 'app.appref-ms', 's.settingcontent-ms', 'disk.iso', 'v.vhd', 'm.docm', 'page.html', 'pic.svg', 'noext', 'a.exe.', 'b.txt ', 'c.txt:ads'])
    assert.strictEqual(openAction('C:\\x\\' + f, false), 'reveal', f);
  assert.strictEqual(openAction('C:\\x\\folder.exe', true), 'open', 'a folder opens in Explorer whatever its name');
});

// ---------------------------------------------------------------- finding claude
test('claude is found directly, from PATH, or through an npm shim; never through cmd.exe', () => {
  const dir = tmp('hq-claude-');
  const empty = { APPDATA: path.join(dir, 'none'), LOCALAPPDATA: path.join(dir, 'none'), PATH: '' };
  let r = findClaude(empty, path.join(dir, 'home'));
  assert.strictEqual(r.file, null); assert.match(r.error, /not found/);
  // an npm shim that starts claude.exe
  const npm = path.join(dir, 'npm');
  const exe = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.writeFileSync(exe, '');
  fs.writeFileSync(path.join(npm, 'claude.cmd'), '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
  r = findClaude({ ...empty, PATH: npm }, path.join(dir, 'home'));
  assert.strictEqual(r.file, exe); assert.deepStrictEqual(r.pre, []);
  // an older shim that runs node + cli.js
  const old = path.join(dir, 'old');
  const js = path.join(old, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  fs.mkdirSync(path.dirname(js), { recursive: true }); fs.writeFileSync(js, ''); fs.writeFileSync(path.join(old, 'node.exe'), '');
  fs.writeFileSync(path.join(old, 'claude.cmd'), '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n)\r\n');
  r = fromShim(path.join(old, 'claude.cmd'), { PATH: '' });
  assert.strictEqual(r.file, path.join(old, 'node.exe')); assert.deepStrictEqual(r.pre, [js]);
  // a shim it cannot read: a clear error, no cmd.exe
  const odd = path.join(dir, 'odd'); fs.mkdirSync(odd);
  fs.writeFileSync(path.join(odd, 'claude.cmd'), '@echo off\r\nsomething-else %*\r\n');
  r = findClaude({ ...empty, PATH: odd }, path.join(dir, 'home'));
  assert.strictEqual(r.file, null); assert.match(r.error, /never starts claude through cmd\.exe/);
  // a real claude.exe on PATH wins over a shim
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'claude.exe'), '');
  r = findClaude({ ...empty, PATH: `${odd};${bin}` }, path.join(dir, 'home'));
  assert.strictEqual(r.file, path.join(bin, 'claude.exe'));
});

// ---------------------------------------------------------------- safe writes and damaged files
test('atomicWrite replaces a file whole; loadJson tells missing, ok, damaged and wrong shape apart', () => {
  const dir = tmp();
  const f = path.join(dir, 'x.json');
  assert.strictEqual(loadJson(f).status, 'missing');
  atomicWrite(f, JSON.stringify({ a: 1 }));
  assert.ok(!fs.existsSync(f + '.tmp'));
  assert.deepStrictEqual(loadJson(f).data, { a: 1 });
  fs.writeFileSync(f, '\uFEFF{"b":2}');
  assert.deepStrictEqual(loadJson(f).data, { b: 2 }, 'a BOM is fine');
  fs.writeFileSync(f, '{"b":');
  const logs = [];
  const r = loadJson(f, { log: (...a) => logs.push(a.join(' ')) });
  assert.strictEqual(r.status, 'damaged'); assert.ok(r.bad && fs.existsSync(r.bad));
  assert.strictEqual(fs.readFileSync(r.bad, 'utf8'), '{"b":');
  assert.ok(logs.some((l) => /damaged/.test(l)));
  for (const shape of ['null', '[]', '"text"', '']) { fs.writeFileSync(f, shape); assert.strictEqual(loadJson(f).status, 'damaged', shape); }
});

test('loadJson: a file that cannot be read is "unreadable", never damaged (so it is not replaced)', { skip: process.platform !== 'win32' }, () => {
  const dir = tmp();
  const f = path.join(dir, 'locked.json');
  fs.mkdirSync(f); // reading a folder fails like a locked file does (EISDIR); nothing is set aside
  const r = loadJson(f);
  assert.strictEqual(r.status, 'unreadable');
  assert.strictEqual(fs.readdirSync(dir).length, 1);
});

test('a damaged lessons.json is kept aside and logged, not silently replaced', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'lessons.json'), '{"lessons": [ {"id": "La", "text": "half');
  const logs = [];
  const L = createLessons(dir, (...a) => logs.push(a.join(' ')));
  assert.strictEqual(L.snapshot().length, 0);
  const bad = fs.readdirSync(dir).filter((f) => f.startsWith('lessons.json.bad-'));
  assert.strictEqual(bad.length, 1);
  assert.ok(logs.some((l) => /damaged/.test(l)));
  // a fresh file was written at once: the next start sets nothing aside again
  createLessons(dir, () => {});
  assert.strictEqual(fs.readdirSync(dir).filter((f) => f.startsWith('lessons.json.bad-')).length, 1);
});

test('an unreadable lessons.json is never written over', { skip: process.platform !== 'win32' }, () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'lessons.json'));
  const L = createLessons(dir, () => {});
  assert.throws(() => L.propose({ title: 'T', text: 'Do the thing.', scope: 'all' }), /could not be read/);
  assert.ok(fs.statSync(path.join(dir, 'lessons.json')).isDirectory());
});

test('lessons: control characters are stripped; an all-sessions lesson the lead approves gets "check"', () => {
  const dir = tmp();
  const L = createLessons(dir, () => {});
  const p = L.propose({ title: `T${ESC}[201~`, text: `Rule ${ESC}[201~!touch x\u0007 here.`, why: `why\u009b`, scope: 'all', source: 'self-review', from: `w${ESC}` }).lesson;
  assert.strictEqual(p.text, 'Rule [201~!touch x here.');
  assert.ok(!/[\u0000-\u001F\u007F-\u009F]/.test(p.title + p.why + p.from));
  L.decide(p.id, 'approve', 'Team Lead');
  assert.strictEqual(L.snapshot().find((l) => l.id === p.id).check, true);
  assert.ok(L.checked(p.id));
  assert.strictEqual(L.snapshot().find((l) => l.id === p.id).check, false);
  // the manager's own approval, and project lessons, get no badge
  const q = L.propose({ title: 'Q', text: 'Another rule.', scope: 'all', source: 'self-review' }).lesson;
  L.setStatus(q.id, 'approved', 'manager');
  assert.ok(!L.snapshot().find((l) => l.id === q.id).check);
  const r = L.propose({ title: 'R', text: 'Project rule.', scope: 'project', folder: dir, source: 'self-review' }).lesson;
  L.decide(r.id, 'approve', 'Team Lead');
  assert.ok(!L.snapshot().find((l) => l.id === r.id).check);
});

test('lessons approved by the lead before 0.11.0 get the "check" badge once', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'lessons.json'), JSON.stringify({ lessons: [
    { id: 'La1', title: 'A', text: 'Lead approved, all.', scope: 'all', status: 'approved', decidedBy: 'Team Lead' },
    { id: 'La2', title: 'B', text: 'Manager approved.', scope: 'all', status: 'approved', decidedBy: 'manager' },
  ] }));
  const L = createLessons(dir, () => {});
  assert.strictEqual(L.snapshot().find((l) => l.id === 'La1').check, true);
  assert.ok(!L.snapshot().find((l) => l.id === 'La2').check);
  L.checked('La1');
  const L2 = createLessons(dir, () => {});
  assert.strictEqual(L2.snapshot().find((l) => l.id === 'La1').check, false, 'not marked again on the next start');
});

// ---------------------------------------------------------------- notes
test('notes: a folder named x.md or a bad index entry does not stop loading', () => {
  const dir = tmp();
  const nd = path.join(dir, 'notes');
  fs.mkdirSync(path.join(nd, 'archive'), { recursive: true });
  fs.mkdirSync(path.join(nd, 'folder.md'));
  fs.writeFileSync(path.join(nd, 'Good.md'), 'hello');
  fs.writeFileSync(path.join(nd, 'index.json'), JSON.stringify({ order: ['n1', 'n2'], notes: { n1: null, n2: { title: 'Two' } } }));
  const logs = [];
  const N = createNotes(dir, (...a) => logs.push(a.join(' ')));
  const titles = N.snapshot().notes.map((n) => n.title);
  assert.ok(titles.includes('Good'));
  assert.ok(!titles.includes('folder'));
  assert.ok(logs.some((l) => /skipped/.test(l)), logs.join('\n'));
});

test('notes: a damaged index.json is kept aside and the notes come back from the files', () => {
  const dir = tmp();
  const nd = path.join(dir, 'notes');
  fs.mkdirSync(path.join(nd, 'archive'), { recursive: true });
  fs.writeFileSync(path.join(nd, 'Ideas.md'), '- one');
  fs.writeFileSync(path.join(nd, 'index.json'), '{ "order": [');
  const N = createNotes(dir, () => {});
  assert.ok(N.snapshot().notes.some((n) => n.title === 'Ideas' && n.text === '- one'));
  assert.strictEqual(fs.readdirSync(nd).filter((f) => f.startsWith('index.json.bad-')).length, 1);
});

test('notes: an unreadable note is read-only and its file is never written', { skip: process.platform !== 'win32' }, () => {
  const dir = tmp();
  const nd = path.join(dir, 'notes');
  fs.mkdirSync(path.join(nd, 'archive'), { recursive: true });
  fs.mkdirSync(path.join(nd, 'Locked.md')); // reading fails (EISDIR), like a file locked by a sync tool
  fs.writeFileSync(path.join(nd, 'index.json'), JSON.stringify({ order: ['n1'], notes: { n1: { title: 'Locked', file: 'Locked.md', archived: false } }, active: 'n1' }));
  const N = createNotes(dir, () => {});
  const n = N.snapshot().notes.find((x) => x.id === 'n1');
  assert.strictEqual(n.readOnly, true);
  assert.match(n.text, /could not read/);
  assert.strictEqual(N.setText('n1', 'typed over it'), false);
  N.flush();
  assert.ok(fs.statSync(path.join(nd, 'Locked.md')).isDirectory(), 'untouched');
  // the quick capture never appends to it either
  const id = N.inboxAppend('- captured');
  assert.notStrictEqual(id, 'n1');
});

test('notes: a failed save stays unsaved and is written once it can be', () => {
  const dir = tmp();
  const N = createNotes(dir, () => {});
  const id = N.create('Draft', 'v1');
  const file = path.join(dir, 'notes', 'Draft.md');
  N.setText(id, 'v2');
  // block the write: the temp file's name is taken by a folder
  fs.mkdirSync(file + '.tmp');
  N.flush();
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'v1', 'the write failed');
  fs.rmdirSync(file + '.tmp');
  N.flush(); // still dirty: written now
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'v2');
});
