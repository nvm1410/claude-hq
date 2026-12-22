// The lock on a worker's tab (src/type-lock.js, src/held-text.js). Every tab is a fake Claude that draws its input box or
// its question on a real headless screen, a moment after each key as the real one does. The first check is always what
// reached the worker. Run with HQ_TEST_NO_LOCK=1 to see each kind of key get through without the lock.
const { describe, test } = require('node:test');
const assert = require('node:assert');
const { createTypeLock, questionOn, gaps } = require('../src/type-lock');
const { createHeld } = require('../src/held-text');
const S = require('../src/screen');
const { createTyping, pending } = require('../src/typing');
const SCREENS = require('./fixtures/prompt-screens.json');

const NO_LOCK = process.env.HQ_TEST_NO_LOCK === '1';
const X = 5; // time runs five times faster
const now = () => performance.now() * X, sleep = (ms) => new Promise((r) => setTimeout(r, ms / X));
const RULE = '─'.repeat(80);
const paste = (s) => '\x1b[200~' + s + '\x1b[201~';

function fakeClaude(o = {}) {
  const c = { box: '', got: [], sent: [], answers: [], question: null, note: '', field: false, draws: 30, ...o };
  c.screen = S.createScreen(90, 20);
  c.paint = () => {
    const rows = c.question ? [RULE, ' ' + c.question, ' ❯ 1. Yes', '   2. No', '   3. ' + (c.note || 'Type something.'), RULE] : ['● Done.', '', RULE, '❯ ' + c.box, RULE, '  ? for shortcuts'];
    const at = c.question ? [5, 7 + c.note.length] : [4, 3 + c.box.length];
    c.screen.write('\x1b[2J\x1b[H' + rows.join('\r\n') + `\x1b[${at[0]};${at[1]}H`);
    if (c.onOutput) c.onOutput();
  };
  const redraw = () => setTimeout(c.paint, c.draws / X);
  c.ask = (q) => { c.question = q; c.note = ''; c.paint(); };
  c.write = (d) => {
    c.got.push(d);
    const m = d.match(/^\x1b\[200~([\s\S]*)\x1b\[201~$/), t = m ? m[1] : d;
    if (c.question) {
      if (/^[1-9]$/.test(d) || d === '\r' || d === '\x1b') { c.answers.push(c.note ? c.note + '⏎' : d); c.question = c.next || null; c.next = null; c.note = ''; return redraw(); }
      if (c.field) { c.note += t; return redraw(); }
      return; // it does nothing with letters, and draws nothing
    }
    if (m && /\.png$/.test(t)) { setTimeout(() => { c.box += '[Image #1]'; c.paint(); }, 400 / X); return; } // it reads the file first
    if (d === '\r') { c.sent.push(c.box); c.box = ''; } else if (d === '\x7f') c.box = c.box.slice(0, -1);
    else c.box += t.replace(/[\x00-\x1f]/g, '');
    redraw();
  };
  c.paint();
  return c;
}

function setup() {
  const LEAD = { id: 'lead', role: 'lead', name: 'Team Lead' }, W = { id: 'w', role: 'worker', assignedBy: 'lead', name: 'Worker' };
  const tabs = [LEAD, W, { id: 'mine', role: 'worker', assignedBy: null, name: 'Mine' }, { id: 'asst', role: 'assistant', assignedBy: null, name: 'Assistant' }];
  const h = { tabs, active: 'w', views: {}, claude: {}, rt: {}, logs: [] };
  for (const t of tabs) { h.claude[t.id] = fakeClaude(); h.rt[t.id] = { proc: h.claude[t.id], ready: true, screen: h.claude[t.id].screen, live: 'waiting', queue: [] }; }
  const go = (id) => { h.active = id; h.lock.refresh(); };
  h.lock = createTypeLock({
    R: (id) => h.rt[id] || (h.rt[id] = {}), tabById: (id) => tabs.find((t) => t.id === id), active: () => h.active,
    send: (t, d) => { const r = h.rt[t.id]; r.typedAt = now(); if (r.proc && !(h.typing && h.typing.hold(r, d))) r.proc.write(d); },
    start: (t) => { h.started = t.id; }, passes: (d) => /^\x1b\[(?:I|O|<[\d;]+[mM])$/.test(d),
    toLead: (show) => { if (show) go('lead'); return LEAD; }, onView: (id, v) => { h.views[id] = v; }, log: (...a) => h.logs.push(a.join(' ')), now, sleep,
  });
  for (const t of tabs) h.claude[t.id].onOutput = () => h.lock.output(t);
  h.go = go; h.w = h.claude.w; h.lead = h.claude.lead;
  h.key = (d, id = h.active) => { const t = tabs.find((x) => x.id === id); if (NO_LOCK || !h.lock.input(t, d)) h.claude[id].write(d); };
  h.type = async (s, gap = 40, id) => { for (const ch of s) { h.key(ch, id); if (gap) await sleep(gap); } };
  h.press = (x, id = 'w') => h.lock.pressed(id, x);
  h.rest = (ms = 900) => sleep(ms);
  go('w');
  return h;
}

// what an input method for Vietnamese sends for "đường cũ được": letters, then Backspaces and the letter with its marks
const TELEX = [...'d', '\x7f', 'đ', ...'uo', '\x7f', '\x7f', 'ư', 'ơ', ...'ng', '\x7f', '\x7f', '\x7f', 'ờ', ...'ng cu', '\x7f', 'ũ', ' ', 'd', '\x7f', 'đ', 'ư', 'ơ', 'c', '\x7f', '\x7f', 'ợ', 'c'];
const KINDS = {
  typing: { keys: [...'please fix it'], text: 'please fix it' },
  'Vietnamese input': { keys: TELEX, text: 'đường cũ được' },
  'marks as characters of their own': { keys: ['e', '\u0302', '\u0301', 'a', '\u0323', '\x7f', 'b'], text: 'e\u0302\u0301b' },
  paste: { keys: [paste('two\rlines')], text: 'two\nlines' },
  picture: { keys: [paste('C:\\Temp\\a b\\pasted-1.png')], text: '[pasted-1.png]', raw: paste('C:\\Temp\\a b\\pasted-1.png') },
  'dropped file': { keys: ['"C:\\Temp\\my plan.pdf" '], text: '[my plan.pdf]', raw: '"C:\\Temp\\my plan.pdf" ' },
  Enter: { keys: ['\r'], text: '' },
  Esc: { keys: ['\x1b'], text: '' },
  'Ctrl+C': { keys: ['\x03'], text: '' },
  'Shift+Enter': { keys: ['a', '\x1b\r', 'b'], text: 'a\nb' },
};
describe('a worker\'s tab', { concurrency: 8 }, () => { // they mostly wait: side by side
for (const [kind, k] of Object.entries(KINDS)) test(`locked: ${kind} never reaches the worker, and is kept`, async () => {
  const h = setup();
  for (const d of k.keys) h.key(d);
  await h.rest();
  assert.deepStrictEqual(h.w.got, [], 'what the worker got');
  assert.deepStrictEqual(h.views.w, { kind: 'locked', text: k.text, question: false });
  h.press('lead'); await h.rest(2500);
  assert.deepStrictEqual(h.w.got, []);
  assert.strictEqual(h.active, 'lead');
  assert.deepStrictEqual(h.lead.got, k.raw ? [k.raw] : k.text ? [paste(k.text)] : []);
  assert.deepStrictEqual(h.lead.sent, []);
  assert.strictEqual(h.views.w, null);
});

test('typed fast across the moment the bar comes up and the button is pressed: every letter once, in order, none in the worker', async () => {
  const h = setup(), a = 'Hãy kiểm tra ', b = 'trang giá mới ', c = 'nhé';
  await h.type(a, 5); h.press('lead');
  await h.type(b, 5, 'w'); await h.rest(1500); // still going into the worker's terminal while the tab changes
  await h.type(c, 5); await h.rest(1500);
  assert.deepStrictEqual(h.w.got, []);
  assert.strictEqual(h.lead.box, a + b + c);
  assert.deepStrictEqual(h.lead.sent, []);
});

test('a draft in the Team Lead\'s box stays, the text comes behind it', async () => {
  const h = setup(); h.lead.box = 'half a thought'; h.lead.paint();
  await h.type('more'); h.press('lead'); await h.rest(1500);
  assert.strictEqual(h.lead.box, 'half a thought more');
  assert.deepStrictEqual(h.lead.sent, []);
});

test('Type here anyway: the text goes into this box unsent, keys go straight on, and leaving locks it again', async () => {
  const h = setup();
  await h.type('abc', 5); h.press('here'); await h.type('def', 5); await h.rest(1500);
  assert.strictEqual(h.w.box, 'abcdef'); assert.deepStrictEqual(h.w.sent, []);
  h.key('\r'); await h.rest(100);
  assert.deepStrictEqual(h.w.sent, ['abcdef']);
  h.go('lead'); h.go('w'); const n = h.w.got.length;
  await h.type('x\r'); await h.rest();
  assert.strictEqual(h.w.got.length, n, 'locked again');
  assert.strictEqual(h.views.w.text, 'x');
});

test('HQ knows of text that waits in the bar, on its way or as keys not read yet, until it is gone', async () => {
  const h = setup();
  assert.strictEqual(h.lock.holds('w'), false);
  h.key('a'); assert.strictEqual(h.lock.holds('w'), true, 'at once');
  await h.rest(); assert.strictEqual(h.lock.holds('w'), true); assert.strictEqual(h.lock.holds('lead'), false);
  h.go('lead'); assert.strictEqual(h.lock.holds('w'), true, 'also with another tab in front');
  h.go('w'); h.press('here'); await sleep(20); assert.strictEqual(h.lock.holds('w'), true, 'on its way into the box');
  await h.rest(1500); assert.strictEqual(h.w.box, 'a'); assert.strictEqual(h.lock.holds('w'), false);
  h.go('lead'); h.go('w'); await h.type('b\x7f'); await h.rest(); assert.strictEqual(h.lock.holds('w'), false, 'typed and deleted again');
  await h.type('c'); h.press('drop'); await h.rest(); assert.strictEqual(h.lock.holds('w'), false, 'thrown away');
});

test('the Team Lead, the Assistant and a tab the manager opened are never locked', async () => {
  const h = setup();
  for (const id of ['lead', 'asst', 'mine']) {
    h.go(id);
    assert.strictEqual(h.lock.input(h.tabs.find((t) => t.id === id), 'a'), false, id);
  }
  assert.strictEqual(h.lock.isWorker({ role: 'worker', assignedBy: 'gone' }), true, 'also when its Team Lead is closed');
});

test('scrolling and reading pass, and the terminal\'s own reports', () => {
  const h = setup(), w = h.tabs[1];
  for (const d of ['\x1b[<64;10;10M', '\x1b[I', '\x1b[5~', '\x1b[6~', '\x1b[1;5H']) assert.strictEqual(h.lock.input(w, d), false, JSON.stringify(d));
});

test('a question: answers go through at once, and its trailing Enter goes nowhere', async () => {
  const h = setup();
  h.w.ask('Do you want to proceed?'); await h.rest();
  h.key('1'); h.key('\r'); await h.rest();
  assert.deepStrictEqual(h.w.answers, ['1']);
  assert.deepStrictEqual(h.w.got, ['1']);
  assert.ok(!h.views.w, 'no bar');
  for (const k of ['\r', '\x1b']) { h.w.ask('Again?'); await h.rest(1200); h.key(k); await h.rest(); }
  assert.deepStrictEqual(h.w.answers, ['1', '\r', '\x1b']);
});

test('a question that was there before the manager came takes its answer at once', async () => {
  const h = setup(); h.go('lead'); h.w.ask('Do you want to proceed?'); await h.rest(100);
  h.go('w'); h.key('2'); await h.rest(300);
  assert.deepStrictEqual(h.w.answers, ['2']);
});

test('words into a question\'s own text field arrive whole and in order', async () => {
  const h = setup(); h.w.field = true;
  h.w.ask('What should it be called?'); await h.rest();
  for (const ch of 'không phải cái này') h.key(ch);
  h.key('\r'); await h.rest(2500);
  assert.deepStrictEqual(h.w.answers, ['không phải cái này⏎']);
  assert.ok(!h.views.w);
});

test('a question that comes up while the manager types: no letter, digit or Enter answers it', async () => {
  for (const at of [3, 8, 9]) {
    const h = setup(), s = 'give me 1 list\r';
    await h.type(s.slice(0, at)); h.w.ask('Delete the folder?'); await h.type(s.slice(at)); await h.rest();
    assert.deepStrictEqual(h.w.answers, [], 'after ' + at);
    assert.deepStrictEqual(h.w.got, []);
    assert.deepStrictEqual(h.views.w, { kind: 'locked', text: 'give me 1 list', question: true });
    h.key('2'); await h.rest(); // and after a pause it can be answered, without unlocking
    assert.deepStrictEqual(h.w.answers, ['2']);
    assert.strictEqual(h.views.w.text, 'give me 1 list');
  }
});

test('a question that comes up right under the first key takes it as text; words typed at a question never press its default', async () => {
  const h = setup(); await h.rest(300);
  h.w.ask('Delete the folder?'); await sleep(150); h.key('\r'); await h.rest();
  assert.deepStrictEqual(h.w.answers, []);
  await h.type('hello 1\r'); await h.rest();
  assert.deepStrictEqual(h.w.answers, []);
  assert.strictEqual(h.views.w.text, 'hello 1');
});

test('Enter after a pause, meant to send the kept text, does not press the default of a question that came up meanwhile', async () => {
  const h = setup();
  await h.type('give me a '); h.w.ask('Delete the folder?'); await h.type('list'); await h.rest(900);
  h.key('\r'); await h.rest();
  assert.deepStrictEqual(h.w.answers, []);
  h.key('\x1b[B'); await h.rest(); h.key('\r'); await h.rest(); // an arrow first: that is an answer
  assert.deepStrictEqual(h.w.answers, ['\r']);
});

test('"1", Enter answers one question, also when the next one follows without a pause', async () => {
  const h = setup(); h.w.next = 'And the second?'; h.w.ask('The first?'); await h.rest();
  h.key('1'); await sleep(100); h.key('\r'); await h.rest();
  assert.deepStrictEqual(h.w.answers, ['1']);
  h.key('\r'); await h.rest();
  assert.deepStrictEqual(h.w.answers, ['1', '\r']);
});

test('a clock running below a question does not make words an answer', async () => {
  const h = setup(); h.w.ask('Delete the folder?'); await h.rest();
  let n = 0; const iv = setInterval(() => h.w.screen.write('\x1b7\x1b[12;1H  ' + (++n) + 's\x1b8'), 12);
  await h.type('hello 1 there\r', 60); await h.rest(); clearInterval(iv);
  assert.deepStrictEqual(h.w.answers, []);
  assert.strictEqual(h.views.w.text, 'hello 1 there');
});

test('a picture into a question\'s text field, drawn late, with words behind it', async () => {
  const h = setup(), c = h.w, w = c.write; c.field = true;
  c.write = (d) => { if (/png/.test(d)) setTimeout(() => { c.note += '[Image #1]'; c.paint(); }, 700 / X); else w(d); };
  c.ask('Which one?'); await h.rest(); h.key(paste('C:\\T\\x.png')); await h.type('look', 20); await h.rest(1500); h.key('\r'); await h.rest();
  assert.deepStrictEqual(c.answers, ['[Image #1]look⏎']);
  assert.ok(!h.views.w);
});

test('a screen HQ can not read stays locked', async () => {
  const h = setup();
  h.w.screen.write('\x1b[2J\x1b[HSomething else entirely'); await h.rest(100);
  h.key('1'); h.key('\r'); await h.rest();
  assert.deepStrictEqual(h.w.got, []);
  assert.strictEqual(h.views.w.text, '1');
});

test('the Team Lead at a question: the text waits and answers nothing, the manager can, then it goes in', async () => {
  const h = setup();
  h.lead.ask('Do you want to proceed?'); await h.type('1 more thing'); h.press('lead'); await h.rest(1500);
  assert.deepStrictEqual(h.lead.got, []);
  assert.strictEqual(h.views.lead.kind, 'waiting');
  h.key('2'); await h.rest(1500);
  assert.deepStrictEqual(h.lead.answers, ['2']);
  assert.strictEqual(h.lead.box, '1 more thing');
  assert.strictEqual(h.views.lead, null);
});

test('a Team Lead that is not running is started; its text and what is typed meanwhile go in once it is up', async () => {
  const h = setup(), r = h.rt.lead, proc = r.proc;
  r.proc = null; r.ready = false;
  await h.type('one '); h.press('lead'); await h.rest(500);
  assert.strictEqual(h.started, 'lead');
  r.proc = proc; await h.type('two'); await h.rest(500);
  assert.deepStrictEqual(h.lead.got, []);
  r.ready = true; await h.rest(1500);
  assert.strictEqual(h.lead.box, 'one two');
});

test('an Enter pressed while the Team Lead starts or while the text goes in never sends that text', async () => {
  for (const wait of [300, 0]) {
    const h = setup(), r = h.rt.lead, p = r.proc;
    if (wait) { r.proc = null; r.ready = false; }
    await h.type('delete it?'); h.press('lead'); await h.rest(wait || 60);
    r.proc = p; h.key('\r', 'lead'); await h.rest(500); r.ready = true; await h.rest(1500);
    assert.ok(!h.lead.sent.some(Boolean), 'sent: ' + h.lead.sent);
    assert.strictEqual(h.lead.box, 'delete it?');
  }
});

test('a Team Lead stuck at a start screen HQ does not know still gets the manager\'s keys', async () => {
  const h = setup(), r = h.rt.lead; r.ready = false;
  h.lead.screen.write('\x1b[2J\x1b[HLogin: paste the code');
  await h.type('x'); h.press('lead'); await h.rest(500);
  for (const k of ['\r', '\x1b', '\x03']) h.key(k);
  assert.deepStrictEqual(h.lead.got, ['\r', '\x1b', '\x03']);
  await h.rest(8500); h.key('7');
  assert.strictEqual(h.lead.got.at(-1), '7');
  h.tabs.shift(); await h.rest(300); // or it waits for that input box for good
});

test('unlocked, left and locked again while its text still waits: new keys are kept, not queued behind it', async () => {
  const h = setup(), r = h.rt.w; r.ready = false;
  await h.type('abc'); h.press('here'); await h.rest(300); h.go('lead'); h.go('w');
  await h.type('for the lead\r'); await h.rest(300); r.ready = true; await h.rest(1500);
  assert.deepStrictEqual(h.w.sent, []); assert.strictEqual(h.w.box, 'abc');
  assert.strictEqual(h.views.w.text, 'for the lead');
});

test('Vietnamese corrections on their way while the button is pressed still act on the right letters', async () => {
  await Promise.all([1, 4, 9, 14].flatMap((n) => [0, 15, 60].map(async (gap) => {
    const h = setup();
    for (const k of TELEX.slice(0, n)) h.key(k, 'w');
    h.press('lead');
    for (const k of TELEX.slice(n)) { h.key(k, 'w'); if (gap) await sleep(gap); }
    await h.rest(2500);
    assert.strictEqual(h.lead.box, 'đường cũ được', `after ${n} keys, ${gap} ms apart`);
    assert.deepStrictEqual(h.w.got, []);
  })));
});

test('a question in the Team Lead between a picture and the text behind it: the rest waits, and nothing answers it', async () => {
  const h = setup();
  await h.type('see '); h.key(paste('C:\\T\\x.png')); await h.type(' here'); h.press('lead'); await sleep(350);
  h.key(' ', 'lead'); h.key('1', 'lead'); h.lead.ask('Run it?'); await h.rest(3500);
  assert.deepStrictEqual(h.lead.answers, []);
  h.key('2'); await h.rest(2000);
  assert.deepStrictEqual(h.lead.answers, ['2']);
  assert.strictEqual(h.lead.box, 'see [Image #1] here 1');
});

test('what HQ types itself goes in as if nobody was there, also while keys are kept', async () => {
  const h = setup(), r = h.rt.w;
  h.typing = createTyping({ timers: { setTimeout: (f, ms) => setTimeout(f, ms / X), clearTimeout }, screenOk: async (x, phase) => { await x.screen.settle(); const t = S.inputText(x.screen.snap()); return phase === 'paste' ? t === '' : !!t; } });
  await h.type('my own'); r.queue.push('note from the Team Lead'); h.typing.flush(r, 'w'); await h.type(' words\r'); await h.rest(1500);
  assert.deepStrictEqual(h.w.sent, ['note from the Team Lead']);
  assert.deepStrictEqual(pending(r), []);
  assert.strictEqual(h.views.w.text, 'my own words');
});

test('Esc puts the bar away and keeps the text; the next key brings it back; Throw away empties it', async () => {
  const h = setup();
  await h.type('abc'); h.key('\x1b'); await h.rest(200);
  assert.strictEqual(h.views.w, null);
  h.key('d'); await h.rest(200);
  assert.strictEqual(h.views.w.text, 'abcd');
  h.press('drop'); await h.rest(200); h.key('e'); await h.rest(200);
  assert.strictEqual(h.views.w.text, 'e');
  assert.deepStrictEqual(h.w.got, []);
});

test('a tab closed with kept text has it again when it is reopened; one made the Assistant gets it in its own box', async () => {
  const h = setup(), w = h.tabs[1];
  await h.type('keep me'); h.tabs.splice(1, 1); h.go('lead'); await h.rest(200);
  h.tabs.push(w); h.go('w'); await h.rest(200);
  assert.strictEqual(h.views.w.text, 'keep me');
  w.role = 'assistant'; w.assignedBy = null; h.lock.refresh(); await h.rest(1000);
  assert.strictEqual(h.w.box, 'keep me');
});

test('text, picture, text: they arrive in that order, though Claude reads the picture first', async () => {
  const h = setup();
  await h.type('see '); h.key(paste('C:\\Temp\\x.png')); await h.type(' here'); h.press('lead'); await h.rest(3500);
  assert.strictEqual(h.lead.box, 'see [Image #1] here');
});

test('a picture still being saved when the manager went to the Team Lead follows them', async () => {
  const h = setup(), p = paste('C:\\Temp\\late.png');
  await h.type('look: '); h.press('lead'); await h.rest(1500);
  h.key(p, 'w'); await h.rest(1500);
  assert.deepStrictEqual(h.w.got, []);
  assert.deepStrictEqual(h.lead.got, [paste('look: '), p]);
});

test('a worker that is not running: Enter starts it as before, letters are kept', async () => {
  const h = setup(); h.rt.w.proc = null;
  assert.strictEqual(h.lock.input(h.tabs[1], '\r'), false);
  await h.type('hi'); await h.rest(200);
  assert.strictEqual(h.views.w.text, 'hi');
  assert.strictEqual(h.lock.input(h.tabs[1], '\r'), true);
});

test('real Claude Code screens: its questions are seen, its input box is none', () => {
  for (const k of ['question', 'permission', 'trust']) assert.ok(questionOn({ rows: SCREENS[k], typed: SCREENS[k], cursorX: 0, cursorY: 0 }), k);
  const box = ['❯ 1. first thing', '  2. second thing', RULE, '❯ ', RULE, '  ? for shortcuts'];
  assert.strictEqual(questionOn({ rows: box, typed: box, cursorX: 2, cursorY: 3 }), null, 'a numbered message above the box');
});

test('the kept text: editing keys, long pastes as one piece, several pieces in order', () => {
  const t = (...d) => { const h = createHeld(); d.forEach(h.feed); return h; };
  assert.strictEqual(t('a', 'c', '\x1b[D', 'b', '\x1b[F', 'd').text(), 'abcd');
  assert.strictEqual(t(...'one two', '\x17', '\x1b[H', 'x').text(), 'xone ');
  assert.strictEqual(t('👨‍👩‍👧', 'a', '\x7f', '\x7f').text(), '');
  const long = 'line\n'.repeat(5), h = t('a', paste(long), 'b', '\x1b\r', paste('C:\\p.png'));
  assert.deepStrictEqual(h.take(), [{ text: 'a' }, { raw: paste(long) }, { text: 'b\n' }, { raw: paste('C:\\p.png') }]);
  assert.ok(h.empty());
  assert.strictEqual(t(paste('x\x1b[201~\ry')).text(), 'x[201~\ny', 'a paste can not end early');
});

test('a space only where the text would touch another word', () => {
  const snap = (text, x) => ({ rows: [RULE, '❯ ' + text, RULE], typed: [RULE, '❯ ' + text, RULE], cursorY: 1, cursorX: x, cells: [[], [...('❯ ' + text)].map((ch, i) => ({ x: i, w: 1, ch, dim: false })), []] });
  assert.deepStrictEqual(gaps(snap('', 2)), { before: false, after: false });
  assert.deepStrictEqual(gaps(snap('ab', 4)), { before: true, after: false });
  assert.deepStrictEqual(gaps(snap('ab', 2)), { before: false, after: true });
  assert.deepStrictEqual(gaps(snap('a b', 4)), { before: false, after: true });
});
});
