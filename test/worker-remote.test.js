// Remote Control on the workers (src/worker-remote.js, src/remotes.js): connected while a worker has open work, gone once
// it is done and rests, back before new work is typed, and never a key into a prompt. The tabs are fake Claudes on real
// headless screens; the messages go through the real src/typing.js.
process.env.HQ_DEV = '1'; process.env.HQ_DEV_RC_GRACE = '1'; // "done" for one second instead of a minute
const test = require('node:test');
const assert = require('node:assert');
const { fakeClaude, until, setup, tab } = require('./helpers/fake-remote');
const W = require('../src/worker-remote');
const { createTyping, canType } = require('../src/typing');
const { inputText } = require('../src/screen');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const card = (status, at = 0) => ({ status, updatedAt: at });
const OTHERS = { remoteControl: { on: false, owed: false }, remoteAssistant: { on: false, owed: false } };
const launched = (r, fake) => { fake.connect(); }; // what the launch flag does

test('a worker with open work starts with the flag and its own name; a finished one does not; the switch turns all off', () => {
  const tabs = [tab('a1', 'lead', 'Team Lead'), tab('b1', 'worker', 'Bakery website - new opening hours'), tab('b2', 'worker', 'Newsletter'), tab('b3', 'worker', 'New one')];
  const { remotes, state } = setup(tabs, OTHERS, { b1: card('working'), b2: card('done'), b3: card('idle') });
  assert.deepStrictEqual(remotes.args(tabs[1]), ['--remote-control', 'HQ - Bakery website - new opening hours']);
  assert.deepStrictEqual(remotes.args(tabs[2]), [], 'done: not in the phone\'s list');
  assert.deepStrictEqual(remotes.args(tabs[3]), ['--remote-control', 'HQ - New one'], 'no task yet: about to get one');
  assert.deepStrictEqual(remotes.args(tabs[0]), [], 'the lead has its own switch');
  assert.strictEqual(remotes.workers.snapshot().on, true, 'on until turned off');
  remotes.workers.set(false);
  assert.deepStrictEqual(state.remoteWorkers, { on: false }, 'remembered');
  assert.deepStrictEqual(remotes.args(tabs[1]), []);
  for (const s of ['needs_input', 'blocked']) { const x = setup(tabs, OTHERS, { b1: card(s) }); assert.strictEqual(x.remotes.args(tabs[1]).length, 2, s); }
});

test('HQ starts no worker by itself, and the switch and the open disconnect survive a restart', async () => {
  const t = { ...tab('b1', 'worker', 'Bakery') };
  const one = setup([t], OTHERS, { b1: card('working') });
  one.remotes.start(); one.remotes.spawned(t);
  assert.strictEqual(t.rcUp, true, 'its Claude may be connected: kept in state.json');
  one.remotes.workers.set(false); one.remotes.stop();
  const two = setup([JSON.parse(JSON.stringify(t))], JSON.parse(JSON.stringify({ ...OTHERS, remoteWorkers: one.state.remoteWorkers })), { b1: card('working') });
  two.remotes.start(); two.remotes.kick();
  try {
    assert.deepStrictEqual(two.started, [], 'a paused worker stays paused');
    assert.strictEqual(two.remotes.workers.snapshot().status, 'off');
    const T = two.state.tabs[0];
    assert.deepStrictEqual(two.remotes.args(T), []);
    const f = fakeClaude(two.R('b1'), { connected: true }); // a resumed Claude that was connected connects again by itself
    two.remotes.spawned(T);
    await until(() => !f.connected && !T.rcUp, 'disconnected after the restart');
  } finally { two.remotes.stop(); }
});

