// Which Windows notifications a session causes (src/notices.js), through the real setLive, hooks and card notes of main.js
const test = require('node:test'), assert = require('node:assert');
const { partOf } = require('./helpers/part-of');
const notices = require('../src/notices');
const ready = require('../src/ready');

// the real setLive with a pretend window; said = the notifications
function bench(role = 'worker', o = {}) {
  const r = { queue: [], live: 'starting' }, said = [], tab = { id: 't', name: 'One', role };
  const set = partOf('main.js', 'function setLive(', { R: () => r, notices, push: () => {}, flushQueue: () => {}, setTimeout: () => {}, win: { isFocused: () => !!o.focused }, state: { board: { t: { headline: 'H' } } }, notify: (...a) => said.push(a[0]), askNotice: (t) => [t.name + ' needs your approval'] });
  const hook = (e) => (e.hook_event_name === 'PermissionRequest' ? set(tab, 'needs_approval', notices.askKey(e)) : set(tab, 'needs_approval'));
  return { r, said, tab, set: (l) => set(tab, l), ask: (cmd) => hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: cmd } }), remind: () => hook({ hook_event_name: 'Notification' }) };
}
const snap = (...rows) => ({ rows, x: 0, y: 0, cells: [] });
const question = (q, w = 0) => snap('─'.repeat(40), ...(w ? [q.slice(0, w), q.slice(w)] : [q]), '❯ 1. Yes', '  2. No', '', 'Esc to cancel');
const NONE = snap('* Working…', 'some text');

