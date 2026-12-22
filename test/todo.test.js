// The manager's to-do list (src/todos.js) and the prompts sessions wait at (src/prompt-watch.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTodos, closedNote, reopenedNote, unskippedNote, isOptional, isLater, localDay } = require('../src/todos');
const skipped = require('../src/skipped');
const hold = require('../src/note-hold');
const { readPrompt, waitingPrompt, answeredElsewhere, promptLine } = require('../src/prompt-watch');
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

test('to-do: a removed item is kept as removed, not done; the lead is told apart from ticks; undo', () => {
  const dir = tmp(), t = createTodos(dir);
  const a = t.add({ text: 'Try the phone page' }, 'L'), b = t.add({ text: 'Press Publish' }, 'L');
  t.remove(a.id); t.finish(b.id, 'manager', { told: false });
  assert.strictEqual(t.remove(a.id).already, true);
  const again = createTodos(dir); // a restart before the note went out
  assert.deepStrictEqual(again.snapshot(), []);
  assert.deepStrictEqual([again.untold().map((x) => x.id), again.untoldRemoved().map((x) => x.id)], [[b.id], [a.id]]);
  assert.deepStrictEqual(again.recent().map((x) => [x.text, x.removed]).sort(), [['Press Publish', false], ['Try the phone page', true]]);
  assert.match(again.listText(), /1 removed by the manager/);
  assert.match(again.listText(true), /Done lately:\n- \[T\w+\] Press Publish[^]*Removed by the manager[^]*Try the phone page/);
  assert.doesNotMatch(again.listText(true).split('Removed by the manager')[0], /Try the phone page/);
  assert.throws(() => again.update(a.id, { text: 'x' }), /removed by the manager/);
  assert.strictEqual(again.reopen(a.id), false, 'not told yet: an undo tells nothing');
  assert.deepStrictEqual(again.untoldRemoved(), []);
  again.remove(a.id); again.markTold(again.untoldRemoved());
  assert.strictEqual(createTodos(dir).reopen(a.id), true, 'told already: the lead must hear it');
  assert.deepStrictEqual(Object.keys(createTodos(dir).byId(a.id)).filter((k) => /remov|told/.test(k)), []);
});