test('done and at rest: disconnected; busy: not one key; open work again: connected before the new message is typed', async () => {
  const t = tab('b1', 'worker', 'Bakery'), cards = { b1: card('working') };
  const { R, remotes } = setup([t], OTHERS, cards);
  const r = R('b1'), f = fakeClaude(r);
  r.connectFirst = () => remotes.connectFirst('b1');
  const typing = createTyping({ screenOk: async (x, phase) => { await x.screen.settle(); const s = inputText(x.screen.snap()); return phase === 'paste' ? s === '' || { why: 'text' } : s ? true : { why: 'no paste', empty: true }; } });
  remotes.start(); remotes.spawned(t); launched(r, f);
  try {
    await until(() => remotes.workers.snapshot().status === 'active', 'active by the flag');
    assert.match(remotes.workers.snapshot().detail, /Connected now: Bakery/);
    assert.strictEqual(f.keys, '');
    r.live = 'working'; cards.b1 = card('done', Date.now()); // it says done and goes on for a while
    await sleep(2500);
    assert.strictEqual(f.keys, '', 'nothing typed into a busy worker');
    assert.strictEqual(f.connected, true);
    r.live = 'waiting'; r.restAt = Date.now();
    await until(() => !f.connected && !t.rcUp, 'disconnected once it rests');
    await until(() => remotes.workers.snapshot().connected === 0, 'and shown so');
    assert.strictEqual(remotes.workers.snapshot().status, 'active', 'the switch stays on');
    // new work: the message waits until it is connected again
    r.queue.push('Please also change the footer.');
    assert.strictEqual(canType(r), false);
    const pump = setInterval(() => { if (r.queue.length && !r.flushing) typing.flush(r, 'Bakery'); }, 300);
    try { await until(() => f.sent.length, 'the message is typed', 30000); } finally { clearInterval(pump); }
    assert.deepStrictEqual(f.sent, [{ text: 'Please also change the footer.', connected: true }]);
  } finally { remotes.stop(); }
});

test('an Esc mid-turn (no hook, still "working") and a denied prompt: disconnected all the same, never a key into the prompt', async () => {
  const a = tab('b1', 'worker', 'Esc'), b = tab('b2', 'worker', 'Denied');
  const cards = { b1: card('done'), b2: card('done') };
  const { R, remotes } = setup([a, b], OTHERS, cards);
  a.rcUp = b.rcUp = true;
  const fa = fakeClaude(R('b1'), { connected: true }), fb = fakeClaude(R('b2'), { connected: true });
  R('b1').live = 'working'; R('b1').quietRest = true;          // what main says of it a minute after the Esc
  R('b2').live = 'needs_approval'; fb.prompt('notes.txt');
  remotes.start();
  try {
    await until(() => !fa.connected, 'the one stopped with Esc is off', 25000);
    assert.strictEqual(fb.keys, '', 'the prompt got nothing');
    assert.strictEqual(fb.connected, true);
    fb.answer(); R('b2').live = 'working'; R('b2').quietRest = true; // answered "No" in the Claude app: main takes it back from "at a prompt"
    await until(() => !fb.connected, 'and then it is off too', 25000);
    assert.strictEqual(fb.atPrompt, '');
  } finally { remotes.stop(); }
});

test('the switch pressed while a worker is at a prompt: nothing is typed there, on or off', async () => {
  const t = tab('b1', 'worker', 'Waits');
  const { R, remotes } = setup([t], { ...OTHERS, remoteWorkers: { on: false } }, { b1: card('working') });
  const f = fakeClaude(R('b1')); R('b1').live = 'needs_approval'; f.prompt('x.txt');
  remotes.start();
  try {
    remotes.workers.set(true); await sleep(2500);
    assert.strictEqual(f.keys, '');
    const s = remotes.workers.snapshot();
    assert.strictEqual(s.status, 'connecting'); assert.match(s.detail, /Waits: Waiting: "Waits" is waiting for an approval/);
    remotes.workers.set(false); await sleep(1500);
    assert.strictEqual(f.keys, '');
    assert.strictEqual(remotes.workers.snapshot().status, 'off', 'it was never connected: nothing is owed');
    remotes.workers.set(true); f.answer(); R('b1').live = 'waiting';
    await until(() => f.connected, 'connected at its next rest');
  } finally { remotes.stop(); }
});

test('a closed tab: no more keys; reopened with its work done it is disconnected, with open work it stays', async () => {
  const t = tab('b1', 'worker', 'Closed'), cards = { b1: card('working') };
  const { state, R, remotes } = setup([t], OTHERS, cards);
  const f = fakeClaude(R('b1')); remotes.start(); remotes.spawned(t); launched(R('b1'), f);
  try {
    await until(() => remotes.workers.snapshot().connected === 1, 'connected');
    state.tabs = []; remotes.sync();
    assert.strictEqual(remotes.worker('b1'), null);
    cards.b1 = card('done'); await sleep(1500);
    assert.strictEqual(f.keys, '', 'a closed tab gets nothing');
    const again = { ...t }; assert.strictEqual(again.rcUp, true);
    state.tabs = [again];
    assert.deepStrictEqual(remotes.args(again), []);
    const g = fakeClaude(R('b1'), { connected: true }); remotes.spawned(again);
    await until(() => !g.connected && !again.rcUp, 'disconnected');
  } finally { remotes.stop(); }
});

