// The search: matching (src/search-text.js), what is read from a transcript (src/search-read.js), and the real worker
// on made-up transcripts (src/search.js, src/search-worker.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('../src/search-text');
const { messagesOf } = require('../src/search-read');

const CONF = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-search-'));
process.env.CLAUDE_CONFIG_DIR = CONF; // before the worker starts: it reads <dir>/projects
const { createSearch, sourcesOf, rememberPast } = require('../src/search');
const PROJ = path.join(CONF, 'projects', 'p');
fs.mkdirSync(PROJ, { recursive: true });
test.after(() => { try { fs.rmSync(CONF, { recursive: true, force: true }); } catch {} });

const hits = (text, q) => T.findAll(text, T.query(q)).map(([a, b]) => text.slice(a, b));

test('matching: capitals and missing accents do not matter, typed accents do', () => {
  const s = 'Báo cáo tiếng Việt về Đà Nẵng';
  assert.deepStrictEqual(hits(s, 'TIENG VIET'), ['tiếng Việt']);
  assert.deepStrictEqual(hits(s, 'tiếng việt'), ['tiếng Việt']);
  assert.deepStrictEqual(hits(s, 'da nang'), ['Đà Nẵng']);
  assert.deepStrictEqual(hits(s, 'đà nang'), ['Đà Nẵng']);
  assert.deepStrictEqual(hits(s, 'tiêng'), []);
  assert.deepStrictEqual(hits('ma má mà', 'mà'), ['mà']);
  assert.deepStrictEqual(hits('ma má mà', 'ma'), ['ma', 'má', 'mà']);
});

test('matching: composed and decomposed accents are the same, and positions stay in the text', () => {
  const d = 'x ' + 'Quảng Ngãi'.normalize('NFD') + ' y';
  assert.deepStrictEqual(hits(d, 'quảng ngãi'), ['Quảng Ngãi'.normalize('NFD')]);
  assert.deepStrictEqual(hits(d, 'quang ngai'), ['Quảng Ngãi'.normalize('NFD')]);
  assert.deepStrictEqual(hits('Quảng', 'quảng'.normalize('NFD')), ['Quảng']);
  assert.deepStrictEqual(hits('İstanbul now', 'now'), ['now']); // a letter whose lower case is longer
});

test('matching: special characters are literal, spaces match line breaks and Markdown marks', () => {
  const s = 'C:\\Temp\\a+b (x*y) [z] $100 ^up {1,2} a.b|c? <b>';
  for (const q of ['a+b (x*y)', '[z] $100', '^up {1,2}', 'a.b|c?', '<b>', 'C:\\Temp', '\\a+b']) assert.strictEqual(hits(s, q).length, 1, q);
  assert.deepStrictEqual(hits('abc', '.*'), []);
  assert.deepStrictEqual(hits('the **bold** word\n   next', 'bold word next'), ['bold** word\n   next']);
  assert.strictEqual(T.query('   '), null);
  assert.deepStrictEqual(T.findAll('abc', T.query('')), []);
});

test('snippet: one line around the match, cut at words, never half an emoji', () => {
  const text = 'word '.repeat(40) + 'NEEDLE\n\n' + 'tail '.repeat(60);
  const [[a, b]] = T.findAll(text, T.query('needle'));
  const s = T.snippet(text, a, b);
  assert.strictEqual(s.hit, 'NEEDLE');
  assert.match(s.pre, /^…word .* $/); assert.match(s.post, /^ tail .*…$/);
  assert.ok(!/\n/.test(s.pre + s.post));
  const e = '😀'.repeat(60) + 'x' + '😀'.repeat(120), r = T.snippet(e, 120, 121);
  assert.ok((r.pre + r.post).isWellFormed());
});

test('locate: the message on a terminal, wrapped and without its Markdown, never the same word elsewhere', () => {
  const text = 'First line.\n\nThe **purple** submarine harbour is closed until the [late spring](https://x.y) tide comes in.';
  const rows = ['● harbour', 'something else about a harbour', '● First line.', '', '  The purple submarine', '  harbour is closed until', '  the late spring tide', '> harbour'];
  const at = (q) => { const [a, b] = T.findAll(text, T.query(q))[0]; return T.locate(rows, text, a, b); };
  assert.deepStrictEqual(at('harbour'), { from: 5, to: 5 });
  assert.deepStrictEqual(at('submarine harbour'), { from: 4, to: 5 });
  assert.strictEqual(T.locate(['● harbour', 'other text with a harbour in it'], text, text.indexOf('harbour'), text.indexOf('harbour') + 7), null);
  assert.strictEqual(T.locate(['yes', '> yes'], 'yes', 0, 3), null); // too short to be sure
});

