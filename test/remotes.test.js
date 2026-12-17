// Remote Control on the Team Lead and the Assistant (src/remotes.js, src/remote.js): two switches that never touch
// each other, the Assistant's role moving between tabs, and no other tab ever typed into (test/helpers/fake-remote.js).
const test = require('node:test');
const assert = require('node:assert');
const { fakeClaude, until, setup, tab } = require('./helpers/fake-remote');

const OFF = { remoteWorkers: { on: false } }; // the workers have their own switch: test/worker-remote.test.js

test('the Assistant is on unless turned off; names for the phone; other tabs never get the flag', () => {
  const L = tab('a1', 'lead', 'Team Lead'), A = tab('a2', 'assistant', 'My helper'), W = tab('a3', 'worker', 'Some work');
  const { remotes, started, state } = setup([L, A, W], { remoteControl: { on: true, owed: false }, ...OFF });
  assert.deepStrictEqual(remotes.args(L), ['--remote-control', 'Claude HQ - Team Lead']);
  assert.deepStrictEqual(remotes.args(A), ['--remote-control', 'Claude HQ - Assistant']);
  assert.deepStrictEqual(remotes.args(W), []);
  remotes.kick();
  assert.deepStrictEqual(started, ['a1', 'a2'], 'both start by themselves after HQ starts');
  state.remoteAssistant = { on: false, owed: false };
  assert.deepStrictEqual(remotes.args(A), []);
  assert.deepStrictEqual(remotes.args(L), ['--remote-control', 'Claude HQ - Team Lead']);
});

test('the lead keeps its own default: off until the manager turns it on', () => {
  const L = tab('a1', 'lead', 'Team Lead');
  const { remotes, started } = setup([L]);
  assert.deepStrictEqual(remotes.args(L), []);
  remotes.kick();
  assert.deepStrictEqual(started, []);
});

test('each switch acts on its own tab only, and off then on again really reconnects', async () => {
  const L = tab('a1', 'lead', 'Team Lead'), A = tab('a2', 'assistant', 'Assistant'), W = tab('a3', 'worker', 'Work');
  const { state, R, remotes, logs } = setup([L, A, W], { remoteControl: { on: true, owed: false }, ...OFF });
  const l = fakeClaude(R('a1')), a = fakeClaude(R('a2')), w = fakeClaude(R('a3'));
  remotes.start();
  try {
    l.connect(); a.connect(); // what the launch flag does
    await until(() => remotes.lead.snapshot().status === 'active' && remotes.assistant.snapshot().status === 'active', 'both active');
    assert.strictEqual(l.keys + a.keys, '');
    remotes.assistant.set(false);
    await until(() => remotes.assistant.snapshot().status === 'off', 'the Assistant is off');
    assert.strictEqual(a.connected, false);
    assert.deepStrictEqual(state.remoteAssistant, { on: false, owed: false });
    assert.strictEqual(l.keys, '', 'nothing typed into the lead');
    assert.strictEqual(remotes.lead.snapshot().status, 'active');
    remotes.assistant.set(true); // the old "is active" line is still on its screen
    await until(() => a.connected, 'the Assistant is connected again');
    await until(() => remotes.assistant.snapshot().status === 'active', 'and shows it');
    const before = a.keys;
    remotes.lead.set(false);
    await until(() => remotes.lead.snapshot().status === 'off', 'the lead is off');
    assert.strictEqual(l.connected, false);
    assert.strictEqual(a.keys, before, 'nothing typed into the Assistant');
    assert.strictEqual(a.connected, true);
    assert.strictEqual(w.keys, '', 'nothing typed into a worker');
    assert.ok(!logs.some((x) => /claude\.ai|https?:/.test(x)), 'no session link in the log');
  } finally { remotes.stop(); }
});

test('the role moves to another tab: the old tab is disconnected, the new one connected, the lead untouched', async () => {
  const L = tab('a1', 'lead', 'Team Lead'), A = tab('a2', 'assistant', 'Old'), B = tab('a3', 'worker', 'New');
  const { R, remotes, state } = setup([L, A, B], { remoteControl: { on: true, owed: false }, ...OFF });
  const l = fakeClaude(R('a1')), a = fakeClaude(R('a2')), b = fakeClaude(R('a3'));
  remotes.start();
  try {
    l.connect(); a.connect();
    await until(() => remotes.assistant.snapshot().status === 'active', 'active');
    A.role = 'worker'; B.role = 'assistant';
    remotes.assistantMoved(A);
    assert.strictEqual(A.rcUp, true);
    await until(() => !a.connected && b.connected && !A.rcUp, 'moved');
    await until(() => remotes.assistant.snapshot().status === 'active', 'active on the new tab');
    B.role = 'worker'; // "Stop being the Assistant"
    remotes.assistantMoved(B);
    await until(() => !b.connected && !B.rcUp, 'the last one is off too');
    assert.deepStrictEqual(remotes.args(B), []);
    assert.strictEqual(l.keys, ''); assert.strictEqual(l.connected, true);
    assert.strictEqual(remotes.assistant.snapshot().on, true, 'the switch stays on for the next Assistant');
    assert.ok(!state.remoteAssistant || state.remoteAssistant.on !== false);
  } finally { remotes.stop(); }
});

test('a disconnect still owed survives a restart of HQ and waits for that tab to start', async () => {
  const W = { ...tab('a2', 'worker', 'Was the Assistant'), rcOwed: true };
  const { R, remotes, started } = setup([tab('a1', 'lead', 'Team Lead'), W], OFF); // rcOwed: as 0.20.x saved it
  remotes.start(); remotes.kick();
  try {
    assert.deepStrictEqual(started, [], 'the old tab is not started for it');
    const w = fakeClaude(R('a2'), { connected: true });
    remotes.spawned(W);
    await until(() => !w.connected && !W.rcOwed && !W.rcUp, 'disconnected');
  } finally { remotes.stop(); }
});

test('a tab whose switch was already off owes nothing when it loses the role', () => {
  const A = tab('a2', 'assistant', 'A');
  const { R, remotes } = setup([A], { remoteAssistant: { on: false, owed: false }, ...OFF });
  const a = fakeClaude(R('a2'));
  A.role = 'worker'; remotes.assistantMoved(A);
  assert.ok(!A.rcUp); assert.strictEqual(a.keys, '');
});
