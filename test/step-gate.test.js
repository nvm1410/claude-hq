// No key of HQ's lands in a permission prompt that comes up while it types /remote-control (src/step-gate.js, src/remote.js).
// The fake Claude's screen reaches HQ 15 or 40 ms late, as a real one does, and the prompt comes at the worst moment.
const test = require('node:test');
const assert = require('node:assert');
const { fakeClaude, until, setup, tab } = require('./helpers/fake-remote');
const gate = require('../src/step-gate');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const working = { status: 'working' }, done = { status: 'done', updatedAt: 1 };
const permission = (r, ev = {}) => { gate.hook(r, { hook_event_name: 'PermissionRequest', ...ev }); r.live = 'needs_approval'; r.permSeq = (r.permSeq || 0) + 1; r.lastHookAt = Date.now(); };
// a worker that HQ is about to connect (its card is open) or to disconnect (done)
function worker(kind, delay) {
  const t = tab('a1', 'worker', 'Bakery'), x = setup([t], {}, { a1: kind === 'connect' ? working : done });
  const r = x.R('a1');
  if (kind === 'disconnect') t.rcUp = true;
  const f = fakeClaude(r, { connected: kind === 'disconnect', delay });
  r.restAt = 1; x.remotes.sync();
  const c = x.remotes.worker('a1');
  if (kind === 'connect') c.again();
  c.start();
  return { ...x, t, r, f, c, stop: () => c.stop() };
}
const CASES = [['connect', 'hint'], ['disconnect', 'hint'], ['disconnect', 'panel'], ['disconnect', 'selected']];

for (const delay of [15, 40]) for (const [kind, at] of CASES) {
  test(`${kind}, a prompt right before the key for "${at}", screen ${delay} ms late: no key reaches it; what HQ typed is taken back later`, async () => {
    const w = worker(kind, delay);
    try {
      let came = false;
      w.f.before(at, () => { came = true; w.f.prompt('x.txt'); permission(w.r); }); // the prompt and its hook at the same moment
      await until(() => came, 'the moment came');
      await sleep(1500);
      assert.strictEqual(w.f.atPrompt, '', 'not one key into the prompt');
      assert.ok(w.r.rcLeft, 'HQ knows that something of its own is left there');
      // answered "No": the input box is back, HQ's text (or panel) still in it
      w.f.answer(); w.r.live = 'waiting'; gate.hook(w.r, { hook_event_name: 'Stop' }); w.r.lastHookAt = Date.now();
      await until(() => !w.r.rcLeft, 'taken back');
      await sleep(delay + 50);
      assert.strictEqual(w.f.box(), ''); assert.strictEqual(w.f.panel(), false);
      assert.deepStrictEqual(w.f.sent, []);
      w.c.again(); // (the next try would come after 15 s)
      await until(() => w.f.connected === (kind === 'connect'), 'and the next try works');
    } finally { w.stop(); }
  });
}

test('a tool about to ask: Claude Code gets its answer only after HQ\'s last key, and HQ takes back what it typed at once', async () => {
  for (const [kind, at] of CASES) {
    const w = worker(kind, 40);
    try {
      let asked = 0, box = null;
      w.f.before(at, async () => {
        gate.hook(w.r, { hook_event_name: 'PreToolUse', tool_use_id: 't1', agent_id: 'b' }); w.r.lastHookAt = Date.now();
        const t0 = Date.now(); await gate.wait(w.r); asked = Date.now() - t0 + 1;
        box = [w.f.box(), w.f.panel()];
        w.f.prompt('x.txt'); permission(w.r, { agent_id: 'b' });
      });
      await until(() => asked, 'the tool got its answer');
      assert.ok(asked < gate.WAIT_MS, 'soon: ' + asked);
      assert.deepStrictEqual(box, ['', false], at + ': nothing left when the prompt comes');
      await sleep(1200);
      assert.strictEqual(w.f.atPrompt, ''); assert.ok(!w.r.rcLeft);
    } finally { w.stop(); }
  }
});

