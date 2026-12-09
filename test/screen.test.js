// src/screen.js against what Claude Code 2.1.337 really draws: raw output captured from live interactive sessions
// (test/fixtures/claude-screens.json), replayed through the same headless xterm HQ uses.
// Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const S = require('../src/screen');
const FX = require('./fixtures/claude-screens.json');
const { note: NOTE, multi: MULTI } = FX.messages;

// the screen at one captured moment
async function at(capture, moment) {
  const c = FX.captures.find((x) => x.name === capture);
  const m = c.moments.find((x) => x.name === moment);
  assert.ok(m, `${capture}/${moment} in the fixture`);
  const sc = S.createScreen(c.cols, c.rows);
  sc.write(c.data.slice(0, m.at));
  await sc.settle();
  const snap = sc.snap();
  sc.dispose();
  return snap;
}
const show = (s) => s.rows.filter((l) => l.trim()).slice(-12).join('\n');

test('real screens: an empty input box with grey example text is empty (fresh, after Ctrl+U, after Enter)', async () => {
  for (const [c, m] of [['stream', 'fresh'], ['stream', 'cleared'], ['stream', 'cleared2'], ['stream', 'cleared3'],
    ['stream2', 'fresh'], ['stream3', 'fresh'], ['stream3', 'after-enter-on-placeholder']]) {
    const s = await at(c, m);
    assert.match(s.rows.join('\n'), /❯\sTry\s"/, `${c}/${m} shows example text`);
    assert.strictEqual(S.inputText(s), '', `${c}/${m}\n${show(s)}`);
    assert.ok(S.atEmptyPrompt(s), `${c}/${m}`);
    assert.ok(!S.promptHoldsText(s), `${c}/${m}: no Enter on grey text alone`);
    assert.ok(!S.promptHoldsText(s, NOTE), `${c}/${m}: the example text is not HQ's message`);
  }
});

test('real screens: the empty box after a turn, an allowed command, a denied prompt, a closed question or an Esc', async () => {
  for (const [c, m] of [['stream', 'after-allowed-command'], ['stream', 'after-turn'], ['stream', 'after-enter-on-empty'],
    ['stream', 'after-short-turn'], ['stream2', 'after-allowed-command'], ['stream2', 'after-question-esc'],
    ['stream2', 'after-turn-0'], ['stream2', 'after-turn-1'], ['stream2', 'after-esc'], ['stream2', 'after-esc-later'],
    ['stream3', 'after-deny'], ['stream3', 'after-enter-on-empty']]) {
    const s = await at(c, m);
    assert.ok(S.atEmptyPrompt(s), `${c}/${m}\n${show(s)}`);
    assert.ok(!S.promptHoldsText(s, NOTE), `${c}/${m}`);
  }
  // the Esc case the quiet rule is for: "Interrupted · What should Claude do instead?" above an empty box
  assert.match((await at('stream2', 'after-esc')).rows.join('\n'), /Interrupted/);
});

test('real screens: a wrapped one-line note counts as HQ\'s paste, so the Enter may go', async () => {
  assert.ok(NOTE.length > 400 && !NOTE.includes('\n'));
  for (const m of ['note-wrapped', 'note-after-esc']) {
    const s = await at('stream', m);
    const box = S.inputBox(s);
    assert.ok(box && box.end - box.top >= 3, `${m}: wraps over 4 rows\n${show(s)}`);
    assert.strictEqual(S.inputText(s).replace(/\s+/g, ' '), NOTE, m);
    assert.ok(S.promptHoldsText(s, NOTE), m);
    assert.ok(!S.atEmptyPrompt(s), `${m}: no second paste into it`);
    assert.ok(!S.promptHoldsText(s, 'Another message'), `${m}: not some other text`);
  }
});

test('real screens: a multi-line note shows collapsed and counts as HQ\'s paste', async () => {
  const s = await at('stream', 'multiline');
  assert.match(S.inputText(s), /^\[Pasted text #1 \+4 lines\]$/);
  assert.ok(S.promptHoldsText(s, MULTI));
  assert.ok(!S.atEmptyPrompt(s));
});

test('real screens: text the manager typed is neither empty nor HQ\'s paste', async () => {
  const s = await at('stream', 'typed');
  assert.strictEqual(S.inputText(s), 'hello from the manager');
  assert.ok(!S.atEmptyPrompt(s), 'never paste into their text');
  assert.ok(!S.promptHoldsText(s, NOTE), 'never press Enter on their text');
});

test('real screens: a permission prompt, a question dialog and a turn in progress are never typed into', async () => {
  for (const [c, m] of [['stream3', 'permission'], ['stream2', 'question']]) {
    const s = await at(c, m);
    assert.strictEqual(S.inputText(s), null, `${c}/${m}\n${show(s)}`);
    assert.ok(!S.atEmptyPrompt(s) && !S.promptHoldsText(s) && !S.promptHoldsText(s, NOTE), `${c}/${m}`);
  }
  assert.match((await at('stream3', 'permission')).rows.join('\n'), /Do you want to create/);
  assert.match((await at('stream2', 'question')).rows.join('\n'), /1\. Tea/);
  const w = await at('stream2', 'working');
  assert.ok(S.working(w), show(w));
  assert.ok(!S.atEmptyPrompt(w) && !S.promptHoldsText(w, NOTE));
});

test('screen: grey prompt suggestion, a box without the cursor, and a dialog option under a rule', async () => {
  const RULE = '─'.repeat(60);
  const sc = S.createScreen(70, 12);
  const draw = async (s) => { sc.write('\x1b[2J\x1b[H' + s); await sc.settle(); return sc.snap(); };
  // a suggestion after a turn, drawn dim as Claude Code draws its example text (not seen live: drawn by hand)
  let s = await draw('● Done.\r\n\r\n' + RULE + '\r\n❯ \x1b[2mrun the tests\x1b[22m\r\n' + RULE + '\r\n  ? for shortcuts\x1b[4;3H');
  assert.strictEqual(S.inputText(s), '');
  assert.ok(S.atEmptyPrompt(s) && !S.promptHoldsText(s) && !S.promptHoldsText(s, 'run the tests'), 'never an Enter on a suggestion');
  // HQ's paste followed by Claude's grey hint: the paste counts, the hint does not
  s = await draw(RULE + '\r\n❯ report done\x1b[2m  (tab to accept)\x1b[22m\r\n' + RULE + '\x1b[2;15H');
  assert.strictEqual(S.inputText(s), 'report done');
  assert.ok(S.promptHoldsText(s, 'report done'));
  // the same box with the cursor parked elsewhere (a dialog drawn over it would move it): not trusted
  s = await draw('● Done.\r\n\r\n' + RULE + '\r\n❯ \r\n' + RULE + '\r\n  ? for shortcuts\x1b[1;1H');
  assert.strictEqual(S.inputText(s), null);
  // an option list right under a rule, followed by a rule: options start with "  N." or " ❯", never "❯ " under a rule
  // with only indented rows; a "❯ 1. Yes" row with an unindented row below is not a box
  s = await draw(RULE + '\r\n❯ 1. Yes\r\nDo you want to proceed?\r\n' + RULE + '\x1b[2;3H');
  assert.strictEqual(S.inputText(s), null);
  sc.dispose();
});

test('typing: with real screens, the quiet rule pastes into the empty box and sends the Enter only on HQ\'s text', async () => {
  const { createTyping } = require('../src/typing');
  const q = [];
  const T = { setTimeout: (f) => { q.push(f); return q.length; }, clearTimeout: () => {} };
  const step = () => { const f = q.shift(); if (f) f(); };
  const tick = () => new Promise((res) => setImmediate(res));
  const proc = { out: [], write(d) { this.out.push(d); } };
  let snap = await at('stream', 'cleared');
  const seen = [];
  const ty = createTyping({ timers: T, screenOk: (r, phase, message) => { seen.push([phase, message]); return phase === 'paste' ? S.atEmptyPrompt(snap) : S.promptHoldsText(snap, message); } });
  const r = { proc, ready: true, live: 'waiting', quietIdle: true, queue: [NOTE] };
  ty.flush(r); step(); await tick();
  assert.strictEqual(proc.out.length, 1, 'pasted into the box with grey example text');
  snap = await at('stream', 'note-wrapped');
  step(); await tick();
  assert.strictEqual(proc.out[1], '\r', 'Enter on the wrapped note');
  assert.deepStrictEqual(seen.map((x) => x[0]), ['paste', 'enter']);
  assert.strictEqual(seen[1][1], NOTE, 'the Enter check is told which message was pasted');
  // the paste did not show (only the example text): the Enter is held, with the message kept for the next check
  const p2 = { out: [], write(d) { this.out.push(d); } };
  const r2 = { proc: p2, ready: true, live: 'waiting', quietIdle: true, queue: [NOTE] };
  snap = await at('stream', 'cleared');
  ty.flush(r2); step(); await tick(); step(); await tick();
  assert.deepStrictEqual(p2.out.filter((d) => d === '\r'), []);
  assert.strictEqual(r2.enterOwed && r2.enterOwed.text, NOTE);
  // later the box shows it: the held Enter goes, checked against the same message
  snap = await at('stream', 'note-after-esc');
  ty.flush(r2); step(); await tick();
  assert.deepStrictEqual(p2.out.slice(-1), ['\r']);
  assert.strictEqual(seen[seen.length - 1][1], NOTE);
});
