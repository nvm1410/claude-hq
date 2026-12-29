// A session stopped by the plan's usage limit (src/plan-limit.js) and the parts of main.js that use it. The lines below are
// what Claude Code 2.1.358 wrote and showed with a made-up account and a stand-in server.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/plan-limit');
const { canType } = require('../src/typing');
const gate = require('../src/step-gate');
const { partOf } = require('./helpers/part-of');

const NOW = Date.UTC(2026, 11, 29, 14, 0), UNTIL = NOW + 2 * 3600_000;
const entry = (o = {}) => JSON.stringify({ type: 'assistant', error: 'rate_limit', isApiErrorMessage: true, quotaLimits: { status: 'rejected', resetsAt: UNTIL / 1000, rateLimitType: 'five_hour' }, message: { role: 'assistant', content: [{ type: 'text', text: 'limit' }] }, ...o });
// above: the conversation; the last one is the line under the input box
const box = (...above) => { const foot = above.pop(), rows = [...above, '────────────────────', '> ', '────────────────────', foot]; return { rows, typed: rows, cursorX: 2, cursorY: above.length + 1 }; };

test('the reset time comes from the conversation file, only for a plan limit', () => {
  const tail = JSON.stringify({ type: 'system', subtype: 'x' });
  assert.strictEqual(L.resetOf([entry(), tail].join('\n') + '\n', NOW), UNTIL);
  assert.strictEqual(L.resetOf(entry({ quotaLimits: undefined }), NOW), null, 'another refusal');
  assert.strictEqual(L.resetOf(entry({ isSidechain: true }), NOW), null);
  assert.strictEqual(L.resetOf(entry(), UNTIL + 120_000), null, 'an old one');
  assert.strictEqual(L.resetOf('{"quotaLimits" broken\n' + entry({ quotaLimits: { status: 'allowed', resetsAt: UNTIL / 1000 } }), NOW), null);
  assert.strictEqual(L.resetOf('', NOW), null);
});

test('which hooks start and end the wait', () => {
  assert.ok(L.isLimit({ hook_event_name: 'StopFailure', error: 'rate_limit' }));
  assert.ok(!L.isLimit({ hook_event_name: 'StopFailure', error: 'server_error' })); assert.ok(!L.isLimit({ hook_event_name: 'StopFailure', error: 'rate_limit', agent_id: 'x' }));
  for (const [ev, ends] of [['UserPromptSubmit', true], ['PostToolUse', true], ['Stop', true], ['Notification', false], ['StopFailure', false], ['SessionStart', false]]) { const t = {}; L.hit(t, UNTIL, NOW); assert.strictEqual(L.goesOn(t, { hook_event_name: ev }), ends, ev); assert.strictEqual(!!t.limit, !ends); }
  const t = {}; L.hit(t, UNTIL, NOW); assert.ok(!L.goesOn(t, { hook_event_name: 'PostToolUse', agent_id: 'x' }));
});

test('"goes on by itself" is promised only while its screen says so', () => {
  const t = {}; L.hit(t, UNTIL, NOW);
  const says = box('∷ Usage limit reached · set to continue automatically at 4pm', '    Continuing automatically at 4pm · esc to cancel');
  if (!L.look(t, says, NOW).rest) throw new Error('the test\'s own screen has no input box');
  assert.strictEqual(t.limit.auto, true); assert.strictEqual(L.look(t, says, NOW).changed, false);
  assert.strictEqual(L.look(t, says, UNTIL + 60_000).over, false, 'it may take two minutes'); assert.strictEqual(L.look(t, says, UNTIL + L.GRACE_MS).over, true);
  // the reset has come: the line is gone, and it goes on some seconds later
  assert.strictEqual(L.look(t, box('', '  ⏵⏵ auto mode on'), UNTIL + 2000).over, false); assert.strictEqual(t.limit.auto, true); assert.ok(L.holds(t, UNTIL + 2000), 'and HQ types nothing in between');
  assert.strictEqual(L.look({ limit: { ...t.limit } }, null, UNTIL + 2000).over, true, 'its Claude ended');
  assert.strictEqual(L.look(t, null, NOW).changed, true, 'its Claude ended'); assert.strictEqual(t.limit.auto, false);
  assert.strictEqual(L.look(t, null, UNTIL - 1).over, false); assert.strictEqual(L.look(t, null, UNTIL).over, true);
  assert.strictEqual(L.look({}, null, NOW), null);
  // after Esc the old line stays in the conversation
  L.look(t, says, NOW); assert.strictEqual(t.limit.auto, true);
  assert.strictEqual(L.look(t, box('∷ Usage limit reached · set to continue automatically at 4pm', '∷ Automatic continue cancelled · /rate-limit-options to wait again', '  ⏵⏵ auto mode on'), NOW).changed, true); assert.strictEqual(t.limit.auto, false);
});

