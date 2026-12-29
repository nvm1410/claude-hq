// The projects (src/projects.js: which folders belong together), what their pages show (src/project-view.js), and the parts
// of main.js and the page that use them. Made-up folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createProjects } = require('../src/projects');
const V = require('../src/project-view');
const { partOf } = require('./helpers/part-of');

function disk(t, repos = ['bakery-site', 'bakery-orders', 'garden-shop'], plain = ['texts']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-projects-')), root = path.join(dir, 'Code'), data = path.join(dir, 'data');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const r of repos) fs.mkdirSync(path.join(root, r, '.git'), { recursive: true });
  for (const r of plain) fs.mkdirSync(path.join(root, r, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(root, 'bakery-site-new'), { recursive: true }); fs.writeFileSync(path.join(root, 'bakery-site-new', '.git'), 'gitdir: x'); // a worktree
  fs.mkdirSync(data);
  const at = (...p) => path.join(root, ...p), main = async (d) => (path.basename(d) === 'bakery-site-new' ? at('bakery-site') : null);
  return { dir, root, data, at, make: (o = {}) => createProjects(data, { roots: () => [root], mainFolder: main, now: () => 1000, ...o }) };
}

test('one project for each main folder; a worktree belongs to its main folder', async (t) => {
  const d = disk(t), P = d.make();
  assert.strictEqual(await P.cwd({ cwd: d.at('bakery-site-new') }, 5), d.at('bakery-site'));
  await P.cwd({ cwd: d.at('bakery-site') }, 9); await P.cwd({ cwd: d.at('BAKERY-SITE') }, 3); await P.cwd({ cwd: d.at('texts', 'sub') }, 4);
  assert.deepStrictEqual(P.snapshot().map((p) => [p.name, p.folders, p.lastAt]), [['bakery-site', [d.at('bakery-site')], 9], ['texts', [d.at('texts')], 4]]);
  assert.strictEqual(await P.cwd({ cwd: d.root }), null, 'the code root is no project');
  assert.strictEqual(await P.cwd({ cwd: d.at('gone') }), null, 'a folder that is not on the disk makes none');
  // outside the code roots: a folder inside a project's folder belongs to it, also when it is gone
  const far = path.join(d.dir, 'far', 'shop'); fs.mkdirSync(path.join(far, 'docs'), { recursive: true });
  assert.strictEqual(await P.cwd({ cwd: far }), far); assert.strictEqual(await P.cwd({ cwd: path.join(far, 'docs') }), far); assert.strictEqual(await P.cwd({ cwd: path.join(far, 'gone') }), far); assert.strictEqual(await P.cwd({ cwd: far + '-2' }), null);
  await P.update({ project: 'texts', add_folder: far });
  P.save(); const Q = d.make(); fs.rmSync(d.at('bakery-site-new'), { recursive: true });
  assert.strictEqual(await Q.cwd({ cwd: d.at('bakery-site-new') }), d.at('bakery-site'), 'a removed worktree keeps its project');
  assert.strictEqual(Q.snapshot().length, 2);
});

test('a changed file counts for its repository, never a folder with documents or a temp folder', async (t) => {
  const d = disk(t), P = d.make();
  assert.strictEqual(await P.file(d.at('bakery-site-new', 'src', 'deep', 'a.js')), d.at('bakery-site'));
  assert.strictEqual(await P.file(d.at('texts', 'plan.md')), null); assert.strictEqual(await P.file(path.join(d.dir, 'tmp', 'x.js')), null); assert.strictEqual(await P.file(d.at('note.md')), null);
  assert.deepStrictEqual(P.snapshot().map((p) => p.name), ['bakery-site']);
});

test('the Team Lead joins folders, takes one out again and changes the name', async (t) => {
  const d = disk(t), P = d.make(); for (const f of ['bakery-site', 'bakery-orders', 'garden-shop']) await P.cwd({ cwd: d.at(f) }, 5);
  await P.update({ project: 'bakery-site', name: 'Bakery website', add_folder: d.at('bakery-orders') }, 'Team Lead');
  const [b] = P.snapshot(); assert.deepStrictEqual([P.snapshot().length, b.name, b.folders], [2, 'Bakery website', [d.at('bakery-site'), d.at('bakery-orders')]]);
  for (const n of ['bakery website', 'bakery-site', 'Bakery Orders', b.id, d.at('bakery-orders')]) assert.strictEqual(P.find(n), b, n);
  await assert.rejects(P.update({ project: 'garden-shop', name: 'bakery  WEBSITE' }), /has the name/); await assert.rejects(P.update({ project: 'x' }), /No project "x"/); await assert.rejects(P.update({ project: b.id }), /Say what to change/);
  await assert.rejects(P.update({ project: b.id, add_folder: d.root }), /not the root/); await assert.rejects(P.update({ project: b.id, add_folder: d.at('gone') }), /existing folder/); await assert.rejects(P.update({ project: 'garden-shop', remove_folder: d.at('garden-shop') }), /at least one/); await assert.rejects(P.update({ project: b.id, remove_folder: d.at('garden-shop') }), /has no folder/);
  await P.update({ project: b.id, remove_folder: d.at('bakery-orders') });
  assert.deepStrictEqual(P.snapshot().map((p) => p.name).sort(), ['Bakery website', 'bakery-orders', 'garden-shop']);
  assert.notStrictEqual(P.find('bakery-orders'), b, 'its name goes back with it');
  const Q = d.make(); assert.deepStrictEqual(Q.snapshot(), P.snapshot(), 'saved at once'); assert.strictEqual(new Set(Q.snapshot().map((p) => p.id)).size, 3);
});

test('a damaged file is set aside, an unreadable place loses nothing', async (t) => {
  const d = disk(t); fs.writeFileSync(path.join(d.data, 'projects.json'), '{ broken');
  const P = d.make(); await P.cwd({ cwd: d.at('garden-shop') }); P.save();
  assert.ok(fs.readdirSync(d.data).some((f) => f.startsWith('projects.json.bad-'))); assert.strictEqual(d.make().snapshot().length, 1);
});

test('a blocked worker waits for you on its page too, also when it wrote no sentence for you', () => {
  const b = (card) => V.build({ projects: [{ id: 'P1', name: 'Shop', folders: ['C:\\shop'], aka: [], lastAt: 1 }], folders: () => ['C:\\shop'], main: () => null, tabs: [{ id: 'a', name: 'Prices', role: 'worker', live: 'waiting', keys: 0, cwd: 'C:\\shop' }], card: () => card, prompts: [], todos: [], closed: [], running: [], lessons: [], keys: [] }, Date.now())[0];
  const g = b({ status: 'blocked', headline: 'The price list is missing', updatedAt: 5 }); assert.deepStrictEqual(g.waits.map((w) => [w.k, w.text, w.tab]), [['question', 'Blocked: The price list is missing', 'a']]); assert.strictEqual(g.asks, 1); assert.deepStrictEqual(g.idle, []);
  assert.strictEqual(b({ status: 'blocked', needs: 'Which list?' }).waits[0].text, 'Which list?'); assert.strictEqual(b({ status: 'idle' }).waits.length, 0);
});

// ---- what a page shows
const NOW = Date.UTC(2026, 11, 29, 12), M = 60_000, D = 86400_000;
const PROJ = [{ id: 'P1', name: 'Bakery website', aka: ['bakery-site'], folders: ['D:\\Code\\bakery-site', 'D:\\Code\\bakery-orders'], lastAt: NOW - 4 * M }, { id: 'P2', name: 'garden-shop', aka: [], folders: ['D:\\Code\\garden-shop'], lastAt: NOW - 3 * D }, { id: 'P3', name: 'old-one', aka: [], folders: ['D:\\Code\\old-one'], lastAt: NOW - 20 * D }];
function view(o = {}) {
  const cards = o.cards || {};
  return V.build({ projects: PROJ, folders: (t) => [t.cwd, ...(t.touched || [])], main: (d) => (/-new$/.test(d) ? d.slice(0, -4) : null), tabs: [], card: (id) => cards[id], prompts: [], todos: [], closed: [], running: [], lessons: [], keys: [], ...o }, NOW);
}
const tab = (id, name, f, o = {}) => ({ id, name, cwd: 'D:\\Code\\' + f, live: 'waiting', keys: 0, ...o });
const at = (l, n) => l.find((p) => p.name === n);

test('waits for you, at work, at rest and finished; a session on two projects shows on both', () => {
  const l = view({ tabs: [tab('l', 'Team Lead', 'bakery-site', { role: 'lead' }), tab('a', 'Bakery website - front page', 'bakery-site'), tab('b', 'Price list', 'bakery-orders', { live: 'working', touched: ['D:\\Code\\garden-shop'] }), tab('c', 'Bakery website - hours', 'bakery-site'), tab('d', 'Texts', 'bakery-site'), tab('e', 'Photos', 'bakery-site'), tab('f', 'Limited', 'bakery-site', { limit: { until: 5, auto: true, at: 1 } })],
    cards: { l: { needs: 'x' }, a: { needs: 'Which photo?', headline: 'h', updatedAt: NOW - M }, b: { headline: 'Reading prices', progress: 15 }, c: { ready: { yes: 'live.', links: [], facts: 'checks passed' }, needs: 'Ready…', headline: 'New hours', updatedAt: NOW }, d: { status: 'done', headline: 'Written' }, e: { status: 'working', headline: 'Sorting' }, f: {} },
    prompts: [{ tabId: 'e', since: NOW - 5 * M }], todos: [{ id: 'T1', text: 'Pay', project: 'bakery-site', createdAt: 1 }, { id: 'T2', text: 'Look', project: 'Bakery Website', optional: true, createdAt: 2 }, { id: 'T3', text: 'Later', project: 'bakery-site', showOn: '2099-01-01' }] });
  const b = at(l, 'Bakery website'), g = at(l, 'garden-shop');
  assert.deepStrictEqual(b.waits.map((w) => [w.k, w.text]), [['question', 'Which photo?'], ['prompt', 'Waits for your answer in its terminal'], ['ready', 'New hours'], ['todo', 'Pay'], ['todo', 'Look']]);
  assert.deepStrictEqual([b.asks, b.ready], [3, 1], 'an optional to-do is not counted');
  assert.deepStrictEqual(b.work.map((w) => [w.name, w.also, w.limit]), [['Price list', ['garden-shop'], undefined], ['Limited', [], { until: 5, auto: true }]]);
  assert.deepStrictEqual(g.work.map((w) => [w.name, w.also, w.progress]), [['Price list', ['Bakery website'], 15]]);
  assert.deepStrictEqual([b.finished.map((x) => x.name), b.idle.length], [['Texts'], 0]); assert.strictEqual(b.waits[0].who, 'Bakery website - front page');
  assert.strictEqual(V.taskName('Bakery website - front page', PROJ[0]), 'Front page'); assert.strictEqual(V.taskName('Garden - front page', PROJ[0]), 'Garden - front page');
});

test('the list: who waits first, then ready, then at work, then the newest; quiet ones are marked', () => {
  assert.deepStrictEqual(view().map((p) => [p.name, p.quiet]), [['Bakery website', false], ['garden-shop', false], ['old-one', true]]);
  const l = view({ tabs: [tab('a', 'A', 'old-one'), tab('b', 'B', 'garden-shop')], cards: { a: { needs: 'x' }, b: { ready: { yes: 'y', links: [] } } } });
  assert.deepStrictEqual(l.map((p) => p.name), ['old-one', 'garden-shop', 'Bakery website']); assert.strictEqual(l[0].quiet, false);
});

test('a to-do finds its project by name, folder or session; the rest is under "No project"', () => {
  const l = view({ tabs: [tab('a', 'A', 'garden-shop')], closed: [{ id: 'z', name: 'Z', cwd: 'D:\\Code\\old-one', closedAt: NOW, cleared: true }],
    todos: [['1', 'GARDEN shop'], ['2', 'D:\\Code\\bakery-orders\\sub'], ['3', 'tax office'], ['4', '', 'a'], ['5', '', 'z'], ['6', 'D:\\Code\\bakery-site2']].map(([id, project, s]) => ({ id, text: id, project, createdAt: 1, session: s ? { id: s, name: s } : null })) });
  const ids = (n) => at(l, n).waits.map((w) => w.todo).sort().join('');
  assert.deepStrictEqual([ids('garden-shop'), ids('Bakery website'), ids('old-one'), ids('No project')], ['14', '2', '5', '36']);
  assert.strictEqual(l[l.length - 1].name, 'No project'); assert.strictEqual(at(l, 'No project').waits.find((w) => w.todo === '3').project, 'tax office', 'it says what was typed');
  assert.ok(!view().some((p) => !p.id), 'not there when nothing is in it');
  assert.strictEqual(at(view({ tabs: [{ id: 'q', name: 'Q', cwd: 'D:\\Code', live: 'waiting' }], cards: { q: { needs: 'Which one?' } } }), 'No project').waits[0].text, 'Which one?', 'a question is never lost');
});

test('closed sessions, what keeps running, lessons and names of keys', () => {
  const l = view({ closed: [{ id: 'x', name: 'Bakery website - banner', cwd: 'D:\\Code\\bakery-site', closedAt: NOW - D, summary: 'Banner is up', cleared: true }, { id: 'y', name: 'Y', cwd: 'D:\\Code\\bakery-site', closedAt: NOW - 40 * D, cleared: true }, { id: 'r', name: 'R', cwd: 'D:\\Code\\bakery-site', closedAt: NOW, card: { headline: 'Ready one', ready: { yes: 'z', links: [] } } }],
    running: [['a', 'running'], ['b', 'unknown'], ['c', 'stopped']].map(([name, status]) => ({ id: name, name, status, project: 'D:\\Code\\bakery-site', schedule: 'daily' })), lessons: [{ id: 'L1', scope: 'project', status: 'approved', title: 'T', folder: 'D:\\Code\\bakery-site' }, { id: 'L2', scope: 'all', status: 'approved', title: 'U' }, { id: 'L3', scope: 'project', status: 'rejected', title: 'V', folder: 'D:\\Code\\bakery-site' }],
    keys: [{ name: 'BAKERY_TOKEN', desc: 'secret text', usage: [{ cwd: 'D:\\Code\\bakery-site-new' }, { cwd: 'D:\\Code\\garden-shop', refused: true }] }] }), b = at(l, 'Bakery website');
  assert.deepStrictEqual(b.finished.map((x) => [x.name, x.text, x.closed]), [['Banner', 'Banner is up', 'x']]); assert.deepStrictEqual(b.waits.map((w) => [w.k, w.text, w.closed]), [['ready', 'Ready one', 'r']]);
  assert.deepStrictEqual(b.running.map((r) => [r.name, r.status]), [['b', 'unknown'], ['a', 'running']]); assert.deepStrictEqual(b.lessons.map((x) => x.title), ['T']); assert.deepStrictEqual(b.keys, [{ name: 'BAKERY_TOKEN' }]); assert.deepStrictEqual(at(l, 'garden-shop').keys, []);
});

test('the phone gets no folder path, no key name and no tab id', () => {
  const l = view({ tabs: [tab('tabid1', 'A', 'bakery-site')], cards: { tabid1: { needs: 'Q?' } }, keys: [{ name: 'BAKERY_TOKEN', usage: [{ cwd: 'D:\\Code\\bakery-site' }] }], closed: [{ id: 'closedid', name: 'C', cwd: 'D:\\Code\\bakery-site', closedAt: NOW, cleared: true }] });
  const s = JSON.stringify(V.forPhone(l)); assert.match(s, /Q\?/); assert.doesNotMatch(s, /BAKERY_TOKEN|D:\\|tabid1|closedid/); assert.strictEqual(V.forPhone(l)[0].folders, 2);
});

// ---- main.js
const until = async (f) => { for (let i = 0; i < 50 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); };
test('main.js: the hooks say where a session works; the Team Lead and the Assistant belong to no project', async () => {
  const cwds = [], tabs = {}, s = { projects: { cwd: async (t) => { cwds.push(t.name); }, file: async (f) => (/garden/.test(f) ? 'D:\\Code\\garden-shop' : /bakery/.test(f) ? 'D:\\Code\\bakery-site' : null), own: () => 'D:\\Code\\bakery-site', foldersOf: () => [] }, path, files: { step: async () => {} }, EDITS: ['Write', 'Edit'], changed: () => { s.n++; }, log: () => {}, n: 0 };
  s.forProjects = partOf('main.js', 'const forProjects = ', s, { end: ';', wrap: (x) => x.replace('const forProjects = ', '').replace(/;.*$/, '') });
  const note = partOf('main.js', 'function noteWork(', s), w = tabs.w = { name: 'W', cwd: 'x' }, ev = (tool_name, file_path, hook_event_name = 'PostToolUse') => ({ hook_event_name, tool_name, tool_input: { file_path } });
  note(w, { hook_event_name: 'UserPromptSubmit' }); note({ name: 'L', role: 'lead' }, { hook_event_name: 'UserPromptSubmit' }); assert.deepStrictEqual(cwds, ['W']);
  note(w, ev('Edit', 'D:\\Code\\garden-shop\\a.js')); note(w, ev('Read', 'D:\\Code\\garden-shop\\a.js')); note(w, ev('Write', 'D:\\Code\\bakery-site\\a.js')); note(w, ev('Write', 'a.js')); note(w, ev('Write', 'D:\\Temp\\a.js'));
  await until(() => w.touched); assert.deepStrictEqual(Object.keys(w.touched), ['D:\\Code\\garden-shop']); assert.strictEqual(s.n, 1);
  note(w, ev('Edit', 'D:\\Code\\garden-shop\\b.js')); await new Promise((r) => setTimeout(r, 10)); assert.strictEqual(s.n, 1, 'known already');
  const r = { name: 'R' }; note(r, ev('Read', 'D:\\Code\\garden-shop\\a.js')); await new Promise((q) => setTimeout(q, 10)); assert.strictEqual(r.touched, undefined);
});