test('the roles: the old Assistant stays connected as a worker with open work; a connected worker that becomes the Assistant follows that switch', async () => {
  const A = tab('b1', 'assistant', 'Old'), B = { ...tab('b2', 'worker', 'New'), rcUp: true };
  const { state, R, remotes } = setup([A, B], { remoteControl: { on: false, owed: false } }, { b1: card('working'), b2: card('working') });
  const a = fakeClaude(R('b1')), b = fakeClaude(R('b2'), { connected: true });
  a.connect(); b.say('/remote-control is active · Continue here');
  remotes.start();
  try {
    await until(() => remotes.assistant.snapshot().status === 'active' && remotes.workers.snapshot().connected === 1, 'both');
    A.role = 'worker'; B.role = 'assistant'; remotes.assistantMoved(A);
    await until(() => remotes.assistant.snapshot().status === 'active' && remotes.workers.snapshot().connected === 1, 'both again');
    assert.ok(a.connected && b.connected);
    remotes.assistant.set(false); await until(() => !b.connected, 'the Assistant\'s switch is off');
    assert.strictEqual(a.connected, true);
    B.role = 'worker'; A.role = 'assistant'; remotes.assistantMoved(B); // a connected worker, and the Assistant's switch is off
    assert.deepStrictEqual(state.remoteAssistant, { on: false, owed: true });
    await until(() => !a.connected, 'so it is disconnected');
  } finally { remotes.stop(); }
});

test('when a worker is wanted: open work, or still in the middle of a turn; not after it is done and rests', () => {
  const T = 10_000_000, r = (live, o = {}) => ({ proc: {}, live, rcWant: true, restAt: T, ...o }), done = card('done', T), late = T + 60_000;
  for (const s of ['working', 'needs_input', 'blocked', 'idle']) assert.strictEqual(W.wants(r('waiting', { rcWant: false }), card(s), 0, late), true, s);
  assert.strictEqual(W.wants(r('waiting'), done, 0, T + 500), true, 'a moment longer: a follow-up often comes right away');
  assert.strictEqual(W.wants(r('waiting'), done, 0, late), false);
  for (const l of ['working', 'starting', 'needs_approval']) {
    assert.strictEqual(W.wants(r(l), done, 0, late), true, l + ': a finished card, but still busy: as it was');
    assert.strictEqual(W.wants(r(l, { rcWant: false }), done, 0, late), false, l + ': and not connected for that either');
    assert.strictEqual(W.wants(r(l, { quietRest: true }), done, 0, late), false, l + ' in name only, after an Esc');
  }
  assert.strictEqual(W.wants(r('waiting', { rcWant: false }), done, 1, late), true, 'a message on its way is new work');
});

test('when a message waits for the connection, and when not', () => {
  const r = { proc: {}, ready: true, live: 'waiting', queue: ['x'] }, on = { on: true, status: 'connecting', broken: false };
  assert.strictEqual(W.holdsMessage(r, { ...on, now: 1000 }), true);
  for (let t = 3000; t < 1000 + W.FIRST_MS; t += 2000) W.holdsMessage(r, { ...on, now: t });
  assert.strictEqual(W.holdsMessage(r, { ...on, now: 1000 + W.FIRST_MS }), false, 'never longer than that');
  assert.strictEqual(W.holdsMessage(r, { ...on, now: 1000 + W.FIRST_MS + 2000 }), false);
  assert.strictEqual(W.holdsMessage(r, { ...on, now: 900_000 }), true, 'a later message again');
  for (const o of [{ on: false }, { status: 'active' }, { broken: true }]) assert.strictEqual(W.holdsMessage(r, { ...on, ...o, now: 900_000 }), false);
  assert.strictEqual(W.holdsMessage({ ...r, live: 'working' }, { ...on, now: 1 }), false);
});

test('the one switch says what is going on', () => {
  const w = (name, status, o = {}) => ({ name, status, detail: '', running: true, ...o });
  assert.strictEqual(W.summary(true, [], 0).status, 'active');
  assert.strictEqual(W.summary(true, [w('A', 'active'), w('B', 'connecting')], 0).status, 'connecting');
  assert.strictEqual(W.summary(true, [w('A', 'active'), w('B', 'connecting', { running: false })], 0).status, 'active', 'a paused one does not count');
  assert.strictEqual(W.summary(true, [w('A', 'failed', { detail: 'no login' })], 0).status, 'failed');
  assert.strictEqual(W.summary(false, [w('A', 'disconnecting')], 0).status, 'disconnecting');
  assert.strictEqual(W.summary(false, [w('A', 'off')], 0).status, 'off');
});