test('to-do: the text of a removed item is refused, also as a changed text, until it is brought back', () => {
  const t = createTodos(tmp());
  const a = t.add({ text: 'Vote on Monday' }, 'L'), b = t.add({ text: 'Other' }, 'L');
  t.remove(a.id);
  assert.throws(() => t.add({ text: ' vote  on MONDAY ' }, 'L'), /removed this from their to-do list.*don't want to do it.*Don't add it again/);
  assert.throws(() => t.update(b.id, { text: 'Vote on Monday' }), /don't want to do it/);
  t.reopen(a.id);
  assert.throws(() => t.add({ text: 'Vote on Monday' }, 'L'), /Already on the list/);
  t.finish(a.id, 'manager'); const c = t.add({ text: 'Vote on Monday' }, 'L'); // a finished one may come again
  assert.throws(() => t.reopen(a.id), /on your list already/);
  assert.ok(!t.byId(c.id).doneAt);
});

test('to-do: 0.18.0 reads the file: a removed item is closed there and never told as ticked', () => {
  const dir = tmp(), t = createTodos(dir), a = t.add({ text: 'x', optional: true }, 'L');
  t.remove(a.id);
  const o = JSON.parse(fs.readFileSync(path.join(dir, 'todos.json'), 'utf8'));
  assert.strictEqual(o.version, 1);
  assert.ok(o.items[0].doneAt && o.items[0].told === true && o.items[0].removed === true); // what 0.18.0 looks at: doneAt, told === false
});

test('to-do: the last 100 finished and the last 100 removed stay', () => {
  const dir = tmp(), t = createTodos(dir), real = Date.now; let now = 1e12; Date.now = () => ++now;
  try {
    const first = t.add({ text: 'never this' }, 'L'); t.remove(first.id);
    for (let i = 0; i < 120; i++) t.finish(t.add({ text: 'n' + i }, 'L').id, 'manager');
    assert.throws(() => createTodos(dir).add({ text: 'never this' }, 'L'), /don't want to do it/);
    for (let i = 0; i < 120; i++) t.remove(t.add({ text: 'r' + i }, 'L').id);
    const items = JSON.parse(fs.readFileSync(path.join(dir, 'todos.json'), 'utf8')).items;
    assert.deepStrictEqual([items.filter((x) => x.removed).length, items.filter((x) => !x.removed).length], [100, 100]);
  } finally { Date.now = real; }
});

test('to-do: optional is the lead\'s mark, else what the text starts with', () => {
  for (const s of ['Optional, 10 seconds: on the desk', 'No hurry: open the billing page', 'optional: x', 'NO HURRY, look']) assert.ok(isOptional({ text: s }), s);
  for (const s of ['Pay now (optional tip)', 'Optionals list: check', 'There is no hurry: x', 'When handy, try it']) assert.ok(!isOptional({ text: s }), s);
  const t = createTodos(tmp());
  const a = t.add({ text: 'Try it', optional: true }, 'L'), b = t.add({ text: 'Optional extras: choose one by noon', optional: false }, 'L'); t.add({ text: 'Pay' }, 'L');
  assert.deepStrictEqual(t.snapshot().map((x) => x.optional), [true, false, false]);
  assert.match(t.listText(), /3 open:\n- [^\n]*Optional extras[^]*Pay[^]*Optional, no hurry \(shown last\):\n- [^\n]*Try it/);
  t.update(a.id, { optional: false }); t.update(b.id, { project: 'p' });
  assert.deepStrictEqual(t.snapshot().map((x) => x.optional), [false, false, false]);
});

test('to-do: what the lead is told', () => {
  const x = { id: 'T1', text: 'Vote', project: 'kleros', session: null }, y = { id: 'T2', text: 'Pay', session: { name: 'Shop' } };
  assert.strictEqual(closedNote({}), '');
  const n = closedNote({ ticked: [y], removed: [x], skipped: [{ name: 'Shop', text: 'Oven or counter?', lead: false }] });
  assert.match(n, /^\[Claude HQ, automatic\] .*ticked an item off.*\[T2\] "Pay" \(session "Shop"\).*removed an item.*don't want to do it \(not done\): \[T1\] "Vote" \(kleros\).*skipped what the board card of "Shop" asks of them: "Oven or counter\?".*Don't add it to the list again.*say so once/);
  assert.doesNotMatch(closedNote({ ticked: [y] }), /Don't add it/);
  assert.match(closedNote({ skipped: [{ name: 'Team Lead', text: 'a', lead: true }] }), /your own board card/);
  assert.match(reopenedNote({ ...x, doneBy: 'manager', removed: true }), /took back the removal/);
  assert.match(reopenedNote({ ...x, doneBy: 'manager' }), /took back the tick/);
  assert.match(reopenedNote({ ...x, doneBy: 'Team Lead' }), /finished by Team Lead/);
  assert.match(unskippedNote({ name: 'Shop', text: 'a', lead: false }), /took back skipping/);
});

test('a skipped card request: hidden until the card asks for something different', () => {
  const tab = { id: 'a' }, card = { status: 'needs_input', headline: 'h', needs: 'Oven or  counter?' };
  assert.strictEqual(skipped.view(tab, card), card);
  assert.strictEqual(skipped.skip(tab, ' '), false);
  skipped.skip(tab, 'Oven or counter?');
  const saved = JSON.parse(JSON.stringify(tab)); // state.json
  assert.deepStrictEqual(skipped.view(saved, card), { ...card, needs: '', skipped: card.needs, status: 'idle' });
  assert.strictEqual(skipped.view(saved, { ...card, status: 'working' }).status, 'working');
  assert.strictEqual(skipped.view(saved, { ...card, needs: '' }).status, 'needs_input', 'asks in its headline only: something else');
  assert.deepStrictEqual(['oven or counter?', '', 'Is 7:30 right?'].map((n) => skipped.isOver(saved, n)), [false, false, true]);
  assert.strictEqual(skipped.view(saved, { ...card, needs: 'Is 7:30 right?' }).needs, 'Is 7:30 right?');
  assert.strictEqual(skipped.unskip(saved), false);
  assert.strictEqual(skipped.view(saved, card), card);
  // an ask held back because a message is on its way (src/note-hold.js) is not called skipped
  assert.strictEqual(skipped.view({ ...tab, held: { at: 1 } }, hold.view({ held: { at: 1 } }, card, 1)).skipped, undefined);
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
  // answered "No" in the Claude app: no key and no hook reach HQ. Two looks at the input box in a row, never one
  const a = { ...r, ready: true }, looks = (...s) => s.map((x) => answeredElsewhere(a, snap(x)));
  assert.deepStrictEqual(looks(SCREENS.permission, SCREENS.permission, IDLE, SCREENS.permission, IDLE, IDLE), [false, false, false, false, false, true]);
  a.live = 'working'; assert.deepStrictEqual(looks(IDLE, IDLE), [false, false]);
  assert.ok(waitingPrompt(r, snap(['Something new', 'Continue?']), now).text.includes('Continue?'), 'an unknown prompt still shows');
});

test('prompts: the note to the lead is one short quoted line', () => {
  const s = promptLine({ text: 'Bash command\n\necho "x" ' + 'y'.repeat(600) });
  assert.ok(s.length <= 300 && !s.includes('\n') && !s.includes('"'));
});

// HQ must never answer a prompt: the code that reads them has no way to write to a session
test('prompts: nothing in the watcher or the drawer writes to a session', () => {
  const root = path.join(__dirname, '..', 'src');
  assert.ok(!/\.write\(|sendText|managerInput|pty/.test(fs.readFileSync(path.join(root, 'prompt-watch.js'), 'utf8')));
  assert.ok(!/hq\.(input|paste|ask|ensure)/.test(fs.readFileSync(path.join(root, 'renderer', 'todo.js'), 'utf8')));
});

test('to-do: "show again on" folds an item away until its day; without it nothing changes', () => {
  const dir = tmp(), t = createTodos(dir), day = (n) => localDay(Date.now() + n * 864e5);
  const plain = t.add({ text: 'Sign' }, 'L'), a = t.add({ text: 'Renew the domain', showOn: day(3) }, 'L');
  assert.ok(!('showOn' in plain)); assert.deepStrictEqual([isLater(plain), isLater(a)], [false, true]);
  // back by itself on the day, by the PC's own date: one minute before midnight not yet
  const at = (h, m) => { const d = new Date(a.showOn + 'T00:00:00'); d.setHours(h, m); return d.getTime(); };
  assert.deepStrictEqual([isLater(a, at(0, -1)), isLater(a, at(0, 0)), isLater(a, at(48, 0))], [true, false, false]);
  assert.match(t.listText(), /2 open:\n- \[T\w+\] Sign[^\n]*\nPostponed[^\n]*:\n- \[T\w+\] Renew the domain[^\n]*shown again on \d{4}/);
  assert.throws(() => t.add({ text: 'renew the domain' }, 'L'), /Already on the list.*postponed: shown again on/);
  for (const bad of ['tomorrow', '2027-02-30', '2027-1-5', '27-01-05', day(0), day(-1), '2999-01-01']) assert.throws(() => t.update(plain.id, { showOn: bad }), /is not a date|is not after today|two years/, bad);
  assert.ok(!('showOn' in t.byId(plain.id)), 'a refused date changes nothing');
  t.update(a.id, { text: 'Renew the domain name' }); assert.strictEqual(createTodos(dir).byId(a.id).showOn, day(3), 'other changes keep it, also across a restart');
  t.update(a.id, { showOn: '' }); assert.ok(!('showOn' in t.byId(a.id)));
  t.update(a.id, { showOn: day(1) }); t.finish(a.id, 'manager'); t.reopen(a.id); assert.ok(isLater(t.byId(a.id)), 'ticked and taken back: still postponed');
});
