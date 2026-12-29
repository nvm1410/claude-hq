// "Ready for review" (src/ready.js), the pull requests read from GitHub (src/github.js), and the parts of main.js that
// connect them: a request to the manager, never an approval, and never lost.
const test = require('node:test');
const assert = require('node:assert');
const ready = require('../src/ready');
const { createGithub, devRun, parsePr, checksText, toPr, FRESH_MS } = require('../src/github');
const lead = require('../src/lead-report');
const skipped = require('../src/skipped');
const hold = require('../src/note-hold');
const { findClosed } = require('../src/session-find');
const { cleanLine, cleanCtl } = require('../src/safe-text');
const { partOf } = require('./helpers/part-of');

const PR = 'https://github.com/acme/bakery/pull/14';
const ghAnswer = (o = {}) => ({ number: 14, title: 'Opening hours', url: PR, state: 'OPEN', isDraft: false, statusCheckRollup: [], ...o });
const card = (o = {}) => ready.put({ headline: 'New opening hours are ready', history: [{ at: 1, status: 'working', headline: 'x' }], updatedAt: 5 }, ready.make({ on_yes: 'the new hours go live.', links: [{ url: PR + '/files' }, { url: 'https://test.bakery.example/hours', label: 'Test page' }], ...o }, { now: 5 }));

test('a request needs to say what the yes starts, and takes web addresses only', () => {
  assert.throws(() => ready.make({}), /needs on_yes/);
  assert.throws(() => ready.make({ on_yes: ' \n ' }), /needs on_yes/);
  for (const url of ['javascript:alert(1)', 'file:///c:/x', 'D:\\x', '', 'https://me:pw@example.com/']) assert.throws(() => ready.make({ on_yes: 'x', links: [{ url }] }), /must be a web address/, url);
  assert.throws(() => ready.make({ on_yes: 'x', links: PR }), /must be a list/);
  const r = ready.make({ on_yes: 'a\nb', links: [{ url: PR }, { url: PR + '/files#x' }, { url: 'https://x.example/a' }] });
  assert.deepStrictEqual([r.yes, r.links], ['a b', [{ url: PR, label: 'Pull request 14' }, { url: 'https://x.example/a', label: 'x.example' }]]);
  // said again without them: what the yes starts and the links stay
  assert.deepStrictEqual(ready.make({}, { prev: r }).links, r.links);
  assert.strictEqual(ready.make({}, { prev: r }).yes, 'a b');
});

test('a version before 0.24.0 shows it under "Needs you", and what that version writes over it does not count', () => {
  const c = card();
  assert.strictEqual(c.status, 'needs_input'); assert.match(c.needs, /^Ready for review\. With your yes: the new hours go live\.$/);
  assert.ok(ready.isReady(c));
  for (const old of [{ ...c, status: 'working', needs: '' }, { ...c, needs: 'Which photo?' }, { ...c, status: 'done' }]) { assert.ok(!ready.isReady(old)); assert.strictEqual(ready.view(old).ready, undefined); }
});

test('held by a waiting message or skipped by the manager, it leaves the group; it comes back as it was', () => {
  const tab = { id: 'a', name: 'W' }, c = card();
  skipped.skip(tab, c.needs, 9);
  assert.strictEqual(ready.view(skipped.view(tab, c)).ready, undefined);
  skipped.unskip(tab, c.needs);
  assert.ok(ready.view(skipped.view(tab, c)).ready);
  const h = { ...tab, held: { key: hold.askKey ? hold.askKey(c) : 1, at: 1 } }, v = hold.view(h, c, 1);
  if (v !== c) assert.strictEqual(ready.view(v).ready, undefined);
});

