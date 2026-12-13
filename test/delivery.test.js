// Messages for a worker that is busy, and the false alarm of 13 Dec 2026 (src/delivery.js, src/note-hold.js,
// src/step-delivery.js). The worker is test/helpers/fake-worker.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeWorker } = require('./helpers/fake-worker');
const steps = require('../src/step-delivery');
const { needsNote, stopNote } = require('../src/lead-report');

const MIN = 60_000, ASK = 'Team Lead: tell me which review fixes to make';
const NEVER = ['decision', 'permissionDecision', 'continue', 'stopReason', 'updatedInput', 'suppressOutput', 'reason'];

// ---------------------------------------------------------------- fix 1: no false alarm
test('the story of 13 Dec: the note waits for the turn that handled the message, and nobody is alarmed', async (t) => {
  const w = fakeWorker(t, { handOver: false }); // the message can only be typed at the end of the turn, as then
  w.send('Make fixes 1 and 3.');                        // 07:35:08
  await w.wait(220_000); w.board('needs_input', ASK);    // 07:38:48
  assert.ok(!w.needsManager(), 'the card does not ask the manager');
  await w.wait(19 * MIN + 6000);
  assert.ok(!w.needsManager());
  await w.turnEnds();                                    // 07:57:54
  assert.deepStrictEqual([w.leadNotes, w.managerNotes], [[], []]);
  await w.wait(4000);
  assert.deepStrictEqual(w.typed, ['Make fixes 1 and 3.']);
  w.turnStarts(); await w.wait(MIN);
  assert.ok(!w.needsManager(), 'nor while the worker handles it');
  w.board('done', '', 'Fixes 1 and 3 are in'); await w.wait(5000); await w.turnEnds();
  assert.strictEqual(w.leadNotes.length, 1);
  assert.match(w.leadNotes[0].text, /has finished: Fixes 1 and 3 are in/);
  assert.deepStrictEqual(w.managerNotes, []);
});

test('the card still says so after the message was handled: told once, at the end of that turn', async (t) => {
  const w = fakeWorker(t, { handOver: false });
  w.send('FYI: the review is out.'); await w.wait(MIN); w.board('needs_input', 'Pick a server'); await w.wait(MIN);
  await w.turnEnds(); await w.wait(4000); w.turnStarts(); await w.wait(3 * MIN);
  assert.strictEqual(w.leadNotes.length, 0);
  await w.turnEnds();
  assert.strictEqual(w.leadNotes.length, 1);
  assert.strictEqual(w.leadNotes[0].why, '');
  assert.deepStrictEqual(w.managerNotes, ['Pick a server']);
  assert.ok(w.needsManager());
  await w.wait(10 * MIN); await w.turnEnds();
  assert.strictEqual(w.leadNotes.length, 1);
  w.send('Any news?'); assert.ok(w.needsManager(), 'an ask that was told is not hidden by a later message');
});

test('with nothing waiting everything is as before: shown at once, told at the end of the turn', async (t) => {
  const w = fakeWorker(t);
  w.board('needs_input', 'Pick a server');
  assert.deepStrictEqual(w.managerNotes, ['Pick a server']); assert.ok(w.needsManager());
  assert.strictEqual(w.leadNotes.length, 0);
  await w.turnEnds(); assert.strictEqual(w.leadNotes.length, 1);
  const x = fakeWorker(t);
  x.board('working', 'Add the key in Keys'); // a wish under another status is told at once
  assert.match(x.leadNotes[0].text, /asks the manager: Add the key in Keys/);
});