test('HQ types nothing of its own into it before the reset', () => {
  const t = {}, r = { proc: {}, ready: true, live: 'waiting', queue: [], limited: () => L.holds(t, NOW) };
  assert.ok(canType(r)); assert.ok(!gate.mayAsk(r));
  L.hit(t, UNTIL, NOW); assert.ok(!canType(r)); assert.ok(gate.mayAsk(r), 'no Enter, no Remote Control command');
  assert.ok(!L.holds(t, UNTIL)); t.limit.auto = true; assert.ok(L.holds(t, UNTIL)); assert.ok(!L.holds(t, UNTIL + L.GRACE_MS));
});

test('the note names each once, and the Team Lead itself', () => {
  const t = (name, role = 'worker') => ({ name, role, limit: { until: UNTIL } });
  assert.strictEqual(L.note([]), ''); assert.match(L.note([t('A')]), /stopped "A", and it has not gone on by itself/); assert.match(L.note([t('A'), t('B')]), /"A", "B", and they have/);
  const own = L.note([t('Team Lead', 'lead')]); assert.match(own, /stopped you too: go on/); assert.doesNotMatch(own, /"Team Lead"/); assert.match(own, new RegExp(L.clock(UNTIL)));
});

const no = () => {};
test('main.js: the hook marks the session, and after the reset the Team Lead hears it once', async () => {
  const file = { text: '' }, told = [], lives = [], tabs = [{ id: 'a', name: 'A', role: 'worker' }, { id: 'b', name: 'B', role: 'worker' }];
  const rs = { a: { proc: {}, live: 'working', screen: { settle: async () => {}, snap: () => box('', 'Continuing automatically at 4pm') } } };
  let now = Date.now(); const until = Math.ceil(now / 1000) * 1000 + 3600_000;
  const pl = { ...L, look: (t, s) => L.look(t, s, now) };
  const s = { planLimit: pl, transcripts: { lastText: () => file.text }, log: no, changed: no, tabById: (id) => tabs.find((t) => t.id === id), setTimeout: (f) => { file.text = entry({ quotaLimits: { status: 'rejected', resetsAt: until / 1000 } }); f(); },
    state: { tabs }, rt: new Map([['a', rs.a]]), R: (id) => rs[id], setLive: (t, l) => { lives.push([t.id, l]); rs[t.id].live = l; }, tellLead: (m) => told.push(m) };
  const hit = partOf('main.js', 'async function limitHit(', s), look = partOf('main.js', 'async function lookAtLimits(', s);
  await hit(tabs[0]); assert.strictEqual(tabs[0].limit.until, until, 'the file has it a moment after the hook');
  file.text = ''; await partOf('main.js', 'async function limitHit(', { ...s, setTimeout: (f) => f() })(tabs[1]); assert.strictEqual(tabs[1].limit, undefined, 'no reset time: no promise');
  L.hit(tabs[1], until); // stopped, and HQ was restarted since
  await look(); assert.deepStrictEqual(lives, [['a', 'waiting']]); assert.strictEqual(tabs[0].limit.auto, true); assert.deepStrictEqual(told, []);
  now = until + 1000; await look(); assert.strictEqual(told.length, 1); assert.match(told[0], /"B", and it has not/); assert.ok(tabs[0].limit, 'A goes on by itself');
  now = until + L.GRACE_MS; await look(); assert.match(told[1], /"A"/); await look(); assert.strictEqual(told.length, 2); assert.ok(!tabs[0].limit);
});
