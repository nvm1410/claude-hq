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
  assert.strictEqual(L.look(t, box('', '  ⏵⏵ auto mode on'), UNTIL + 2000).over, false); assert.strictEqual(t.limit.auto, true); assert.ok(L.waits(t, UNTIL + 2000)); assert.ok(!L.holds(t, UNTIL + 2000), 'a message in between starts it at once');
  assert.strictEqual(L.look({ limit: { ...t.limit } }, null, UNTIL + 2000).over, true, 'its Claude ended');
  assert.strictEqual(L.look(t, null, NOW).changed, true, 'its Claude ended'); assert.strictEqual(t.limit.auto, false);
  assert.strictEqual(L.look(t, null, UNTIL - 1).over, false); assert.strictEqual(L.look(t, null, UNTIL).over, true);
  assert.strictEqual(L.look({}, null, NOW), null);
  // after Esc the old line stays in the conversation
  L.look(t, says, NOW); assert.strictEqual(t.limit.auto, true);
  assert.strictEqual(L.look(t, box('∷ Usage limit reached · set to continue automatically at 4pm', '∷ Automatic continue cancelled · /rate-limit-options to wait again', '  ⏵⏵ auto mode on'), NOW).changed, true); assert.strictEqual(t.limit.auto, false);
});

test('a message goes into a session that goes on by itself, and waits for one that does not; no Remote Control command in either', () => {
  let now = NOW; const t = {}, r = { proc: {}, ready: true, live: 'waiting', queue: [], limited: () => L.waits(t, now), limitHolds: () => L.holds(t, now) };
  assert.ok(canType(r)); assert.ok(!gate.mayAsk(r));
  L.hit(t, UNTIL, NOW); assert.ok(!canType(r)); assert.ok(gate.mayAsk(r));
  t.limit.auto = true; assert.ok(canType(r), 'a stop is in its conversation before its next step'); assert.ok(gate.mayAsk(r));
  now = UNTIL; assert.ok(canType(r)); assert.ok(gate.mayAsk(r), 'it goes on in these minutes'); now = UNTIL + L.GRACE_MS; assert.ok(!gate.mayAsk(r));
  t.limit.auto = false; now = UNTIL - 1; assert.ok(!canType(r)); now = UNTIL; assert.ok(canType(r));
});

test('what the Team Lead reads names the limit, its day, and whether a step may come first', () => {
  const now = Date.now(), days = now + 5 * 86400_000, t = { name: 'Shop' }; L.hit(t, days);
  const day = new Date(days).toLocaleDateString('en-GB', { month: 'short' }); assert.ok(L.clock(days).includes(day)); assert.match(L.clock(now - 60_000 * 0, now), /^(\d\d:\d\d|\w+, )/);
  const held = L.answer(t); assert.match(held, /^HELD, not read yet/); assert.ok(held.includes(L.clock(days))); assert.match(held, /does not go on by itself/); assert.match(held, /may take a step before it has read/); assert.doesNotMatch(held, /question or menu/);
  t.limit.asks = true; assert.match(L.answer(t), /question or menu for the manager/); assert.match(L.line(t), /does not go on by itself, and its screen shows/);
  t.limit.auto = true; const goes = L.answer(t, 2); assert.match(goes, /types it in during the wait, after the 2 before it/); assert.match(goes, /before its next step/); assert.ok(goes.includes(L.clock(days))); assert.match(L.line(t), /goes on by itself after that/);
});

test('a limit that ended early: believed once, when every figure read since is below 100 %', () => {
  const u = (percents, at = NOW + 120_000, o = {}) => ({ at, data: { available: true, limits: percents.map((percent) => ({ percent })), ...o } }), t = { name: 'A' }; L.hit(t, UNTIL, NOW);
  for (const [x, why] of [[null, 'nothing read'], [{ at: null, data: null }, 'nothing read'], [u([]), 'no figures'], [u([12], NOW + 1000), 'read before the limit counts nowhere'], [u([12, 100]), 'one is still full'], [u([12], undefined, { available: false }), 'not available']]) assert.ok(!L.lifted(t, x), why);
  t.limit.auto = true; assert.ok(!L.lifted(t, u([12])), 'messages go in anyway'); t.limit.auto = false;
  assert.ok(L.lifted(t, u([12, 30]))); assert.match(L.note([t]), /seems to be over before its time/); assert.ok(L.note([t]).includes('"A"'));
  delete t.limit; L.hit(t, UNTIL, NOW + 200_000); assert.ok(!L.lifted(t, u([12], NOW + 900_000)), 'refused again: not a second time');
  L.goesOn(t, { hook_event_name: 'UserPromptSubmit' }); assert.strictEqual(t.limitTried, UNTIL, 'a prompt alone proves nothing'); L.hit(t, UNTIL, NOW); L.goesOn(t, { hook_event_name: 'Stop' }); assert.strictEqual(t.limitTried, undefined);
});

test('the note names each once, and the Team Lead itself', () => {
  const t = (name, role = 'worker') => ({ name, role, limit: { until: UNTIL } });
  assert.strictEqual(L.note([]), ''); assert.match(L.note([t('A')]), /stopped "A", and it has not gone on by itself/); assert.match(L.note([t('A'), t('B')]), /"A", "B", and they have/); assert.doesNotMatch(L.note([t('A')]), /it kept/); assert.match(L.note([t('A'), t('B')], (x) => (x.name === 'B' ? 2 : 0)), /still wanted\. Claude HQ types the messages it kept for "B" in now/);
  const own = L.note([t('Team Lead', 'lead')]); assert.match(own, /stopped you too: go on/); assert.doesNotMatch(own, /"Team Lead"/); assert.match(own, new RegExp(L.clock(UNTIL)));
});