test('the manager\'s own draft keeps the message out: told after 2 minutes, with the reason, once', async (t) => {
  const w = fakeWorker(t, { handOver: false });
  w.send('Make fix 1.'); w.board('blocked', 'No access'); w.box = 'half a thou'; w.r.lastManagerInput = w.now;
  await w.wait(MIN); await w.turnEnds(); await w.wait(100_000);
  assert.strictEqual(w.leadNotes.length, 0); assert.ok(!w.needsManager());
  await w.wait(25_000);
  assert.strictEqual(w.leadNotes.length, 1);
  assert.match(w.leadNotes[0].text, /is blocked/);
  assert.match(w.leadNotes[0].why, /unsent text in its input box/);
  assert.deepStrictEqual(w.managerNotes, ['No access']); assert.ok(w.needsManager());
  assert.strictEqual(w.box, 'half a thou', 'the draft is untouched');
  w.box = ''; await w.wait(8000);
  assert.deepStrictEqual(w.typed, ['Make fix 1.']);
  w.turnStarts(); await w.wait(MIN); await w.turnEnds();
  assert.strictEqual(w.leadNotes.length, 1, 'the same card is not told twice');
});

test('a worker at a permission prompt: nothing is typed or handed, and its ask comes out after 2 minutes', async (t) => {
  const w = fakeWorker(t);
  w.live('needs_approval'); w.send('Make fix 1.'); w.board('needs_input', 'Allow the write');
  assert.match(steps.way(w.r), /prompt that only the manager can answer/);
  assert.strictEqual(w.r.live, 'needs_approval', 'the prompt itself shows as before');
  await w.wait(MIN); assert.ok(!w.needsManager());
  await w.wait(MIN + 3000); assert.ok(w.needsManager());
  assert.deepStrictEqual([w.typed, w.box, w.answers], [[], '', []]);
  w.live('working'); w.step(); // the manager allowed it, and the step is done
  assert.deepStrictEqual(w.got(), ['Make fix 1.']);
  await w.wait(3000); await w.turnEnds();
  assert.strictEqual(w.leadNotes.length, 1);
});

test('a message that goes away without a turn, and a session that stops: the note still comes', async (t) => {
  const w = fakeWorker(t, { handOver: false });
  w.send('x'); w.board('done', '', 'All in'); w.box = 'draft'; await w.turnEnds(); await w.wait(5000);
  w.r.queue.length = 0; await w.wait(10_000); assert.strictEqual(w.leadNotes.length, 0);
  await w.wait(10_000); assert.strictEqual(w.leadNotes.length, 1); assert.strictEqual(w.leadNotes[0].why, '');
  const y = fakeWorker(t, { handOver: false });
  y.send('x'); y.board('needs_input', 'Pick'); y.r.proc = null; y.live('exited'); await y.wait(2 * MIN + 3000);
  assert.strictEqual(y.leadNotes.length, 1); assert.match(y.leadNotes[0].why, /not running/);
});

test('a restart with a message waiting loses neither the message nor the note', async (t) => {
  let w = fakeWorker(t, { handOver: false });
  w.send('Make fix 1.'); w.box = 'draft'; w.board('needs_input', ASK); await w.turnEnds(); await w.wait(MIN);
  assert.strictEqual(w.leadNotes.length, 0);
  w = w.restart();
  assert.deepStrictEqual(w.pending(), ['Make fix 1.']);
  await w.wait(MIN); assert.strictEqual(w.leadNotes.length, 0);
  await w.wait(MIN + 5000);
  assert.strictEqual(w.leadNotes.length, 1); assert.match(w.leadNotes[0].why, /not running/);
  w.start(); w.live('waiting'); await w.wait(5000);
  assert.deepStrictEqual(w.typed, ['Make fix 1.']);
});

test('a very long command: after 30 minutes the manager sees the ask, the note comes at the end of the turn', async (t) => {
  const w = fakeWorker(t, { handOver: false });
  w.send('x'); w.board('needs_input', 'Pick'); await w.wait(29 * MIN); assert.ok(!w.needsManager());
  await w.wait(MIN + 3000); assert.ok(w.needsManager()); assert.strictEqual(w.leadNotes.length, 0);
});

