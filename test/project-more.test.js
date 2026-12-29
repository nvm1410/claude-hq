// The last rows of a project's page: pull requests (src/github.js), decisions (src/decisions.js) and documents
// (src/project-files.js), and the parts of main.js that feed them. Made-up folders and answers only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('../src/github');
const { createDecisions, reworded } = require('../src/decisions');
const { createFiles, named } = require('../src/project-files');
const V = require('../src/project-view');
const ready = require('../src/ready');
const skipped = require('../src/skipped');
const { partOf } = require('./helpers/part-of');
const D = 86400_000, NOW = Date.UTC(2026, 11, 29, 12);
const dirOf = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-more-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('the repository comes from the folder\'s own git settings, GitHub only', () => {
  const c = (url, name = 'origin') => `[core]\n\tbare = false\n[remote "${name}"]\n\turl = ${url}\n\tfetch = +refs/heads/*\n[branch "main"]\n\tremote = origin\n`;
  for (const u of ['https://github.com/acme/bakery-site.git', 'https://github.com/acme/bakery-site', 'git@github.com:acme/bakery-site.git', 'ssh://git@github.com/acme/bakery-site.git', 'https://x-token:abc@github.com/acme/bakery-site.git']) assert.strictEqual(G.repoOf(c(u).replace(/\n/g, '\r\n')), 'acme/bakery-site', u);
  for (const u of ['https://gitlab.com/acme/x.git', 'https://github.com.evil.example/acme/x', 'https://evil.example/github.com/acme/x', '--repo=x', 'https://github.com/acme/..', 'https://github.com/-R/x']) assert.strictEqual(G.repoOf(c(u)), null, u);
  assert.strictEqual(G.repoOf(c('https://github.com/acme/x', 'fork')), null); assert.strictEqual(G.repoOf(''), null); assert.strictEqual(G.repoOf('[remote "origin"]\n[remote "b"]\n url = https://github.com/acme/x'), null);
});

test('one bad entry in a data file: left out, the rest stays, the file is kept aside once', (t) => {
  const d = dirOf(t), logs = [], log = (...a) => logs.push(a.join(' ')), put = (f, items, o = {}) => fs.writeFileSync(path.join(d, f), JSON.stringify({ version: 1, items, ...o })), aside = (f) => fs.readdirSync(d).filter((x) => x.startsWith(f + '.bad-')).length;
  const junk = [null, {}, [], 'x', 7], { createProjects } = require('../src/projects'), deps = { roots: () => [d], mainFolder: async () => null, log };
  put('projects.json', [...junk, { id: 'P4', name: 'Shop', folders: [path.join(d, 'shop')], aka: null }, { id: 'P5', name: 'No folder', folders: [null] }], { seen: { a: 5, b: 'c' }, next: null });
  const P = () => createProjects(d, deps), p = P();
  assert.deepStrictEqual(p.snapshot().map((x) => [x.id, x.aka, x.lastAt]), [['P4', [], 0]]); assert.deepStrictEqual(p.seen(), { b: 'c' }); assert.strictEqual(p.find('shop').id, 'P4'); assert.match(p.listText(), /Shop/); assert.deepStrictEqual(p.foldersOf({ cwd: d }), []);
  P(); P(); assert.strictEqual(aside('projects.json'), 1, 'not again at every start'); assert.strictEqual(p.used(path.join(d, 'new')).id, 'P5', 'no number is given twice'); p.save();
  put('decisions.json', [...junk, { id: 'D3', kind: 'question', text: 'Which photo?', at: 5, ref: 'a' }, { id: 'D2', kind: 'what', text: 'x', at: 1 }, { id: 'D1', kind: 'ticked', text: 'x' }]);
  const q = createDecisions(d, { log, now: () => 9 }); assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d, 'decisions.json'), 'utf8')).items.length, 1, 'saved without them at once'); assert.deepStrictEqual(q.list().map((x) => [x.id, x.folders]), [['D3', []]]); assert.strictEqual(q.answer('a', 'The oven.').id, 'D3'); assert.strictEqual(q.left('Next?', 'a', {}).id, 'D4'); assert.strictEqual(aside('decisions.json'), 1);
  put('project-files.json', [...junk, { path: path.join(d, 'a.md'), folder: d, at: 1 }, { path: 'x' }, { folder: d }]);
  const f = createFiles(d, { log, roots: () => [d], folderOf: async () => null, temp: path.join(d, 'tmp') }); assert.deepStrictEqual(f.list([d]), []); createFiles(d, { log, roots: () => [d], folderOf: async () => null }); f.save(); assert.strictEqual(aside('project-files.json'), 1);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d, 'project-files.json'), 'utf8')).items.length, 1); assert.ok(logs.some((l) => /decisions\.json is damaged \(7 bad entries left out\), kept aside/.test(l)));
  assert.ok(V.build({ projects: p.snapshot(), folders: () => [], main: () => null, tabs: [], card: () => null, prompts: [], todos: [], closed: [], running: [], lessons: [], keys: [], decisions: q.list() }).length);
});

