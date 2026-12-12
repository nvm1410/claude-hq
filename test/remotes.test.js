// Remote Control on the Team Lead and the Assistant (src/remotes.js, src/remote.js): two switches that never touch
// each other, the Assistant's role moving between tabs, and no other tab ever typed into. Each tab is a fake Claude
// that draws an input box on a real headless screen and answers /remote-control the way Claude Code does.
const test = require('node:test');
const assert = require('node:assert');
const { createScreen } = require('../src/screen');
const { createRemotes } = require('../src/remotes');

const RULE = '─'.repeat(100);
function fakeClaude(r, { connected = false, name = 'x' } = {}) {
  const f = { connected, keys: '', enters: 0 };
  let box = '', panel = false, up = false; // the panel as Claude Code 2.1.346 draws it, opened on "Continue"
  const lines = [];
  const draw = () => {
    const hint = box === '/remote-control' ? '❯ /remote-control      ' + (f.connected ? 'Disconnect Remote Control' : 'Control this session from your phone or claude.ai/code') : '';
    const body = panel ? [...lines, ' Remote Control', (up ? ' ❯' : '  ') + ' Disconnect this session', '   Show QR code', (up ? '  ' : ' ❯') + ' Continue', ' ↑/↓ to navigate · enter to select · esc to close'] : [...lines, RULE, '❯ ' + box, RULE, hint];
    r.screen.write('\x1b[2J\x1b[H' + body.join('\r\n') + (panel ? '' : `\x1b[${lines.length + 2};${3 + box.length}H`));
  };
  f.say = (l) => { lines.push(l); draw(); };
  f.connect = () => { f.connected = true; f.say('/remote-control is active · Continue here, on your phone, or at https://claude.ai/code/x'); };
  r.proc = { write(d) {
    f.keys += d;
    if (panel && d === '\x1b[A') up = true;
    else if (d === '\r') {
      f.enters++;
      if (panel) { panel = false; f.connected = false; f.say('  ⎿  Remote Control disconnected.'); }
      else if (box === '/remote-control') { box = ''; if (f.connected) { panel = true; up = false; } else return f.connect(); }
    } else if (/^\x7f+$/.test(d)) box = box.slice(0, -d.length); else box += d;
    draw();
  } };
  r.screen = createScreen(110, 30); r.ready = true; r.live = 'waiting'; r.queue = [];
  draw();
  return f;
}
async function until(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) assert.fail('timed out: ' + what); await new Promise((r) => setTimeout(r, 50)); }
}
function setup(tabs, extra = {}) {
  const state = { tabs, ...extra }, rt = new Map(), logs = [], started = [];
  const R = (id) => { if (!rt.has(id)) rt.set(id, { proc: null, queue: [] }); return rt.get(id); };
  const remotes = createRemotes({ log: (...a) => logs.push(a.join(' ')), getState: () => state, R, save() {}, changed() {}, push() {},
    startPty: (t) => { started.push(t.id); }, flush() {}, dev: false });
  return { state, R, remotes, logs, started };
}
const tab = (id, role, name) => ({ id, role, name });

test('the Assistant is on unless turned off; names for the phone; other tabs never get the flag', () => {
  const L = tab('a1', 'lead', 'Team Lead'), A = tab('a2', 'assistant', 'My helper'), W = tab('a3', 'worker', 'Some work');
  const { remotes, started, state } = setup([L, A, W], { remoteControl: { on: true, owed: false } });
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
  const { state, R, remotes, logs } = setup([L, A, W], { remoteControl: { on: true, owed: false } });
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
  const { R, remotes, state } = setup([L, A, B], { remoteControl: { on: true, owed: false } });
  const l = fakeClaude(R('a1')), a = fakeClaude(R('a2')), b = fakeClaude(R('a3'));
  remotes.start();
  try {
    l.connect(); a.connect();
    await until(() => remotes.assistant.snapshot().status === 'active', 'active');
    A.role = 'worker'; B.role = 'assistant';
    remotes.assistantMoved(A);
    assert.strictEqual(A.rcOwed, true);
    await until(() => !a.connected && b.connected && !A.rcOwed, 'moved');
    await until(() => remotes.assistant.snapshot().status === 'active', 'active on the new tab');
    remotes.sync(); assert.strictEqual(remotes.formerCount(), 0);
    B.role = 'worker'; // "Stop being the Assistant"
    remotes.assistantMoved(B);
    await until(() => !b.connected && !B.rcOwed, 'the last one is off too');
    assert.deepStrictEqual(remotes.args(B), []);
    assert.strictEqual(l.keys, ''); assert.strictEqual(l.connected, true);
    assert.strictEqual(remotes.assistant.snapshot().on, true, 'the switch stays on for the next Assistant');
    assert.ok(!state.remoteAssistant || state.remoteAssistant.on !== false);
  } finally { remotes.stop(); }
});

test('a disconnect still owed survives a restart of HQ and waits for that tab to start', async () => {
  const W = { ...tab('a2', 'worker', 'Was the Assistant'), rcOwed: true };
  const { R, remotes, started } = setup([tab('a1', 'lead', 'Team Lead'), W]);
  remotes.start(); remotes.kick();
  try {
    assert.deepStrictEqual(started, [], 'the old tab is not started for it');
    const w = fakeClaude(R('a2'), { connected: true });
    remotes.spawned(W);
    await until(() => !w.connected && !W.rcOwed, 'disconnected');
  } finally { remotes.stop(); }
});

test('a tab whose switch was already off owes nothing when it loses the role', () => {
  const A = tab('a2', 'assistant', 'A');
  const { R, remotes } = setup([A], { remoteAssistant: { on: false, owed: false } });
  const a = fakeClaude(R('a2'));
  A.role = 'worker'; remotes.assistantMoved(A);
  assert.ok(!A.rcOwed); assert.strictEqual(a.keys, '');
});
