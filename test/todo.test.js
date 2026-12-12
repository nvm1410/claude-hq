// The manager's to-do list (src/todos.js) and the prompts sessions wait at (src/prompt-watch.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTodos } = require('../src/todos');
const { readPrompt, waitingPrompt, promptLine } = require('../src/prompt-watch');
const SCREENS = require('./fixtures/prompt-screens.json');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hq-todo-'));

test('to-do: add, change, finish; kept across a restart; starts empty', () => {
  const dir = tmp(), t = createTodos(dir);
  assert.strictEqual(t.listText(), 'The manager\'s to-do list is empty.');
  const a = t.add({ text: ' Press\n Publish \x1b[31m', project: 'desk', session: { id: 'ab', name: 'W' } }, 'Team Lead');
  assert.ok(!/[\n\x1b]/.test(a.text));
  assert.throws(() => t.add({ text: '  ' }, 'x'), /Give text/);
  assert.throws(() => t.add({ text: 'press publish [31m' }, 'x'), /Already on the list/);
  t.update(a.id.toLowerCase(), { text: 'Press Publish now', session: null });
  const b = createTodos(dir);
  assert.deepStrictEqual(b.snapshot().map((x) => [x.text, x.project, x.session]), [['Press Publish now', 'desk', null]]);
  b.finish(a.id, 'Team Lead', { note: 'not needed' });
  assert.deepStrictEqual(b.snapshot(), []);
  assert.deepStrictEqual(b.untold(), [], 'the lead finished it: nothing to tell');
  assert.match(b.listText(true), /finished by Team Lead/);
  assert.throws(() => b.update('Tnope', { text: 'x' }), /No to-do item/);
});

test('to-do: a tick waits to be told, also across a restart; a tick taken back in time tells nothing', () => {
  const dir = tmp(), t = createTodos(dir);
  const a = t.add({ text: 'one' }, 'L'), b = t.add({ text: 'two' }, 'L');
  t.finish(a.id, 'manager', { told: false }); t.finish(b.id, 'manager', { told: false });
  assert.strictEqual(t.reopen(b.id), false, 'the lead was not told yet');
  const again = createTodos(dir);
  assert.deepStrictEqual(again.untold().map((x) => x.text), ['one']);
  again.markTold(again.untold());
  assert.deepStrictEqual(createTodos(dir).untold(), []);
  assert.strictEqual(again.reopen(a.id), true, 'told already: the lead must hear that it is open again');
});

test('to-do: a damaged file is kept aside', () => {
  const dir = tmp(); fs.writeFileSync(path.join(dir, 'todos.json'), '{"items": [');
  const t = createTodos(dir); t.add({ text: 'x' }, 'L');
  assert.ok(fs.readdirSync(dir).some((f) => /^todos\.json\.bad/.test(f)));
});

test('prompts: a question, a permission and the trust question, read from real screens', () => {
  assert.deepStrictEqual(readPrompt(SCREENS.question), { text: 'Ask · Colour\nWhich colour for the button?', options: ['1. Blue', '2. Green', '3. Type something else'] });
  const p = readPrompt(SCREENS.permission);
  assert.match(p.text, /^Create file\n.*hq-perm-test\.txt\n1 hello\nDo you want to create hq-perm-test\.txt\?$/);
  assert.deepStrictEqual(p.options.map((o) => o.slice(0, 6)), ['1. Yes', '2. Yes', '3. No']);
  const t = readPrompt(SCREENS.trust);
  assert.match(t.text, /^Accessing workspace:\nD:\\Temp\\new-folder-\d+\nQuick safety check/);
  assert.deepStrictEqual(t.options, ['No, exit', 'Yes, I trust this folder']);
});

test('prompts: a long one keeps its question', () => {
  const long = [RULE, ' Bash command', ...Array.from({ length: 30 }, (_, i) => `   line ${i} ${'x'.repeat(40)}`), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
  for (const rows of [long, long.slice(5)]) assert.match(readPrompt(rows).text, /Do you want to proceed\?$/);
  assert.ok(readPrompt(long).text.startsWith('Bash command') && readPrompt(long).text.length < 800);
});

const snap = (rows) => ({ rows, typed: rows, cursorY: null });
const RULE = '─'.repeat(60);
const IDLE = ['● Pick one:', '  1. this', '  2. that', '', RULE, '❯ ', RULE, '  ? for shortcuts'];
test('prompts: only a session that really waits counts', () => {
  const now = 1e6, r = { proc: {}, live: 'needs_approval', lastOut: now };
  assert.ok(waitingPrompt(r, snap(SCREENS.permission), now));
  assert.strictEqual(waitingPrompt(r, snap(IDLE), now), null, 'the input box is back: answered');
  const w = { proc: {}, live: 'working', lastOut: now - 1000 };
  assert.strictEqual(waitingPrompt(w, snap(SCREENS.question), now), null, 'still printing');
  assert.ok(waitingPrompt({ ...w, lastOut: now - 5000 }, snap(SCREENS.question), now), 'a question that sent no hook');
  assert.ok(waitingPrompt({ ...w, live: 'starting', lastOut: now - 5000 }, snap(SCREENS.trust), now));
  assert.strictEqual(waitingPrompt({ ...w, live: 'waiting', lastOut: now - 5000 }, snap(SCREENS.question), now), null, 'a menu the manager opened');
  assert.strictEqual(waitingPrompt({ ...r, proc: null }, snap(SCREENS.permission), now), null);
  assert.ok(waitingPrompt(r, snap(['Something new', 'Continue?']), now).text.includes('Continue?'), 'an unknown prompt still shows');
});

test('prompts: the note to the lead is one short quoted line', () => {
  const s = promptLine({ text: 'Bash command\n\necho "x" ' + 'y'.repeat(600) });
  assert.ok(s.length <= 300 && !s.includes('\n') && !s.includes('"'));
});

// HQ must never answer a prompt: the code that reads them has no way to write to a session
test('prompts: nothing in the watcher or the panel writes to a session', () => {
  const root = path.join(__dirname, '..', 'src');
  assert.ok(!/\.write\(|sendText|managerInput|pty/.test(fs.readFileSync(path.join(root, 'prompt-watch.js'), 'utf8')));
  assert.ok(!/hq\.(input|paste|ask)/.test(fs.readFileSync(path.join(root, 'renderer', 'todo.js'), 'utf8')));
});