test('a real click of the manager and a question that reads like one are told apart, on the PC and on the phone', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const [f, at] of [['src/renderer/projects.js', 'const when = '], ['phone-view/app.js', "['Decisions', "]]) {
    const s = src(f), part = s.slice(s.indexOf(at), s.indexOf(at) + 200); assert.match(part, /d\.kind === 'question' \? 'a session asked, ' : 'your own click, '/, f);
  }
});

const pr = (n, state, o = {}) => ({ number: n, url: `https://github.com/acme/site/pull/${n}`, title: 'T' + n, state, isDraft: false, statusCheckRollup: [], updatedAt: new Date(NOW).toISOString(), ...o });
test('the pull requests of a repository: read only, every 5 minutes at most, and it says when it cannot', async () => {
  const asked = [], logs = []; let t = NOW, fail = false, pushes = 0;
  const g = G.createGithub({ now: () => t, log: (...a) => logs.push(a.join(' ')), onChange: () => pushes++, run: async (a) => { asked.push(a); if (fail) throw new Error('refused or offline'); return JSON.stringify(a[5] === 'open' ? [pr(15, 'OPEN', { isDraft: true, statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] })] : [pr(12, 'MERGED', { mergedAt: new Date(NOW - D).toISOString() })]); } });
  assert.strictEqual(g.ofRepos(['acme/site']), null, 'nothing asked yet');
  await Promise.all([g.refreshRepos(['acme/site', 'acme/site']), g.refreshRepos(['acme/site'])]);
  assert.strictEqual(asked.length, 2); for (const a of asked) assert.deepStrictEqual(a.slice(0, 4), ['pr', 'list', '-R', 'acme/site']);
  assert.deepStrictEqual(g.ofRepos(['acme/site']).list.map((p) => [p.number, p.state, p.checks]), [[15, 'open', '1 check failed'], [12, 'merged', '']]);
  assert.strictEqual(g.ofRepos(['acme/site']).list[1].endedAt, NOW - D);
  t += G.FRESH_MS - 1; await g.refreshRepos(['acme/site']); assert.strictEqual(asked.length, 2);
  t += 1; fail = true; await g.refreshRepos(['acme/site']); await g.refreshRepos(['acme/site']); assert.strictEqual(asked.length, 3, 'a failed try waits as long');
  const r = g.ofRepos(['acme/site', 'acme/other']); assert.deepStrictEqual([r.list.length, r.at, r.why], [2, NOW, 'refused or offline'], 'what was read before stays, with its time'); assert.strictEqual(logs.filter((l) => /not read/.test(l)).length, 1);
  t += G.FRESH_MS; fail = false; await g.refreshRepos(['acme/site']); assert.strictEqual(g.ofRepos(['acme/site']).why, ''); assert.strictEqual(pushes, 3);
});

test('decisions: a session\'s answer goes to its own latest question, once and within a day; an undone click goes', (t) => {
  const dir = dirOf(t); let now = NOW; const d = createDecisions(dir, { now: () => now });
  d.left('Which days are you closed?', 'a', { who: { id: 'a', name: 'A' }, folders: ['F'] }); d.left('Pay online?', 'b', {});
  assert.strictEqual(d.answer('c', 'x'), null); assert.strictEqual(d.answer('a', ' \n '), null);
  assert.strictEqual(d.answer('a', 'Closed 24 to\n26 December.\x1b[31m').text, 'Which days are you closed?'); assert.strictEqual(d.answer('a', 'Something else'), null, 'the first one stays');
  now += D; assert.strictEqual(d.answer('b', 'late'), null);
  d.click('ticked', 'Pay', 'T1', { project: 'P' }); d.click('removed', 'Try it', 'T2', {}); d.undo('ticked', 'T1'); d.undo('ticked', 'T2');
  const l = createDecisions(dir).list(); assert.deepStrictEqual(l.map((x) => [x.kind, x.text, x.answer]), [['removed', 'Try it', undefined], ['question', 'Pay online?', undefined], ['question', 'Which days are you closed?', l[2].answer]]); assert.match(l[2].answer, /^Closed 24 to 26 December\./);
  for (let i = 0; i < 510; i++) d.click('ticked', 'x' + i, 'x', {}); assert.strictEqual(d.list().length, 500);
  assert.ok(reworded('Which photo: the oven or the counter?', 'The oven photo or the counter photo, which one?')); assert.ok(!reworded('Which photo: the oven or the counter?', 'Send it on 2 January?')); assert.ok(!reworded('', 'x'));
});