const U = (content, o = {}) => ({ type: 'user', timestamp: '2026-12-12T08:00:00Z', message: { role: 'user', content }, ...o });
const A = (text, o = {}) => ({ type: 'assistant', timestamp: '2026-12-12T08:01:00Z', message: { role: 'assistant', content: [{ type: 'text', text }] }, ...o });

test('what is read: the two people\'s messages, not Claude Code\'s own', () => {
  const texts = (e) => messagesOf(e).msgs.map((m) => `${m.who}: ${m.text}`);
  assert.deepStrictEqual(texts(U('hello', { origin: { kind: 'human' } })), ['user: hello']);
  assert.deepStrictEqual(texts(A('hi')), ['claude: hi']);
  assert.deepStrictEqual(texts(U('<system-reminder>secret</system-reminder>\nreal words')), ['user: real words']);
  assert.deepStrictEqual(texts(U('<pasted_content id="a1">\npasted\n</pasted_content id="a1">')), ['user: pasted']);
  assert.deepStrictEqual(texts(U('[Task from the Team Lead in Claude HQ, for your session "x"]\n\ndo it')).map((s) => s.slice(0, 5)), ['lead:']);
  assert.deepStrictEqual(texts(U('[Claude HQ, automatic] Worker done')).map((s) => s.slice(0, 3)), ['hq:']);
  assert.deepStrictEqual(texts({ type: 'attachment', timestamp: 'x', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'typed meanwhile', origin: { kind: 'human' } } }), ['user: typed meanwhile']);
  assert.deepStrictEqual(texts(U([{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }], { toolUseResult: { questions: [], answers: { 'Which?': 'This one' } } })), ['user: Which?\n→ This one']);
  for (const e of [U('x', { isMeta: true }), A('x', { isSidechain: true }), U('x', { isCompactSummary: true }), U('<command-name>/clear</command-name>'), U('<local-command-stdout>x</local-command-stdout>'),
    U('<task-notification>x</task-notification>'), U('sub', { origin: { kind: 'peer', from: 'a1' } }), U([{ type: 'tool_result', content: 'raw output' }]), U('[Request interrupted by user]'),
    { type: 'attachment', attachment: { type: 'hook_success', content: 'x' } }, { type: 'system' }, null, {}, { type: 'user' }, { type: 'assistant', message: {} }]) assert.deepStrictEqual(texts(e), [], JSON.stringify(e));
});

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const file = (n) => path.join(PROJ, id(n) + '.jsonl');
const put = (n, ...es) => fs.appendFileSync(file(n), es.map((e) => JSON.stringify(e)).join('\n') + '\n');