test('the Team Lead is told that it is a request, not an approval', () => {
  const n = lead.stopNote({ id: 'a', name: 'W', role: 'worker', assignedBy: 'l' }, card(), 'opus');
  assert.match(n, /ready for review: New opening hours/); assert.match(n, /With the manager's yes: the new hours go live/); assert.match(n, /not an approval/); assert.ok(n.includes(PR));
});

const asked = card;
test('it leaves the group only when all its pull requests are merged or closed', () => {
  const card = (o) => { const c = asked(o); c.ready.open = c.ready.links.map((l) => l.url); return c; }; // seen open since it asked
  const c = card({ links: [{ url: PR }, { url: PR.replace('14', '15') }] }), of = (a, b) => (u) => (u.endsWith('14') ? a : b);
  assert.strictEqual(ready.outcome(c, of({ state: 'merged' }, { state: 'open' })), null);
  assert.strictEqual(ready.outcome(c, of({ state: 'merged' }, null)), null, 'one not known');
  assert.strictEqual(ready.outcome(card({ links: [] }), () => ({ state: 'merged' })), null, 'no pull request');
  const m = ready.outcome(c, of({ state: 'merged' }, { state: 'merged' })), x = ready.outcome(card(), () => ({ state: 'closed' }));
  assert.deepStrictEqual([m.merged, m.text], [true, 'Pull requests 14, 15 were merged']); assert.deepStrictEqual([x.merged, x.text], [false, 'Pull request 14 was closed without a merge']);
  const d = ready.settled(c, m, 7), i = ready.settled(card(), x, 7);
  assert.deepStrictEqual([d.status, d.needs, d.ready, d.headline, d.history[0]], ['done', '', undefined, 'New opening hours are ready', { at: 7, status: 'done', headline: m.text }]);
  assert.strictEqual(i.status, 'idle');
});

test('a pull request that ended before the card asked settles nothing; one that ends afterwards does', () => {
  const at = 1_000_000_000_000, links = [{ url: PR }, { url: PR.replace('14', '15') }], c = () => card({ links }), gh = (a, b, read) => ({ pr: (u) => (u.endsWith('14') ? a : b), readAt: () => read });
  const make = () => { const x = c(); x.ready.at = at; return x; }, merged = (endedAt) => ({ state: 'merged', endedAt }), open = { state: 'open', endedAt: null };
  let x = make(); assert.strictEqual(ready.outcome(x, gh(merged(at - 5000), merged(at - 9000)).pr), null, 'both merged before it asked');
  assert.strictEqual(ready.outcome(x, gh(merged(at + 60_000), merged(at - 9000)).pr), null, 'the clocks may differ: not sure, so it stays');
  assert.ok(ready.outcome(x, gh(merged(at + 3 * 60_000), merged(at - 9000)).pr).merged, 'clearly later');
  assert.ok(!ready.sawOpen(x, gh(merged(at - 5000), open, at - 1)), 'an answer from before it asked says nothing'); assert.strictEqual(x.ready.open, undefined);
  assert.ok(ready.sawOpen(x, gh(merged(at - 5000), open, at))); assert.ok(!ready.sawOpen(x, gh(merged(at - 5000), open, at)), 'kept once'); assert.deepStrictEqual(x.ready.open, [links[1].url]);
  assert.ok(ready.isReady(x)); assert.ok(ready.outcome(x, gh(merged(at - 5000), merged(at + 1000)).pr).merged, 'seen open since, now merged');
  assert.match(ready.facts(x, gh(merged(at - 5000), open).pr), /merged already/);
  x = make(); ready.sawOpen(x, gh(open, open, at)); const again = ready.make({ on_yes: 'It is installed.' }, { prev: x.ready, now: at + 60_000 }); assert.strictEqual(again.open, undefined, 'asked again after the merge: a new question'); assert.strictEqual(again.links.length, 2);
});

test('GitHub: only real pull request addresses, and its checks in a word', () => {
  for (const u of ['https://github.com/a/b/pull/0', 'https://github.com/a/b/issues/3', 'http://github.com/a/b/pull/3', 'https://github.com.evil.example/a/b/pull/3', 'https://github.com/a/../pull/3', 'https://github.com/-x/b/pull/3', 'https://github.com/a/b/pull/3x', '--web']) assert.strictEqual(parsePr(u), null, u);
  assert.strictEqual(parsePr(PR + '/files?w=1').url, PR);
  const ok = { status: 'COMPLETED', conclusion: 'SUCCESS' };
  assert.strictEqual(checksText([]), ''); assert.strictEqual(checksText([ok, { state: 'SUCCESS' }, { status: 'COMPLETED', conclusion: 'SKIPPED' }]), 'checks passed');
  assert.strictEqual(checksText([ok, { status: 'IN_PROGRESS' }]), 'checks running'); assert.strictEqual(checksText([{ status: 'QUEUED' }, { status: 'COMPLETED', conclusion: 'TIMED_OUT' }]), '1 check failed');
  assert.strictEqual(checksText([{ state: 'FAILURE' }, { status: 'COMPLETED', conclusion: 'FAILURE' }]), '2 checks failed');
  assert.strictEqual(toPr(ghAnswer({ state: 'WHO KNOWS' })), null); assert.strictEqual(toPr(null), null);
});

test('GitHub: read only, one at a time, not more often than every five minutes, quiet when it fails', async () => {
  let now = 1000, busy = 0, most = 0, news = 0; const asked = [], logs = []; let answer = () => ghAnswer();
  const g = createGithub({ now: () => now, log: (...a) => logs.push(a.join(' ')), onChange: () => news++, run: async (args) => { asked.push(args); busy++; most = Math.max(most, busy); await new Promise((r) => setTimeout(r, 5)); busy--; const a = answer(args); if (a instanceof Error) throw a; return JSON.stringify(a); } });
  await g.refresh([PR, PR + '/files', 'https://example.com/x', PR.replace('14', '15')]);
  assert.strictEqual(asked.length, 2); assert.strictEqual(most, 1);
  for (const a of asked) assert.deepStrictEqual([a[0], a[1], a[3]], ['pr', 'view', '--json'], 'reads only');
  assert.strictEqual(g.pr(PR).state, 'open'); assert.strictEqual(news, 1); assert.strictEqual(g.pr(PR.replace('14', '15')), null, 'an answer about another one does not count');
  await g.refresh([PR]); assert.strictEqual(asked.length, 2, 'too soon'); assert.strictEqual(g.readAt(PR), 1000); assert.strictEqual(g.readAt('x'), 0);
  now += 10; await g.refresh([PR], () => now); assert.strictEqual(asked.length, 3, 'a card that asks now needs an answer from now'); assert.strictEqual(g.readAt(PR), now); await g.refresh([PR], () => now); assert.strictEqual(asked.length, 3); asked.pop();
  answer = () => new Error('refused or offline'); logs.length = 0;
  for (let i = 0; i < 3; i++) { now += FRESH_MS; await g.refresh([PR]); }
  assert.strictEqual(asked.length, 5); assert.deepStrictEqual(logs, ['github: not read: refused or offline'], 'said once'); assert.strictEqual(g.pr(PR).state, 'open', 'the last answer stays'); assert.strictEqual(news, 1);
  answer = () => ghAnswer({ state: 'MERGED' }); now += FRESH_MS; await g.refresh([PR]);
  assert.strictEqual(g.pr(PR).state, 'merged'); assert.strictEqual(news, 2);
  await assert.rejects(devRun('')(['pr', 'view', PR]), /offline/); // a dev instance asks GitHub nothing by itself
});

// ---- the connecting parts of main.js
const no = () => {};
function hq({ prOf = () => null, readAt = () => Date.now(), board = {}, tabs = [{ id: 'w', name: 'Worker', role: 'worker', assignedBy: 'l' }, { id: 'l', name: 'Team Lead', role: 'lead' }], closedWorkers = [] } = {}) {
  const did = { looks: 0, asks: [], ticks: [], logs: [], saves: 0 }, state = { tabs, board, closedWorkers };
  const s = { state, ready, lead, github: { pr: prOf, readAt, refresh: async (u) => { did.urls = u; } }, tabById: (id) => state.tabs.find((t) => t.id === id), log: (...a) => did.logs.push(a.join(' ')), changed: no, save: () => did.saves++, setTimeout: no, cleanLine, cleanCtl, skipped,
    tickNotes: (t) => did.ticks.push(t.name), delivery: { settleHanded: no, ask: (t, why) => did.asks.push([t.name, why]) }, tellTicks: no, capClosed: (l) => l, questionGone: (t, was, c, a) => (was.needs && !c.needs ? { text: was.needs, answer: a } : null), decisions: { answer: () => null }, findClosed, isLead: (t) => t.role === 'lead', STATUS: ['working', 'needs_input', 'ready', 'blocked', 'done'],
    findSessionStrict: (r) => state.tabs.find((t) => t.name === r), noSession: (r) => new Error('No session matches ' + r), closeTab: (id) => { state.tabs = state.tabs.filter((t) => t.id !== id); delete state.board[id]; }, updateContext: no, notices: { forManager: () => true }, notify: no };
  s.cardTold = partOf('main.js', 'function cardTold(', s, { end: ' }' }); s.clearClosedCard = partOf('main.js', 'function clearClosedCard(', s);
  s.readyCards = partOf('main.js', 'const readyCards = ', s, { end: ';\n', wrap: (x) => x.replace(/^const readyCards = /, '').replace(/;\n$/, '') });
  s.lookAtReady = partOf('main.js', 'async function lookAtReady(', s); s.boardUpdate = partOf('main.js', 'function boardUpdate(', s); s.closeWorker = partOf('main.js', 'function closeWorker(', s); s.callTool = partOf('main.js', 'async function callTool(', s);
  return { ...s, did, state };
}

test('board_update "ready": kept with what the yes starts; another status takes it away', async () => {
  const h = hq({ board: { w: { status: 'working', headline: 'x', history: [] } } }), w = h.state.tabs[0];
  await assert.rejects(h.callTool(w, 'board_update', { status: 'ready', headline: 'Ready' }), /needs on_yes/);
  assert.strictEqual(h.state.board.w.status, 'working', 'a refused card changes nothing');
  assert.match(await h.callTool(w, 'board_update', { status: 'ready', headline: 'Ready', on_yes: 'It goes live.', links: [{ url: PR }] }), /not an approval/);
  assert.ok(ready.isReady(h.state.board.w)); assert.deepStrictEqual(h.did.asks, [['Worker', 'card']]); assert.strictEqual(h.state.board.w.ready.by, 'Worker');
  await h.callTool(w, 'board_update', { status: 'needs_input', headline: 'Ready', needs_from_manager: 'Which photo?' });
  assert.strictEqual(h.state.board.w.ready, undefined); assert.strictEqual(h.state.board.w.needs, 'Which photo?');
});

test('board_update: a question that is off the card: the session is asked once for the answer, in its own words', async () => {
  const h = hq({ board: { w: { status: 'needs_input', headline: 'x', needs: 'Which photo?', history: [] } } }), w = h.state.tabs[0], up = (o) => h.callTool(w, 'board_update', { status: 'working', headline: 'Goes on', ...o });
  assert.match(await up({}), /"Which photo\?" is off the card.*manager_answer/); assert.strictEqual(await up({}), 'Board updated.'); assert.match(await up({ manager_answer: 'The oven.' }), /was not kept/);
  h.state.board.w.needs = 'Which photo?'; assert.strictEqual(await up({ manager_answer: 'The oven.' }), 'Board updated.');
});

test('mark_ready: the Team Lead only, for open and closed workers, and it gets no note about it', async () => {
  const x = { tab: { id: 'c', name: 'Old one' }, card: { status: 'done', headline: 'Built', history: [] }, summary: 's', cleared: true };
  const h = hq({ board: { w: { status: 'done', headline: 'Built', history: [] } }, closedWorkers: [x] }), [w, l] = h.state.tabs;
  await assert.rejects(h.callTool(w, 'mark_ready', { session: 'Worker', on_yes: 'x' }));
  assert.ok(!ready.isReady(h.state.board.w));
  assert.match(await h.callTool(l, 'mark_ready', { session: 'Worker', on_yes: 'It goes live.' }), /not an approval/);
  assert.ok(ready.isReady(h.state.board.w)); assert.strictEqual(h.state.board.w.headline, 'Built'); assert.deepStrictEqual(h.did.asks, []); assert.strictEqual(lead.stopNote(w, h.state.board.w, 'opus'), null);
  await h.callTool(l, 'mark_ready', { session: 'Old one', on_yes: 'It goes live.' });
  assert.ok(ready.isReady(x.card)); assert.strictEqual(x.cleared, false, 'back on the board');
  await assert.rejects(h.callTool(l, 'mark_ready', { session: 'nobody', on_yes: 'x' }), /No session/);
  await assert.rejects(h.callTool(l, 'mark_ready', { session: 'Team Lead', on_yes: 'x' }), /for workers/);
});

test('closing a worker keeps its card while it waits for the yes; after the merge it goes', async () => {
  let pr = null; const h = hq({ prOf: () => pr, board: { w: card() } });
  h.closeWorker(h.state.tabs[0], 'Team Lead', 'done');
  const [x] = h.state.closedWorkers;
  assert.ok(!x.cleared && x.forReady && ready.isReady(x.card));
  await h.lookAtReady(); assert.deepStrictEqual(h.did.urls, [PR]); assert.ok(!x.cleared, 'still open or not known');
  pr = { state: 'open' }; await h.lookAtReady(); assert.ok(!x.cleared); pr = { state: 'merged' }; await h.lookAtReady();
  assert.ok(x.cleared); assert.strictEqual(x.card.status, 'done');
  h.did.urls = null; await h.lookAtReady(); assert.strictEqual(h.did.urls, null, 'GitHub is not asked without such a card');
});

test('an open worker after the merge: done, but the manager\'s note is not ticked, and no new note to the Team Lead', async () => {
  let state = 'open'; const h = hq({ prOf: () => ({ state }), board: { w: card() } }), w = h.state.tabs[0];
  await h.lookAtReady(); assert.ok(ready.isReady(h.state.board.w)); state = 'merged'; await h.lookAtReady();
  assert.strictEqual(h.state.board.w.status, 'done'); assert.deepStrictEqual(h.did.ticks, [], 'the merge may be only a part of what was asked'); assert.strictEqual(lead.stopNote(w, h.state.board.w, 'opus'), null);
  state = 'open'; const k = hq({ prOf: () => ({ state }), board: { w: card() } }); await k.lookAtReady(); state = 'closed'; await k.lookAtReady();
  assert.strictEqual(k.state.board.w.status, 'idle'); assert.deepStrictEqual(k.did.ticks, []);
});

test('merged first, then "with your yes it is installed": the card stays, and the session\'s own "done" ticks the note', async () => {
  const merged = { state: 'merged', endedAt: Date.now() - 60_000 }, h = hq({ prOf: () => merged, board: { w: { status: 'working', headline: 'x', history: [] } } }), w = h.state.tabs[0];
  await h.callTool(w, 'board_update', { status: 'ready', headline: 'Version 2 is built', on_yes: 'Version 2 is installed.', links: [{ url: PR }] });
  for (let i = 0; i < 3; i++) await h.lookAtReady();
  assert.ok(ready.isReady(h.state.board.w)); assert.deepStrictEqual(h.did.ticks, []);
  await h.callTool(w, 'board_update', { status: 'done', headline: 'Installed' }); assert.deepStrictEqual(h.did.ticks, ['Worker']);
});

test('the Board: its group, and the notice about the plan limit', () => {
  const bucket = partOf('renderer/app.js', 'function bucket(', { keysOn: () => false }), c = ready.view(card()), at = (live, x = c, o = {}) => bucket({ live, ...o }, x);
  assert.deepStrictEqual([at('waiting'), at('paused'), at('working'), at('needs_approval')], [1, 1, 2, 0]);
  assert.deepStrictEqual([at('waiting', { status: 'needs_input' }), at('waiting', { status: 'done' }), at('waiting', {}), at('waiting', {}, { limit: {} }), at('waiting', { status: 'needs_input' }, { limit: {} })], [0, 4, 3, 2, 0]);
  const sig = (limit) => partOf('renderer/app.js', 'const boardSig = ', { S: { tabs: [{ id: 'a', limit }], board: {} } }, { end: ']);', wrap: (s) => s.replace('const boardSig = ', '').replace(/;$/, '') })();
  assert.notStrictEqual(sig({ until: 1, auto: true }), sig({ until: 1, auto: false }), 'the Board is drawn again'); assert.notStrictEqual(sig({ until: 1, auto: true }), sig(undefined));
  const text = partOf('renderer/app.js', 'function limitText(', { limitTime: (t) => t + ':00' }), l = (until, auto) => ({ limit: { until, auto } });
  assert.strictEqual(text([l(16, true)]), '1 session waits. It goes on by itself at 16:00.'); assert.strictEqual(text([l(15, true), l(16, true)]), '2 sessions wait. They go on by themselves between 15:00 and 16:00.'); assert.strictEqual(text([l(16, true), l(16, true)]), '2 sessions wait. They go on by themselves at 16:00.');
  assert.strictEqual(text([l(15, false), l(17, false)]), '2 sessions are stopped until between 15:00 and 17:00. The Team Lead is told then.');
  assert.strictEqual(text([{ ...l(15, false), role: 'assistant' }]), 'The Assistant is stopped until 15:00. Write to it then, it does not go on by itself.', 'nobody is told about it');
  assert.strictEqual(text([l(16, true), l(17, false)]), '1 session waits. It goes on by itself at 16:00. 1 session is stopped until 17:00. The Team Lead is told then.');
});
test('nothing in HQ acts on it: the modules that know it start, type and send nothing', () => {
  const fs = require('fs'), path = require('path'), src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  assert.doesNotMatch(src('ready.js'), /sendText|execFile|spawn|fetch\(/);
  const cmds = [...src('github.js').matchAll(/run\(\[([^\]]*)\]/g)].map((m) => m[1]); assert.ok(cmds.length); for (const c of cmds) assert.match(c, /^'pr', '(view|list)'/);
});