test('main.js: a question that leaves a card is kept; what the manager removed is the manager\'s, not a question', () => {
  const kept = [], s = { forProjects: (t) => !t.role, ready, skipped, reworded, whereOf: () => ({}), decisions: { left: (q, id, w, a) => { kept.push(q); return { text: q, answer: a }; } } };
  const gone = partOf('main.js', 'function questionGone(', s), t = { id: 'a' }, q = { needs: 'Which photo: the oven or the counter?' };
  assert.strictEqual(gone(t, q, { needs: 'Which photo, the oven or the counter? See the page.' }), null, 'only reworded'); assert.strictEqual(gone(t, { needs: '' }, { needs: '' }), null); assert.strictEqual(gone(t, undefined, null), null); assert.strictEqual(gone({ role: 'lead' }, q, null), null);
  const r = { ...ready.put({}, ready.make({ on_yes: 'it goes live.', links: [] }, {})) }; assert.strictEqual(gone(t, r, { needs: '' }), null, 'ready for review is no question');
  const sk = { id: 'b' }; skipped.skip(sk, q.needs); assert.strictEqual(gone(sk, q, { needs: '' }), null, 'removed by the manager');
  assert.deepStrictEqual(kept, []); assert.strictEqual(gone(t, q, r, 'The oven.').answer, 'The oven.'); gone(t, q, { needs: 'Send it on 2 January?' }); gone(t, q, null, ''); assert.strictEqual(kept.length, 3);
});

test('which documents a step names', () => {
  const cwd = path.resolve('/w'), n = (tool_name, tool_input) => named({ tool_name, tool_input }, cwd);
  assert.deepStrictEqual(n('Write', { file_path: path.join(cwd, 'plan.md') }), { just: false, paths: [path.join(cwd, 'plan.md')] }); assert.deepStrictEqual(n('Write', { file_path: path.join(cwd, 'a.js') }).paths, []); assert.deepStrictEqual(n('Read', { file_path: 'plan.md' }).paths, []);
  assert.deepStrictEqual(n('Bash', { command: 'python make.py "out/Price list 2027.pdf" --pic=shot.png \'b c.csv\' x.pdf.bak *.md $D/y.md && echo hi>notes.md' }), { just: true, paths: ['out/Price list 2027.pdf', 'shot.png', 'b c.csv', 'notes.md'].map((p) => path.resolve(cwd, p)) });
  assert.deepStrictEqual(n('SendUserFile', { files: ['r.pdf'] }).paths, [path.join(cwd, 'r.pdf')]);
  if (process.platform === 'win32') assert.deepStrictEqual(n('Bash', { command: 'x > /d/Code/a/b.md' }).paths, ['D:\\Code\\a\\b.md']);
});