test('a worker that finished makes no notification; the Team Lead and the Assistant do, in the background only', () => {
  for (const [role, want] of [['worker', []], [undefined, []], ['lead', ['One finished']], ['assistant', ['One finished']]]) {
    const b = bench(role); b.set('working'); b.set('waiting'); assert.deepStrictEqual(b.said, want, String(role));
    const f = bench(role, { focused: true }); f.set('working'); f.set('waiting'); assert.deepStrictEqual(f.said, []);
  }
});
test('a worker that needs input or is blocked makes no notification, the Assistant does, unless skipped', () => {
  const said = [], opts = (skip) => partOf('main.js', 'const delivery = createDelivery(', { createDelivery: (x) => x, notices, ready, skipped: { isSkipped: () => skip }, notify: (...a) => said.push(a[0]), R: 0, log: 0, queueChanged: 0, flushQueue: 0 }, { end: '\n});', wrap: (s) => s.replace('const delivery = ', '').replace(/;$/, '') });
  for (const status of ['needs_input', 'blocked']) for (const role of ['worker', undefined]) opts(false).notify({ name: 'W', role }, { status, needs: 'x' });
  assert.deepStrictEqual(said, []);
  opts(false).notify({ name: 'A', role: 'assistant' }, { status: 'needs_input', needs: 'x' }); opts(false).notify({ name: 'A', role: 'assistant' }, { status: 'blocked', needs: 'x' });
  opts(true).notify({ name: 'A', role: 'assistant' }, { status: 'blocked', needs: 'x' });
  opts(false).notify({ name: 'A', role: 'assistant' }, ready.put({}, ready.make({ on_yes: 'x' }))); // ready for review waits on the Board, without a notification
  assert.deepStrictEqual(said, ['A: needs you', 'A: blocked']);
});
test('a question only the manager can answer makes one for any session', () => {
  for (const role of ['worker', 'lead', 'assistant']) { const b = bench(role, { focused: true }); b.remind(); assert.deepStrictEqual(b.said, ['One needs your approval'], role); }
});
test('the same question still on the screen: once, whatever the hooks say', () => {
  const b = bench(); b.ask('rm x'); assert.strictEqual(b.said.length, 1);
  for (let i = 0; i < 4; i++) { notices.look(b.r, question('Run rm x?')); b.set('working'); notices.look(b.r, question('Run rm x?', i + 3)); b.remind(); }
  b.set('working'); b.ask('rm x'); assert.strictEqual(b.said.length, 1);
  notices.look(b.r, NONE); notices.look(b.r, NONE); b.set('working'); b.remind(); // needs_approval and no list of answers HQ can read: still there
  assert.strictEqual(b.said.length, 1);
});
test('the same question again right after its answer makes one again: after the manager\'s key, or after its step ran', () => {
  for (const how of [(b) => notices.answered(b.r), (b) => notices.answered(b.r, { tool_name: 'Bash', tool_input: { command: 'rm x' } })]) {
    const b = bench(); b.ask('rm x'); notices.look(b.r, question('Run rm x?')); how(b); b.set('working'); b.remind();
    assert.strictEqual(b.said.length, 1, 'only a reminder: it does not say that it is another one');
    b.set('working'); b.ask('rm x'); assert.strictEqual(b.said.length, 2);
    b.set('working'); b.ask('rm x'); assert.strictEqual(b.said.length, 2, 'once for the second one too');
  }
  const c = bench(); c.ask('rm x'); notices.answered(c.r, { tool_name: 'Bash', tool_input: { command: 'ls' } }); c.set('working'); c.ask('rm x');
  assert.strictEqual(c.said.length, 1, 'a helper\'s other step is no answer');
  notices.answered({}); // nothing asked
});
test('main.js: a key that answers, and a step that ran, count as the answer', () => {
  const seen = [], r = { live: 'needs_approval', startUp: true, proc: { write: () => {} } }, no = () => {};
  const keys = partOf('main.js', 'function managerKeys(', { R: () => r, notices: { answered: () => seen.push(1) }, notTyping: () => false, typing: { hold: () => false }, remotes: { hold: () => false }, setLive: no });
  for (const k of ['x', '\x1b[A', '2']) keys({ id: 't' }, k);
  assert.strictEqual(seen.length, 1);
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/main.js'), 'utf8');
  assert.match(src, /if \(evn === 'PostToolUse' \|\| evn === 'PostToolUseFailure'\) notices\.answered\(r, ev\)/);
});
test('the next question makes one again', () => {
  const a = bench(); a.ask('rm x'); a.set('working'); a.ask('rm y'); assert.strictEqual(a.said.length, 2, 'another command, at once');
  const b = bench(); b.ask('rm x'); notices.look(b.r, question('Run rm x?')); b.set('working');
  notices.look(b.r, NONE); b.remind(); assert.strictEqual(b.said.length, 1, 'one look can meet a redraw');
  b.set('working'); notices.look(b.r, question('Run rm x?')); notices.look(b.r, NONE); b.remind(); assert.strictEqual(b.said.length, 1, 'two looks in a row');
  b.set('working'); notices.look(b.r, NONE); notices.look(b.r, NONE); b.ask('rm x'); assert.strictEqual(b.said.length, 2, 'the same command later on');
  const c = bench(); c.ask('rm x'); notices.look(c.r, question('Run rm x?')); c.set('working'); notices.look(c.r, question('Fetch y?')); c.remind(); assert.strictEqual(c.said.length, 2, 'another one in its place');
});
test('a question no hook told about: once, and not while the manager is typing in that tab', () => {
  const r = {}; assert.strictEqual(notices.seen(r), true); assert.strictEqual(notices.seen(r), false);
  const b = bench(); assert.strictEqual(notices.seen(b.r), true); b.remind(); assert.deepStrictEqual(b.said, [], 'the hook comes later: no second one');
  const t = 1e9; assert.strictEqual(notices.seen({ lastManagerInput: t - 5000 }, { now: t }), false); assert.strictEqual(notices.seen({ lastManagerInput: t - 61000 }, { now: t }), true);
});
// the real lookForPrompts, a look every 2 s on a clock the test moves; the manager's key: r.lastManagerInput
async function start(steps) {
  let now = 1e9;
  const r = { proc: {}, live: 'starting', lastOut: 0, screen: { settle: async () => {}, snap: () => r.snap } }, said = [], t = { id: 't', name: 'One', role: 'worker' };
  const look = partOf('main.js', 'async function lookForPrompts(', { promptBusy: false, prompting: new Map(), devPrompts: new Map(), tabById: () => t, state: { tabs: [t] }, rt: new Map([['t', r]]), Date: { now: () => now }, notices: { ...notices, seen: (x, o) => notices.seen(x, { ...o, now }) },
    waitingPrompt: (_r, s) => { const p = require('../src/prompt-watch').readPrompt(s.rows); return p && { text: p.text, options: p.options }; }, answeredElsewhere: () => false, log: () => {}, setLive: () => {}, notify: () => said.push(now), askNotice: () => [], PROMPT_TELL_MS: 1e12, PROMPT_GAP_MS: 0, push: () => {} });
  const out = [];
  for (const [what, s, key] of steps) { if (key) r.lastManagerInput = now; r.snap = typeof what === 'string' ? question(what) : what; for (let i = 0; i < s; i += 2) { await look(); now += 2000; } out.push(said.length); }
  return out;
}
test('a second start question right after the first: one notification, a minute after the manager\'s last key', async () => {
  assert.deepStrictEqual(await start([['Trust this folder?', 20], ['New MCP servers found?', 58, true], ['New MCP servers found?', 10], ['New MCP servers found?', 600]]), [1, 1, 2, 2]);
  assert.deepStrictEqual(await start([['Trust this folder?', 20], ['New MCP servers found?', 30, true], [NONE, 200]]), [1, 1, 1], 'answered in time: none');
  assert.deepStrictEqual(await start([['Goes on in 60 s?', 20], ['Goes on in 40 s?', 20], ['Goes on in 20 s?', 200]]), [1, 1, 1], 'its text changes by itself: once');
});
test('main.js: the hook says which question it is, the screen is looked at, a new start forgets', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/main.js'), 'utf8');
  assert.match(src, /case 'PermissionRequest':\s+setLive\(tab, 'needs_approval', notices\.askKey\(ev\)\)/);
  assert.match(src, /r\.screen && r\.asked\) \{ await r\.screen\.settle\(\); if \(r\.screen\) notices\.look\(r, r\.screen\.snap\(\)\)/);
  assert.match(src, /r\.quietIdle = false; r\.asked = null; idleNote\.started/);
  assert.strictEqual(notices.askKey({}), ''); assert.notStrictEqual(notices.askKey({ tool_name: 'A', tool_input: 1 }), notices.askKey({ tool_name: 'A', tool_input: 2 }));
});
