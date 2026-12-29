// HQ's own messages and the manager's draft (src/typing.js): whatever HQ types waits until the input box is empty and
// the manager has not typed there for 5 s, in order, and nothing is lost. The session is a fake Claude that draws its
// input box on a real headless screen.
const test = require('node:test');
const assert = require('node:assert');
const { createTyping, pending, TYPED_MS } = require('../src/typing');
const S = require('../src/screen');

const RULE = '─'.repeat(80);
function setup({ echo = true } = {}) {
  const c = { box: '', sent: [], dialog: false, echo, writes: [] };
  const screen = S.createScreen(90, 20);
  c.draw = () => screen.write('\x1b[2J\x1b[H' + (c.dialog ? [RULE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', RULE].join('\r\n')
    : ['● Done.', '', RULE, '❯ ' + c.box, RULE, '  ? for shortcuts'].join('\r\n') + `\x1b[4;${3 + c.box.length}H`));
  const proc = { write(d) {
    c.writes.push(d);
    const m = d.match(/^\x1b\[200~([\s\S]*)\x1b\[201~$/);
    if (m) { if (c.echo) c.box += m[1]; } else if (d === '\r') { c.sent.push(c.box); c.box = ''; } else c.box += d;
    c.draw();
  } };
  const timers = { setTimeout: (f, ms) => setTimeout(f, ms / 20), clearTimeout }; // 20 times faster
  const logs = [], queues = [];
  const r = { proc, ready: true, live: 'waiting', queue: [], screen, lastManagerInput: 0 };
  // as screenAllows in src/main.js
  const screenOk = async (_r, phase, message) => {
    await screen.settle();
    const t = S.inputText(screen.snap());
    if (t === null) return { why: 'a question', notIdle: true };
    if (phase === 'paste') return t === '' || { why: 'unsent text' };
    if (t === '') return { why: 'no paste', empty: true };
    return S.looksLikeMessage(t, message) || { why: 'something else' };
  };
  const ty = createTyping({ log: (...a) => logs.push(a.join(' ')), timers, screenOk, onQueue: (x) => queues.push(pending(x)) });
  // the manager types
  const type = (d) => { r.lastManagerInput = Date.now(); if (!ty.hold(r, d)) proc.write(d); };
  const quiet = () => { r.lastManagerInput = Date.now() - TYPED_MS - 1; };
  const go = async (ms = 250) => { ty.flush(r, 'T'); await new Promise((res) => setTimeout(res, ms)); };
  c.draw();
  return { c, r, ty, type, quiet, go, logs, queues };
}

test('a draft stays untouched; the notes go in, in order, after the manager sent it', async () => {
  const { c, r, type, quiet, go, logs } = setup();
  type('half a tho'); r.queue.push('note 1', 'note 2');
  await go(); await go(); quiet(); await go(); await go();
  assert.strictEqual(c.box, 'half a tho');
  assert.deepStrictEqual(c.sent, []);
  assert.deepStrictEqual(pending(r), ['note 1', 'note 2']);
  assert.ok(logs.some((l) => /2 waiting: unsent text/.test(l)), logs.join('\n'));
  type('ught'); type('\r');
  assert.deepStrictEqual(c.sent, ['half a thought']);
  await go();
  assert.deepStrictEqual(c.sent, ['half a thought'], 'not within 5 s of their last key');
  quiet(); await go(600);
  assert.deepStrictEqual(c.sent, ['half a thought', 'note 1', 'note 2']);
  assert.deepStrictEqual(pending(r), []);
});

const gate = require('../src/step-gate');
const step = (r, id, o = {}) => gate.hook(r, { hook_event_name: 'PreToolUse', tool_use_id: id, agent_id: 'h1', ...o });
test('a helper agent\'s step has just begun: no paste until it has its result, is 15 s old, or a minute is over', async () => {
  const { c, r, go, logs } = setup();
  r.queue.push('note 1'); step(r, 's1'); await go();
  assert.deepStrictEqual([c.writes, pending(r)], [[], ['note 1']]);
  assert.ok(logs.some((l) => /1 waiting: a step of a helper agent/.test(l)), logs.join('\n'));
  gate.hook(r, { hook_event_name: 'PostToolUse', tool_use_id: 's1', agent_id: 'h1' }); await go();
  assert.deepStrictEqual(c.sent, ['note 1']);
  r.queue.push('note 2'); step(r, 's2'); r.steps.get('s2').at -= gate.HELPER_MS; await go();
  assert.deepStrictEqual(c.sent, ['note 1', 'note 2'], 'a long step is past its prompt');
  r.queue.push('note 3'); step(r, 's3'); await go(); assert.strictEqual(c.sent.length, 2);
  r.helperWait.since -= gate.HELPER_MAX_MS; step(r, 's4'); await go();
  assert.strictEqual(c.sent.length, 3, 'one step after the other: not longer than a minute');
  step(r, 's5', { agent_id: undefined }); gate.hook(r, { hook_event_name: 'SubagentStop', agent_id: 'h1' }); r.helperWait = null; r.queue.push('note 4'); await go();
  assert.strictEqual(c.sent.length, 4, 'the session\'s own step is not a helper\'s (it is at rest)');
});
test('a helper\'s step that begins while HQ reads the screen: no paste, and the manager\'s keys come back', async () => {
  const { c, r, type, go } = setup();
  r.queue.push('note 1');
  const settle = r.screen.settle.bind(r.screen); let once = true;
  r.screen.settle = async () => { await settle(); if (once) { once = false; step(r, 's1'); type('a'); } };
  await go(); assert.strictEqual(c.box, 'a'); assert.deepStrictEqual(pending(r), ['note 1']); assert.ok(!c.writes.some((w) => w.includes('note 1')));
});
test('an Enter that was held waits for a helper\'s young step too', async () => {
  const { c, r, go } = setup();
  r.queue.push('note 1'); const p = r.proc.write; let once = true;
  r.proc.write = (d) => { p(d); if (once) { once = false; r.permSeq = 1; } }; // a prompt came between the paste and its Enter
  await go(); assert.ok(r.enterOwed); assert.strictEqual(c.box, 'note 1');
  step(r, 's1'); await go(); assert.deepStrictEqual(c.sent, []);
  gate.hook(r, { hook_event_name: 'SubagentStop', agent_id: 'h1' }); await go(); assert.deepStrictEqual(c.sent, ['note 1']);
});

test('the same after the manager cleared the draft', async () => {
  const { c, r, type, quiet, go } = setup();
  type('never mind'); r.queue.push('note'); quiet(); await go();
  assert.deepStrictEqual(c.sent, []);
  c.box = ''; c.draw(); await go(400);
  assert.deepStrictEqual(c.sent, ['note']);
});

test('keys typed while HQ pastes come right after its Enter, not into its message', async () => {
  const { c, r, ty, type } = setup();
  r.queue.push('note');
  ty.flush(r, 'T');
  while (!c.writes.length) await new Promise((res) => setImmediate(res));
  assert.deepStrictEqual(c.sent, []);
  type('a'); type('b');
  await new Promise((res) => setTimeout(res, 200));
  assert.deepStrictEqual(c.sent, ['note']);
  assert.strictEqual(c.box, 'ab');
  type('c');
  assert.strictEqual(c.box, 'abc', 'and nothing is held any more');
});

test('an open prompt: nothing is typed or pressed, and the note waits', async () => {
  const { c, r, go } = setup();
  c.dialog = true; c.draw(); r.queue.push('note');
  await go(); await go();
  assert.deepStrictEqual(c.writes, []);
  c.dialog = false; c.draw(); await go(400);
  assert.deepStrictEqual(c.sent, ['note']);
});

test('a paste that is not drawn is not sent, stays pending, and is typed again', async () => {
  const { c, r, go } = setup({ echo: false });
  r.queue.push('note'); await go(500);
  assert.deepStrictEqual(c.sent, []);
  assert.deepStrictEqual(pending(r), ['note']);
  // HQ tries again every 2 s; on a busy PC the first tries can come while it still counts as typing
  c.echo = true; for (let i = 0; i < 30 && !c.sent.length; i++) await go();
  await go(400); // and only once
  assert.deepStrictEqual(c.sent, ['note']);
});

test('a session that stops with a pasted note gets it again', async () => {
  const { r, ty } = setup();
  r.enterOwed = { at: Date.now(), proc: {}, text: 'note 1' }; r.queue = ['note 2'];
  assert.deepStrictEqual(pending(r), ['note 1', 'note 2']);
  r.live = 'starting'; ty.flush(r, 'T');
  assert.deepStrictEqual(r.queue, ['note 1', 'note 2']);
});

test('what is saved always holds the note until its Enter', async () => {
  const { r, go, queues } = setup();
  r.queue.push('a', 'b'); await go(600);
  assert.deepStrictEqual(queues, [['b'], []]);
});

test('HQ\'s paste is recognised with an emoji or only partly on screen; another text is not', () => {
  const m = '[Claude HQ, automatic] Worker "x" has finished: ✅ all done. Check it against the brief.';
  assert.ok(S.looksLikeMessage('[Claude HQ, automatic] Worker "x" has finished: ✅ll done. Check it', m));
  assert.ok(S.looksLikeMessage('Check it against the brief.', m));
  assert.ok(S.looksLikeMessage('[Pasted text #2 +3 lines]', m));
  assert.ok(!S.looksLikeMessage('my own words', m));
});