const no = () => {};
test('send_to_session names the limit in its answer, and so does list_sessions while nothing waits', async () => {
  const lead = { id: 'l', name: 'Team Lead', role: 'lead' }, t = { id: 't', name: 'Shop', cwd: 'D:\\x' }, r = { proc: {}, ready: true, live: 'waiting', queue: [] }, until = Date.now() + 5 * 86400_000, sent = [];
  const s = { planLimit: L, R: () => r, rt: new Map([['t', r]]), pending: (x) => x.queue, canType: () => true, isLead: () => true, findSessionStrict: () => t, liveLabel: (l) => l, sendText: (x, m, o) => { sent.push([m, o]); r.queue.push(m); }, steps: { way: () => 'NEXT STEP' }, log: no, keys: {}, state: { tabs: [] }, prompting: new Map(), START_WAY_OUT: '', waitReason: () => 'it waits' };
  const call = partOf('main.js', 'async function callTool(', s), send = (o) => call(lead, 'send_to_session', { session: 'Shop', message: 'STOP: do not deploy', ...o }), line = partOf('main.js', 'function waitingLine(', s);
  assert.match(await send(), /^Message handed to Shop/); r.queue = []; assert.strictEqual(line(t), '');
  L.hit(t, until); for (const o of [{}, { when_idle: true }]) assert.match(await send(o), /^HELD, not read yet: .*usage limit stopped Shop until \w+ \d+ \w+, \d\d:\d\d/);
  assert.match(line(t), /waits for the plan's usage limit until \w+ \d+ \w+, .*\n  2 messages for it still on the way: it waits/); r.queue = []; assert.match(line(t), /it does not go on by itself$/);
  t.limit.auto = true; r.live = 'working'; assert.match(await send(), /^On its way to Shop, which waits for the plan's usage limit until .*before its next step/);
  r.proc = null; r.live = 'paused'; t.limit.auto = false; assert.match(await send(), /^HELD/); r.live = 'exited'; assert.match(await send(), /^NOT DELIVERED/);
  assert.strictEqual(sent.length, 6);
});

test('main.js: the hook marks the session, and after the reset the Team Lead hears it once', async () => {
  const file = { text: '' }, told = [], lives = [], tabs = [{ id: 'a', name: 'A', role: 'worker' }, { id: 'b', name: 'B', role: 'worker' }];
  const rs = { a: { proc: {}, live: 'working', screen: { settle: async () => {}, snap: () => box('', 'Continuing automatically at 4pm') } } };
  let now = Date.now(); const until = Math.ceil(now / 1000) * 1000 + 3600_000;
  const pl = { ...L, look: (t, s) => L.look(t, s, now) }, usageState = { at: null, data: null };
  const s = { planLimit: pl, devUsage: null, usageState, pending: (r) => r.queue || [], transcripts: { lastText: () => file.text }, log: no, changed: no, tabById: (id) => tabs.find((t) => t.id === id), setTimeout: (f) => { file.text = entry({ quotaLimits: { status: 'rejected', resetsAt: until / 1000 } }); f(); },
    state: { tabs }, rt: new Map([['a', rs.a]]), R: (id) => rs[id], setLive: (t, l) => { lives.push([t.id, l]); rs[t.id].live = l; }, tellLead: (m) => told.push(m) };
  const hit = partOf('main.js', 'async function limitHit(', s), look = partOf('main.js', 'async function lookAtLimits(', s);
  await hit(tabs[0]); assert.strictEqual(tabs[0].limit.until, until, 'the file has it a moment after the hook');
  file.text = ''; await partOf('main.js', 'async function limitHit(', { ...s, setTimeout: (f) => f() })(tabs[1]); assert.strictEqual(tabs[1].limit, undefined, 'no reset time: no promise');
  L.hit(tabs[1], until); // stopped, and HQ was restarted since
  await look(); assert.deepStrictEqual(lives, [['a', 'waiting']]); assert.strictEqual(tabs[0].limit.auto, true); assert.deepStrictEqual(told, []);
  rs.b = { queue: ['kept'] }; s.rt.set('b', rs.b); now = until + 1000; await look(); assert.strictEqual(told.length, 1); assert.match(told[0], /it kept for "B" in now/); s.rt.delete('b'); assert.match(told[0], /"B", and it has not/); assert.ok(tabs[0].limit, 'A goes on by itself');
  now = until + L.GRACE_MS; await look(); assert.match(told[1], /"A"/); await look(); assert.strictEqual(told.length, 2); assert.ok(!tabs[0].limit);
  // it ends early: seen in the plan meter
  now = until; L.hit(tabs[1], now + 5 * 86400_000, now); await look(); assert.strictEqual(told.length, 2);
  Object.assign(usageState, { at: now + 120_000, data: { available: true, limits: [{ percent: 3 }] } }); await look(); assert.match(told[2], /over before its time.*"B"/); assert.ok(!tabs[1].limit); assert.ok(L.isLimit);
});