test('a turn that starts by itself: HQ stops, takes its text back and tries again after it', async () => {
  const w = worker('connect', 15);
  try {
    w.f.before('hint', () => { gate.hook(w.r, { hook_event_name: 'UserPromptSubmit' }); w.r.live = 'working'; w.r.lastHookAt = Date.now(); });
    await until(() => w.f.keys.includes('\x7f'), 'taken back');
    await sleep(300);
    assert.strictEqual(w.f.box(), ''); assert.strictEqual(w.f.enters, 0); assert.ok(!w.r.rcLeft);
  } finally { w.stop(); }
});

test('the same right after the first key, before it is drawn', async () => {
  const w = worker('connect', 40);
  try {
    const write = w.r.proc.write; let once = true;
    w.r.proc.write = (d) => { write(d); if (once) { once = false; gate.hook(w.r, { hook_event_name: 'UserPromptSubmit' }); w.r.live = 'working'; w.r.lastHookAt = Date.now(); } };
    await until(() => !once && !w.r.rcTyping, 'done typing');
    assert.strictEqual(w.f.box(), ''); assert.ok(!w.r.rcLeft); assert.strictEqual(w.f.enters, 0);
  } finally { w.stop(); }
});

test('HQ does not even start while a step may still bring its prompt up, right after a hook, or at a prompt', async () => {
  for (const before of [(r) => gate.hook(r, { hook_event_name: 'PreToolUse', tool_use_id: 't', agent_id: 'b' }), (r) => { r.lastHookAt = Date.now() + 1000; }, (r) => { r.live = 'needs_approval'; }]) {
    const w = worker('connect', 0);
    try { before(w.r); await sleep(1300); assert.strictEqual(w.f.keys, ''); } finally { w.stop(); }
  }
});

test('the manager\'s keys held while HQ typed: passed on after it, but never into a prompt that came up', async () => {
  for (const asks of [false, true]) {
    const w = worker('connect', 15);
    try {
      w.f.before('hint', () => { assert.ok(w.remotes.hold('a1', 'hi')); if (asks) { w.f.prompt('x.txt'); permission(w.r); } });
      await until(() => w.f.keys.includes('/remote-control') && !w.r.rcTyping, 'done typing');
      await sleep(200);
      assert.strictEqual(w.f.keys.includes('hi'), !asks); assert.strictEqual(w.f.atPrompt, '');
    } finally { w.stop(); }
  }
});

test('text the manager added behind what HQ left is theirs: not a key', async () => {
  const w = worker('connect', 0);
  try {
    w.f.before('hint', () => { w.f.prompt('x.txt'); permission(w.r); });
    await until(() => w.r.rcLeft, 'left there');
    w.f.answer(); w.r.proc.write(' my own words'); w.r.live = 'waiting'; w.f.keys = '';
    w.r.lastHookAt = 0; w.r.rcLeft.at -= 60_000;
    await until(() => !w.r.rcLeft, 'given up');
    assert.strictEqual(w.f.box(), '/remote-control my own words'); assert.strictEqual(w.f.keys, '');
  } finally { w.stop(); }
});

test('text the manager put in front of it is theirs too', async () => {
  const w = worker('connect', 0);
  try {
    w.f.before('hint', () => { w.f.prompt('x.txt'); permission(w.r); });
    await until(() => w.r.rcLeft, 'left there');
    w.f.answer(); w.f.draft('my own words /remote-control', 13); w.r.live = 'waiting'; w.f.keys = '';
    w.r.lastHookAt = 0; w.r.rcLeft.at -= 60_000;
    await until(() => !w.r.rcLeft, 'given up');
    await sleep(1500);
    assert.strictEqual(w.f.box(), 'my own words /remote-control'); assert.strictEqual(w.f.keys, '');
  } finally { w.stop(); }
});