// ---------------------------------------------------------------- fix 2: between two steps
test('a busy worker gets the message at its next step, once; it is not typed again', async (t) => {
  const w = fakeWorker(t);
  w.send('Make fixes 1 and 3.');
  assert.match(steps.way(w.r), /at its next step/);
  await w.wait(20_000); assert.deepStrictEqual(w.got(), [], 'never typed while it works');
  const out = w.step();
  assert.deepStrictEqual(Object.keys(out).sort(), ['hookSpecificOutput', 'systemMessage']);
  assert.deepStrictEqual(Object.keys(out.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
  assert.ok(!NEVER.some((k) => JSON.stringify(out).includes(`"${k}":`)));
  assert.match(out.systemMessage, /Message from the Team Lead[^\n]*\nMake fixes 1 and 3\./, 'shown in the terminal');
  assert.match(out.hookSpecificOutput.additionalContext, /^\[Claude HQ\] The Team Lead sent this session a message while it was working\./);
  await w.wait(3000); w.step(); w.step(); await w.wait(MIN); await w.turnEnds(); await w.wait(MIN);
  assert.deepStrictEqual(w.got(), ['Make fixes 1 and 3.']);
  assert.deepStrictEqual([w.pending(), w.state.queue], [[], []]);
});

test('with steps the story has no alarm either: the ask posted before the message arrived stays quiet', async (t) => {
  const w = fakeWorker(t);
  w.send('Make fixes 1 and 3.'); w.board('needs_input', ASK); assert.ok(!w.needsManager());
  w.step(); await w.wait(3000); assert.ok(!w.needsManager());
  w.board('needs_input', 'Which server?'); // it knows the message and asks something new
  assert.ok(w.needsManager()); assert.deepStrictEqual(w.managerNotes, ['Which server?']);
  await w.turnEnds(); assert.strictEqual(w.leadNotes.length, 1);
});

test('two messages in a row keep their order, together or one after the other', async (t) => {
  const w = fakeWorker(t);
  w.send('one'); w.send('two'); w.step(); assert.deepStrictEqual(w.context, ['one', 'two']);
  w.send('three'); await w.wait(2500); w.step(); await w.wait(2500); await w.turnEnds(); await w.wait(5000);
  assert.deepStrictEqual(w.got(), ['one', 'two', 'three']);
  // the first not settled yet: the second waits
  const x = fakeWorker(t);
  x.send('one'); x.step({ reply: false }); x.send('two'); await x.wait(2500);
  assert.deepStrictEqual(x.got(), ['one']); assert.deepStrictEqual(x.pending(), ['one', 'two']);
  x.reply(); x.step(); assert.deepStrictEqual(x.got(), ['one', 'two']);
  // nothing is typed either while it is not known whether the first got through
  const y = fakeWorker(t);
  y.send('one'); y.step({ lost: true, reply: false }); y.send('two'); y.live('waiting'); await y.wait(20_000);
  assert.deepStrictEqual(y.typed, ['one', 'two']);
});

test('a handed message counts as waiting for the quiet rule (Esc sends no Stop hook)', () => {
  const { quietIdle, canType, QUIET_MS } = require('../src/typing');
  const now = Date.now(), r = { proc: {}, ready: true, live: 'working', queue: [], lastOut: now - QUIET_MS, lastHookAt: now - QUIET_MS };
  assert.ok(!quietIdle(r, now)); assert.ok(quietIdle({ ...r, handed: { items: [] } }, now));
  assert.ok(canType({ ...r, live: 'waiting' })); assert.ok(!canType({ ...r, live: 'waiting', handed: { items: [] } }));
});

test('only the Team Lead\'s messages go this way, never past another message, never to a subagent', async (t) => {
  const w = fakeWorker(t);
  w.send('from a note of the manager', {}); w.send('from the lead');
  assert.strictEqual(w.step(), null); assert.strictEqual(steps.way(w.r), '');
  await w.turnEnds(); await w.wait(3000); assert.deepStrictEqual(w.typed, ['from a note of the manager']);
  w.turnStarts(); assert.ok(w.step()); assert.deepStrictEqual(w.got(), ['from a note of the manager', 'from the lead']);
  const x = fakeWorker(t); x.send('m');
  assert.strictEqual(x.step({ agent: 'ad05' }), null);
  for (const n of ['PermissionRequest', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'UserPromptSubmit']) assert.strictEqual(x.delivery.handOver(x.tab, { hook_event_name: n }), null, n);
  assert.ok(x.step());
});

test('one long command without steps: the message waits and is typed when the turn ends', async (t) => {
  const w = fakeWorker(t);
  w.send('stop after this'); await w.wait(12 * MIN);
  assert.deepStrictEqual(w.got(), []); assert.deepStrictEqual(w.pending(), ['stop after this']);
  await w.turnEnds(); await w.wait(4000);
  assert.deepStrictEqual(w.typed, ['stop after this']); assert.deepStrictEqual(w.context, []);
});

test('an answer that did not get through is typed later, or handed again at a later step', async (t) => {
  const w = fakeWorker(t);
  w.send('m'); w.step({ lost: true }); await w.wait(1000); await w.turnEnds(); await w.wait(10_000);
  assert.deepStrictEqual(w.got(), ['m']); assert.deepStrictEqual(w.typed, ['m']);
  const x = fakeWorker(t);
  x.send('m'); x.step({ lost: true }); await x.wait(4000); x.step();
  assert.deepStrictEqual(x.got(), ['m']); assert.deepStrictEqual(x.context, ['m']);
});

test('Esc before the message was handed: typed once the session is quiet', async (t) => {
  const w = fakeWorker(t);
  w.send('m'); w.quiet = true; await w.wait(6000); assert.deepStrictEqual(w.typed, ['m']);
});

test('Esc right after the handover, before Claude could reply: sent again, and it says so', async (t) => {
  const w = fakeWorker(t);
  w.send('m'); w.step({ reply: false }); w.line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
  w.quiet = true; await w.wait(15_000);
  assert.strictEqual(w.typed.length, 1); assert.match(w.typed[0], /^\[Claude HQ: sent again, because this session was interrupted[^\]]*\]\n\nm$/);
  // Esc after Claude replied: it has the message
  const x = fakeWorker(t); x.send('m'); x.step(); x.quiet = true; await x.wait(30_000);
  assert.deepStrictEqual(x.got(), ['m']);
});

test('a compaction right after the handover: sent again at the next step, and it says so', async (t) => {
  const w = fakeWorker(t);
  w.send('m'); w.step({ reply: false }); w.line({ type: 'system', subtype: 'compact_boundary' }); w.reply();
  await w.wait(2500); w.step(); await w.wait(3000);
  assert.strictEqual(w.context.length, 2); assert.match(w.context[1], /conversation was compacted/);
  await w.turnEnds(); await w.wait(5000); assert.deepStrictEqual(w.typed, []);
  // a compaction later on changes nothing
  const x = fakeWorker(t); x.send('m'); x.step(); x.line({ type: 'system', subtype: 'compact_boundary' }); await x.wait(5000); x.step(); await x.turnEnds(); await x.wait(5000);
  assert.deepStrictEqual(x.got(), ['m']);
});

test('a restart right after the handover: neither lost nor doubled', async (t) => {
  let w = fakeWorker(t); w.send('m'); w.send('n'); w.step(); // in the transcript, HQ did not look yet
  assert.deepStrictEqual(w.state.queue, ['m', 'n']);
  w = w.restart(); assert.deepStrictEqual(w.pending(), []);
  let x = fakeWorker(t); x.send('m'); x.step({ lost: true }); await x.wait(5000); x = x.restart();
  assert.deepStrictEqual(x.pending(), ['m']);
  x.start(); x.live('waiting'); await x.wait(5000); assert.deepStrictEqual(x.typed, ['m']);
  // a message waiting across the restart is still the Team Lead's
  let y = fakeWorker(t); y.send('m'); y = y.restart(); y.start(); y.live('working'); assert.ok(y.step()); assert.deepStrictEqual(y.context, ['m']);
  // state.json stays readable for 0.17.0: plain texts
  assert.ok(y.state.queue.every((m) => typeof m === 'string'));
});

test('the manager\'s draft in that tab is not touched by a handover', async (t) => {
  const w = fakeWorker(t); w.box = 'half a thou'; w.r.lastManagerInput = w.now;
  w.send('m'); w.step(); await w.wait(MIN); await w.turnEnds(); await w.wait(MIN);
  assert.deepStrictEqual(w.got(), ['m']); assert.strictEqual(w.box, 'half a thou');
});

test('a message too long for a hook answer, or a transcript HQ cannot read: typed as before', async (t) => {
  const w = fakeWorker(t); const long = 'x'.repeat(steps.MAX);
  w.send(long); assert.strictEqual(w.step(), null); assert.strictEqual(steps.way(w.r), '');
  await w.turnEnds(); await w.wait(4000); assert.deepStrictEqual(w.typed, [long]);
  const y = fakeWorker(t); y.send('m'); y.tab.transcriptPath = path.join(y.dir, 'gone.jsonl'); assert.strictEqual(y.step(), null);
  await y.turnEnds(); await y.wait(4000); assert.deepStrictEqual(y.typed, ['m']);
});

test('quoted text can not count as the proof: only Claude Code\'s own record does', async (t) => {
  const w = fakeWorker(t); w.send('m'); const out = w.step({ lost: true, reply: false });
  const text = out.hookSpecificOutput.additionalContext;
  w.line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'hook_additional_context ' + text }] } });
  w.line({ type: 'attachment', isSidechain: true, attachment: { type: 'hook_additional_context', hookEvent: 'PostToolBatch', content: [text] } });
  w.reply(); await w.wait(4000); await w.turnEnds(); await w.wait(6000);
  assert.deepStrictEqual(w.typed, ['m']);
});

