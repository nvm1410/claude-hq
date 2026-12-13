// Tests for src/idle-note.js (a worker idle for 10 minutes while its card says working), with the fake worker's clock.
// Run: node --test. The Stop events have the form Claude Code 2.1.346 sends (recorded 13 Dec 2026).
const test = require('node:test');
const assert = require('node:assert');
const { fakeWorker } = require('./helpers/fake-worker');

const MIN = 60_000;
const SHELL = { id: 'be9ygmpm5', type: 'shell', status: 'running', description: 'the build', command: 'npm run build' };
const CRON = { id: '15487ae8', schedule: '22 21 13 12 *', recurring: false, prompt: 'look again' };

test('idle for 10 minutes with a working card: the Team Lead is told once, with the headline', async (t) => {
  const w = fakeWorker(t), t0 = w.now;
  await w.turnEnds();
  await w.wait(9.9 * MIN); assert.strictEqual(w.idleNotes.length, 0, 'not before');
  await w.wait(0.2 * MIN); assert.strictEqual(w.idleNotes.length, 1);
  assert.ok(w.idleNotes[0].at - t0 < 10 * MIN + 5000);
  assert.match(w.idleNotes[0].text, /Worker "Deep" \(opus\) has been idle for 10 minutes, its card still says working: Loading faster\. Nothing of its own runs in the background\./);
  await w.wait(90 * MIN); assert.strictEqual(w.idleNotes.length, 1, 'once per stop');
});

test('a new turn that stops the same way is told again, 10 minutes after that stop', async (t) => {
  const w = fakeWorker(t);
  await w.turnEnds(); await w.wait(11 * MIN);
  w.turnStarts(); await w.wait(30 * MIN); assert.strictEqual(w.idleNotes.length, 1, 'not while it works');
  await w.turnEnds(); await w.wait(9.9 * MIN); assert.strictEqual(w.idleNotes.length, 1);
  await w.wait(0.2 * MIN); assert.strictEqual(w.idleNotes.length, 2);
});

test('a card on done, needs input or blocked sends only its own note', async (t) => {
  for (const s of ['done', 'needs_input', 'blocked', 'idle']) {
    const w = fakeWorker(t);
    w.board(s, s === 'needs_input' ? 'Pick one' : ''); await w.turnEnds(); await w.wait(30 * MIN);
    assert.strictEqual(w.idleNotes.length, 0, s);
  }
});

test('something of its own still going: no note; when that ends without a new card, 10 minutes later', async (t) => {
  for (const left of [{ background_tasks: [SHELL], session_crons: [] }, { background_tasks: [], session_crons: [CRON] }]) {
    const w = fakeWorker(t);
    await w.turnEnds(left); await w.wait(60 * MIN); assert.strictEqual(w.idleNotes.length, 0);
    w.turnStarts(); await w.wait(5000); await w.turnEnds(); await w.wait(10.1 * MIN); // Claude Code starts a turn when it ends
    assert.strictEqual(w.idleNotes.length, 1);
  }
});

test('a background agent\'s step is not a turn of the session', async (t) => {
  const w = fakeWorker(t);
  await w.turnEnds(); await w.wait(11 * MIN);
  w.hook('PostToolUse', { agent_id: 'a1', tool_name: 'Bash' }); await w.wait(11 * MIN);
  assert.strictEqual(w.idleNotes.length, 1);
});

test('when HQ can\'t tell about background work, the note says so instead of staying silent', async (t) => {
  const can = /HQ can't tell whether something of its own still runs in the background\./;
  const old = fakeWorker(t); await old.turnEnds({}); await old.wait(10.1 * MIN); // a Claude Code that lists nothing
  assert.match(old.idleNotes[0].text, can);
  const esc = fakeWorker(t); await esc.turnEnds(); esc.turnStarts(); esc.quiet = true; await esc.wait(10.1 * MIN); // an Esc: no Stop
  assert.strictEqual(esc.idleNotes.length, 1); assert.match(esc.idleNotes[0].text, can);
});

test('a message on its way: no note, and 10 new minutes once it is gone', async (t) => {
  const w = fakeWorker(t);
  w.box = 'the manager is writing'; // so it can't be typed
  await w.turnEnds(); w.send('Go on'); await w.wait(30 * MIN); assert.strictEqual(w.idleNotes.length, 0);
  w.r.queue.length = 0; await w.wait(9 * MIN); assert.strictEqual(w.idleNotes.length, 0);
  await w.wait(1.2 * MIN); assert.strictEqual(w.idleNotes.length, 1);
});

test('not for the Assistant, a session the manager opened, the Team Lead, a prompt or a paused session', async (t) => {
  const none = async (why, f) => { const w = fakeWorker(t); f(w); await w.turnEnds(); await w.wait(30 * MIN); assert.strictEqual(w.idleNotes.length, 0, why); return w; };
  await none('assistant', (w) => { w.tab.role = 'assistant'; });
  await none('the manager\'s own', (w) => { delete w.tab.assignedBy; });
  await none('lead', (w) => { w.tab.role = 'lead'; });
  const p = await none('at a prompt', (w) => { w.prompt = true; });
  p.prompt = false; await p.wait(9 * MIN); assert.strictEqual(p.idleNotes.length, 0, 'the 10 minutes start after the prompt');
  const w = fakeWorker(t); await w.turnEnds(); w.r.proc = null; await w.wait(30 * MIN);
  assert.strictEqual(w.idleNotes.length, 0, 'paused');
});

test('the same stop is not told again after a restart of HQ', async (t) => {
  const told = fakeWorker(t); await told.turnEnds(); await told.wait(11 * MIN); assert.strictEqual(told.idleNotes.length, 1);
  const x = told.restart(); x.start(); x.live('waiting'); await x.wait(30 * MIN); assert.strictEqual(x.idleNotes.length, 0);
  const not = fakeWorker(t); await not.turnEnds(); await not.wait(5 * MIN); // not told yet: told after the resume, and HQ can't tell
  const y = not.restart(); y.start(); y.live('waiting'); await y.wait(10.1 * MIN);
  assert.strictEqual(y.idleNotes.length, 1); assert.match(y.idleNotes[0].text, /HQ can't tell/);
});