const LONG = 'Please look at the login page again, the button is too small on a phone and the text under it ends in the middle of a word.';
for (const [what, text, at] of [['the cursor in the middle', 'Please look at the login page again', 12], ['the command would wrap onto a second row', LONG.slice(0, 90), 90], ['two rows, the cursor in the first', LONG, 30], ['two rows, the cursor at the end', LONG, LONG.length], ['one letter', 'x', 1]]) {
  test(`an unsent draft (${what}): not a key, connecting or disconnecting; once it is gone HQ goes on`, async () => {
    for (const kind of ['connect', 'disconnect']) {
      const t = tab('a1', 'worker', 'Bakery'), x = setup([t], {}, { a1: kind === 'connect' ? working : done }), r = x.R('a1');
      if (kind === 'disconnect') t.rcUp = true;
      const f = fakeClaude(r, { connected: kind === 'disconnect', delay: 15 }); f.draft(text, at);
      r.restAt = 1; x.remotes.sync();
      const c = x.remotes.worker('a1'); if (kind === 'connect') c.again();
      c.start();
      try {
        await sleep(2500); // two or more looks
        assert.strictEqual(f.keys, '', kind); assert.strictEqual(f.box(), text); assert.match(c.snapshot().detail, /unsent text/);
        f.draft('');
        await until(() => f.connected === (kind === 'connect'), kind + ' once the box is empty');
        assert.deepStrictEqual(f.sent, []);
      } finally { c.stop(); }
    }
  });
}

test('a draft that comes between HQ\'s look and its first key: not a key', async () => {
  const w = worker('connect', 0);
  try {
    const term = w.r.screen.term, write = term.write; let once = true;
    term.write = (d, cb) => { if (d === '' && cb && w.r.rcTyping && once) { once = false; w.f.draft('wait, first this', 5); } return write(d, cb); };
    await until(() => !once, 'HQ was about to type'); await sleep(500);
    assert.strictEqual(w.f.keys, ''); assert.strictEqual(w.f.box(), 'wait, first this');
  } finally { w.stop(); }
});

test('which steps may still ask: until their result, the end of the turn or of the agent, or two minutes', () => {
  const r = {}, T = 1_000_000, h = (e, id, agent) => gate.hook(r, { hook_event_name: e, tool_use_id: id, agent_id: agent }, T);
  assert.strictEqual(gate.mayAsk(r, T), false);
  h('PreToolUse', 'a'); h('PreToolUse', 'b'); h('PostToolUse', 'a'); assert.strictEqual(gate.mayAsk(r, T), true);
  h('PostToolUseFailure', 'b'); assert.strictEqual(gate.mayAsk(r, T), false);
  h('PreToolUse', 'c', 'agent1'); h('Stop'); assert.strictEqual(gate.mayAsk(r, T), true, 'an agent goes on after the turn');
  h('SubagentStop', null, 'agent2'); assert.strictEqual(gate.mayAsk(r, T), true);
  h('SubagentStop', null, 'agent1'); assert.strictEqual(gate.mayAsk(r, T), false);
  h('PreToolUse', 'd'); assert.strictEqual(gate.mayAsk(r, T + gate.ASK_MS - 1), true); assert.strictEqual(gate.mayAsk(r, T + gate.ASK_MS), false);
  h('PreToolUse', 'e'); gate.started(r); assert.strictEqual(gate.mayAsk(r, T), false);
  assert.strictEqual(r.hooks, 10, 'every hook counts');
});

test('main: the hooks are registered, the answer to PreToolUse waits, and stays empty', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/main.js'), 'utf8').replace(/\r\n/g, '\n');
  for (const e of ['PreToolUse', 'PostToolUseFailure', 'SubagentStop']) assert.ok(src.includes(e + ': hook()'), e);
  assert.ok(/out = onHook\(tab, ev\);\n\s+if \(ev && ev\.hook_event_name === 'PreToolUse'\) await stepGate\.wait\(R\(tab\.id\)\);/.test(src));
  assert.ok(!/permissionDecision|hookSpecificOutput/.test(src));
});