test('the worker: finds, follows a growing conversation, hides key values, pages', async (t) => {
  const VALUE = 'sk-live-abcdef0123456789';
  let keys = [{ name: 'MY_KEY', value: VALUE }], version = 1, notes = [{ id: 'n1', title: 'Ideas', archived: false, file: path.join(CONF, 'none.md'), text: 'one green tea\nGreen Tea again' }];
  const state = { tabs: [{ id: 'a1', name: 'Lead', role: 'lead', sessionId: id(1) }, { id: 'b2', name: 'Worker', role: 'worker', sessionId: id(2) }],
    closedWorkers: [{ tab: { id: 'c3', name: 'Closed', role: 'worker', sessionId: id(3) }, closedAt: 5 }], prevLeadSessions: [{ sessionId: id(4), at: 4 }] };
  const s = createSearch({ sources: () => sourcesOf(state), notes: () => notes, keys: async () => keys, keysVersion: () => version });
  t.after(() => s.stop());
  const run = async (q, o) => { let r; do r = await s.run(q, o); while (r.reading); return r; };
  put(1, { type: 'assistant', timestamp: '2026-12-12T08:00:00Z', message: { content: [{ type: 'tool_use', name: 'mcp__hq__send_to_session', input: { session: 'Worker', message: 'please check the lantern' } }] } });
  // a tool result larger than one read, between two messages
  put(2, U('please check the lantern'), U([{ type: 'tool_result', content: 'zebra'.repeat(1200000) }]), A('the lantern is fine, value ' + VALUE), U('thanks for the lantern', { timestamp: '2026-12-12T09:00:00Z' }));
  put(3, A('closed lantern'));
  put(4, U('old lantern'));

  let r = await run('lantern');
  assert.strictEqual(r.total, 5);
  assert.deepStrictEqual(r.results.map((x) => x.who).sort(), ['claude', 'claude', 'lead', 'user', 'user']);
  assert.strictEqual(r.results[0].post + r.results[0].pre, 'thanks for the ', 'newest first');
  assert.strictEqual(r.results.find((x) => x.pre.startsWith('please')).who, 'lead', 'typed by the Team Lead, not the manager');
  assert.deepStrictEqual(r.results.map((x) => x.src.kind).sort(), ['closed', 'past', 'tab', 'tab', 'tab']);
  assert.ok(!JSON.stringify(r).includes(CONF.replace(/\\/g, '\\\\')), 'no file path reaches the window');
  assert.strictEqual((await run('zebra')).total, 0, 'raw tool output is not searched');

  // a key's value is neither found nor shown, also one added after the conversation was read
  assert.strictEqual((await run(VALUE)).total, 0);
  const pg = await s.page(id(2), 1, 'at');
  assert.strictEqual(pg.msgs[1].text, 'the lantern is fine, value [KEY:MY_KEY]');
  keys = [...keys, { name: 'OTHER', value: 'closed lantern' }]; version++;
  assert.strictEqual((await run('closed lantern')).total, 0);

  // growth, with a line that is only half written yet
  const line = JSON.stringify(A('a brand new walrus', { timestamp: '2026-12-12T10:00:00Z' }));
  fs.appendFileSync(file(2), line.slice(0, 60));
  assert.strictEqual((await run('walrus')).total, 0);
  fs.appendFileSync(file(2), line.slice(60) + '\n');
  assert.strictEqual((await run('walrus')).total, 1);

  // notes: every match is a result; a changed note; filters; a title
  r = await run('green tea');
  assert.deepStrictEqual(r.results.map((x) => [x.kind, x.i]), [['note', 0], ['note', 1]]);
  assert.strictEqual((await run('green tea', { filter: 'sessions' })).total, 0);
  assert.strictEqual((await run('lantern', { filter: 'notes' })).total, 0);
  assert.strictEqual((await run('ideas')).results[0].i, -1);
  notes = [{ ...notes[0], text: 'coffee' }];
  assert.strictEqual((await run('green tea')).total, 0);
  assert.strictEqual((await run('nothing like this')).total, 0);
  assert.strictEqual((await run('')).total, 0);

  // a transcript that is gone, or was written anew
  fs.unlinkSync(file(3));
  fs.writeFileSync(file(4), JSON.stringify(U('fresh')) + '\n');
  assert.strictEqual((await run('old lantern')).total, 0);
  assert.strictEqual((await run('fresh')).total, 1);
  assert.strictEqual(await s.page(id(9), 0), null);

  // stopped (as after half an hour without a search), then used again: a page works on its own
  s.stop();
  assert.ok(!s.running());
  assert.strictEqual((await s.page(id(2), 0, 'at')).msgs[0].who, 'lead');
});

test('paging walks a long conversation without a gap or a repeat', async (t) => {
  const s = createSearch({ sources: () => sourcesOf({ tabs: [{ id: 'a1', name: 'Long', sessionId: id(7) }] }), notes: () => [], keys: async () => [], keysVersion: () => 0 });
  t.after(() => s.stop());
  put(7, ...Array.from({ length: 200 }, (_, i) => A(i === 60 ? 'x'.repeat(400000) : 'message ' + i)));
  let p = await s.page(id(7), 100, 'at'), from = p.from, to = p.to;
  assert.ok(from < 100 && to > 101 && p.total === 200);
  for (let i = 0; i < 30 && from > 0; i++) { p = await s.page(id(7), from, 'before'); assert.strictEqual(p.to, from); assert.ok(p.msgs.length); from = p.from; }
  for (let i = 0; i < 30 && to < 200; i++) { p = await s.page(id(7), to - 1, 'after'); assert.strictEqual(p.from, to); assert.ok(p.msgs.length); to = p.to; }
  assert.deepStrictEqual([from, to], [0, 200]);
});

test('conversations that leave HQ\'s lists stay searchable, each once', () => {
  const state = { tabs: [{ id: 'a', name: 'T', role: 'worker', sessionId: id(1) }], closedWorkers: [], prevLeadSessions: [] };
  rememberPast(state, { name: 'Gone', role: 'worker', sessionId: id(2), transcriptPath: 'x' });
  rememberPast(state, { name: 'Gone again', role: 'worker', sessionId: id(2) });
  rememberPast(state, state.tabs[0]);
  rememberPast(state, { name: 'no session' }); rememberPast(state, null);
  assert.deepStrictEqual(sourcesOf(state).map((x) => [x.name, x.kind]), [['T', 'tab'], ['Gone again', 'past']]);
});

test('opening a result never types into a session or starts one by itself', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'search.js'), 'utf8');
  assert.doesNotMatch(src, /hq\.(input|ensure|restart|askLead|notesSend|newTab)\b/);
  // the two that start a session are only in the view's own buttons
  for (const m of src.matchAll(/^.*hq\.(reopenClosed|restoreLead)\(.*$/gm)) assert.match(m[0], /button\(/);
});