test('documents: whose they are, what is skipped, and what is gone from the disk is not shown', async (t) => {
  const dir = dirOf(t), root = path.join(dir, 'Code'), P = (...p) => path.join(root, ...p), put = (p, age = 0) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); if (age) fs.utimesSync(p, new Date(Date.now() - age), new Date(Date.now() - age)); return p; };
  for (const r of ['site', 'site-new']) fs.mkdirSync(P(r, '.git'), { recursive: true });
  const repo = async (p) => (p.startsWith(P('site')) ? P('site') : null), F = createFiles(dir, { roots: () => [root], folderOf: repo, temp: P('tmp') });
  const w = (p) => F.step({ tool_name: 'Write', tool_input: { file_path: p } }, P('site'), [P('site')]);
  put(P('site', 'README.md'), 9 * D); await w(put(P('site', 'docs', 'plan.md'), 3 * D)); await w(put(P('docs', 'report.pdf'), 2 * D)); await w(put(P('site-new', 'hours.md'), D));
  for (const p of [P('site', 'test', 'fixtures', 'a.md'), P('site', '.claude', 'x.md'), P('site', 'node_modules', 'a', 'x.md'), P('site', 'CLAUDE.md'), P('tmp', 't.md'), path.join(dir, 'else', 'o.md')]) assert.strictEqual(await w(put(p)), false, p);
  assert.strictEqual(await w(P('site', 'never.md')), false);
  const sh = (c) => F.step({ tool_name: 'Bash', tool_input: { command: c } }, P('site'), [P('site')]); put(P('site', 'old.csv'), D); assert.strictEqual(await sh('cat old.csv'), false, 'only read'); put(P('site', 'new.csv')); assert.strictEqual(await sh('node make.js new.csv'), true);
  assert.deepStrictEqual(F.list([P('site')]), [], 'the disk is looked at when the page opens'); assert.strictEqual(await F.check([P('site')]), true); assert.strictEqual(await F.check([P('site')]), false);
  assert.deepStrictEqual(F.list([P('site')]).map((x) => x.name), ['new.csv', 'hours.md', 'report.pdf', 'plan.md', 'README.md']);
  fs.rmSync(P('docs', 'report.pdf')); put(P('site', 'hours.md')); fs.rmSync(P('site-new'), { recursive: true }); await F.check([P('site')]);
  assert.deepStrictEqual(F.list([P('site')]).map((x) => x.path).sort(), [P('site', 'README.md'), P('site', 'docs', 'plan.md'), P('site', 'hours.md'), P('site', 'new.csv')], 'a worktree\'s document is found in the main folder once it is merged');
  F.save(); const again = createFiles(dir, { roots: () => [root], folderOf: repo }); await again.check([P('site')]); assert.strictEqual(again.list([P('site')]).length, 4);
});

test('the page: whose words a decision has, pull requests in order, and nothing of the files on the phone', () => {
  const p = { id: 'P1', name: 'Bakery website', aka: [], folders: ['D:\\Code\\bakery'], lastAt: NOW }, q = { id: 'P2', name: 'Garden', aka: [], folders: ['D:\\Code\\garden'], lastAt: NOW };
  const list = [[11, 'merged', 40 * D], [12, 'merged', 2 * D], [14, 'open', 0], [15, 'open', 0]].map(([number, state, ago]) => ({ number, title: 'T' + number, url: 'u' + number, state, draft: number === 15, checks: number === 14 ? 'checks passed' : '', endedAt: state === 'open' ? null : NOW - ago }));
  const l = V.build({ projects: [p, q], folders: () => [], main: () => null, tabs: [], card: () => null, prompts: [], todos: [], closed: [], running: [], lessons: [], keys: [], prs: (f) => (f[0] === p.folders[0] ? { list, at: NOW, why: '' } : { list: [], at: NOW, why: '' }), files: (f) => (f[0] === p.folders[0] ? [{ name: 'Secret plan.md', path: 'D:\\Code\\bakery\\Secret plan.md', at: 1 }] : []),
    decisions: [{ kind: 'question', text: 'Q1?', answer: 'A', folders: ['D:\\Code\\bakery', 'D:\\Code\\garden'], who: { id: 'x', name: 'W' }, at: 2 }, { kind: 'ticked', text: 'Pay', project: 'garden', folders: ['D:\\Code\\bakery'], at: 1 }, { kind: 'ticked', text: 'Nowhere', project: 'x', folders: [], at: 1 }] }, NOW);
  const b = l.find((x) => x.id === 'P1'), g = l.find((x) => x.id === 'P2');
  assert.deepStrictEqual(b.prs.rows.map((r) => [r.number, r.text]), [[15, 'draft'], [14, 'checks passed'], [12, 'merged']]); assert.strictEqual(b.prs.open, 2); assert.strictEqual(g.prs, null, 'no pull requests, no row');
  assert.deepStrictEqual([b.decisions.map((d) => d.text), g.decisions.map((d) => d.text)], [['Q1?'], ['Q1?', 'Pay']]);
  const s = JSON.stringify(V.forPhone(l)); assert.doesNotMatch(s, /Secret|D:\\|"u14"/); assert.match(s, /T14/); assert.match(s, /Q1\?/);
});