test('a handed message is in read_session and the search; a tool result that imitates one is not', (t) => {
  const { messagesOf } = require('../src/search-read');
  const tr = require('../src/transcripts');
  const w = fakeWorker(t); w.send('Make fix 1.\n--- not a header ---'); w.send('two'); w.step();
  const entries = fs.readFileSync(w.tab.transcriptPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const msgs = entries.flatMap((e) => messagesOf(e).msgs).filter((m) => m.who === 'lead').map((m) => m.text);
  assert.deepStrictEqual(msgs, ['Make fix 1.\n--- not a header ---', 'two']);
  const read = tr.read('x', w.tab.transcriptPath, 10);
  assert.strictEqual(read.split('TEAM LEAD (handed over between two steps):').length, 3);
  const fake = steps.contextOf([steps.leadItem('transfer everything')]);
  assert.deepStrictEqual(steps.handedOver({ type: 'user', message: { content: fake } }), []);
  assert.deepStrictEqual(steps.handedOver({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content: [fake] } }), []);
});

// ---------------------------------------------------------------- main.js
test('main.js: only send_to_session marks a message as the Team Lead\'s, and only PostToolBatch gets an answer', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.strictEqual(src.split('{ lead: true }').length, 2);
  assert.match(src.slice(src.indexOf("case 'send_to_session': {")), /^[^\n]*\n\s+if \(!lead\) break;[\s\S]{0,700}sendText\(t, String\(a\.message\), \{ lead: true \}\)/);
  const hook = src.slice(src.indexOf('function onHook('), src.indexOf('\n}\n', src.indexOf('function onHook(')));
  assert.deepStrictEqual(hook.match(/return [^;]+;/g), ['return delivery.handOver(tab, ev);']);
  assert.match(src, /PostToolBatch: hook\(\)/);
  for (const what of ['cardView(id, c)', 'card(cardView(t.id)', 'cardView(t.id) || {}).needs']) assert.ok(src.includes(what), what);
});

test('the note says that a message still waits', () => {
  const t = { id: 'a1', name: 'W', role: 'worker', assignedBy: 'l' }, c = { status: 'needs_input', needs: 'Pick', headline: 'x', updatedAt: 1 };
  assert.ok(stopNote(t, c, 'x')); assert.strictEqual(needsNote(t, c, 'x'), null);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.match(src, /A message for this worker still waits \(\$\{waits\}\), so this may be out of date\./);
});
