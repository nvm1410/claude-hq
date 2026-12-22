// Tests for src/lessons.js with made-up lessons in a temp folder. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLessons, mark, COMPACT_EVERY, PROMPT_CAP, TEXT_MAX } = require('../src/lessons');
const memory = require('../src/lesson-memory');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hq-lessons-'));
const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'lessons.json'), 'utf8'));
const PROJ_A = path.resolve(os.tmpdir(), 'proj-a');
const PROJ_B = path.resolve(os.tmpdir(), 'proj-b');
let n = 0;
const add = (L, extra = {}) => L.propose({ title: 'Sample ' + (++n), text: `Sample rule number ${n}.`, scope: 'all', source: 'self-review', approved: true, ...extra }).lesson;

test('purges rejected, retired and merged lessons once, after writing a backup', () => {
  const dir = tmp();
  const old = { lessons: [
    { id: 'Laaaaa1', text: 'Keep this one.', scope: 'all', status: 'approved', replaces: ['Lgone01'] },
    { id: 'Laaaaa2', text: 'Waiting.', scope: 'all', status: 'proposed' },
    { id: 'Lgone01', text: 'Merged away.', scope: 'all', status: 'merged', mergedInto: 'Laaaaa1' },
    { id: 'Lgone02', text: 'Rejected.', scope: 'all', status: 'rejected' },
    { id: 'Lgone03', text: 'Retired.', scope: 'all', status: 'retired' },
  ] };
  const raw = JSON.stringify(old, null, 2);
  fs.writeFileSync(path.join(dir, 'lessons.json'), raw);
  const logs = [];
  createLessons(dir, (...a) => logs.push(a.join(' ')));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'lessons.before-purge.json'), 'utf8'), raw);
  const now = read(dir);
  assert.deepStrictEqual(now.lessons.map(l => l.id), ['Laaaaa1', 'Laaaaa2']);
  assert.deepStrictEqual(now.lessons[0].replaces, []);
  assert.strictEqual(now.approvedSinceCompact, 0);
  assert.ok(logs.some(s => /deleted 3/.test(s)));
  // a later purge never overwrites the first backup
  const again = JSON.parse(raw); again.lessons[1].status = 'rejected';
  fs.writeFileSync(path.join(dir, 'lessons.json'), JSON.stringify(again));
  createLessons(dir);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'lessons.before-purge.json'), 'utf8'), raw);
});

test('no backup when there is nothing to purge, and an empty folder works', () => {
  const dir = tmp();
  const L = createLessons(dir);
  assert.deepStrictEqual(L.snapshot(), []);
  add(L);
  createLessons(dir);
  assert.ok(!fs.existsSync(path.join(dir, 'lessons.before-purge.json')));
});

test('reject and retire delete the lesson and return it', () => {
  const dir = tmp(); const L = createLessons(dir);
  const p = L.propose({ title: 'P', text: 'A proposal to reject.', scope: 'all', source: 'self-review' }).lesson;
  const a = add(L);
  const r = L.decide(p.id, 'reject', 'Team Lead', 'duplicate');
  assert.strictEqual(r.id, p.id);
  assert.strictEqual(L.setStatus(a.id, 'retired', 'manager').id, a.id);
  assert.deepStrictEqual(read(dir).lessons, []);
  assert.strictEqual(L.setStatus(a.id, 'retired', 'manager'), null); // already gone
  assert.strictEqual(L.setStatus(a.id, 'merged', 'manager'), null);  // no longer a status
});

test('the counter reaches COMPACT_EVERY with approvals, not with merges, and resets when sent', () => {
  const dir = tmp(); const L = createLessons(dir);
  const ids = [];
  for (let i = 0; i < COMPACT_EVERY - 1; i++) ids.push(add(L).id);
  assert.strictEqual(L.compactDue(), false);
  const p = L.propose({ title: 'P', text: 'Approved by the lead.', scope: 'all', source: 'self-review' }).lesson;
  L.decide(p.id, 'approve', 'Team Lead');
  assert.strictEqual(L.sinceCompact(), COMPACT_EVERY);
  assert.strictEqual(L.compactDue(), true);
  assert.strictEqual(read(dir).approvedSinceCompact, COMPACT_EVERY); // persisted
  L.compactSent();
  assert.strictEqual(L.compactDue(), false);
  assert.strictEqual(createLessons(dir).sinceCompact(), 0);
  // a merge does not count
  const m = L.propose({ title: 'M', text: 'Merged rule.', scope: 'all', source: 'lead-review', replaces: ids.slice(0, 2) }).lesson;
  L.decide(m.id, 'approve', 'Team Lead');
  assert.strictEqual(L.sinceCompact(), 0);
  // editing an approved lesson does not count
  L.update(ids[3], { text: 'Edited.' });
  assert.strictEqual(L.sinceCompact(), 0);
});

test('the lead can approve a valid merge; the replaced lessons are deleted', () => {
  const dir = tmp(); const L = createLessons(dir);
  const a = add(L, { scope: 'project', folder: PROJ_A }), b = add(L, { scope: 'project', folder: PROJ_A + path.sep });
  const keep = add(L);
  const m = L.propose({ title: 'Merged', text: 'Both rules in one.', scope: 'project', folder: PROJ_A, source: 'lead-review', from: 'Team Lead', replaces: [a.id, b.id] }).lesson;
  assert.strictEqual(m.status, 'proposed');
  assert.match(L.pendingText(), /merge, replaces: /);
  const r = L.decide(m.id, 'approve', 'Team Lead', 'compaction');
  assert.strictEqual(r.status, 'approved');
  const ids = read(dir).lessons.map(l => l.id);
  assert.deepStrictEqual(ids.sort(), [keep.id, m.id].sort());
  const saved = read(dir).lessons.find(l => l.id === m.id);
  assert.deepStrictEqual(saved.replaces, []);
  assert.deepStrictEqual(saved.mergedFrom, [a.title, b.title]);
  assert.strictEqual(saved.decidedBy, 'Team Lead');
});

test('a merge may keep the exact wording of a lesson it replaces', () => {
  const L = createLessons(tmp());
  const a = add(L), b = add(L);
  const r = L.propose({ title: 'M', text: a.text, scope: 'all', source: 'lead-review', replaces: [a.id, b.id] });
  assert.strictEqual(r.duplicate, false);
  L.decide(r.lesson.id, 'approve', 'Team Lead');
  assert.deepStrictEqual(L.snapshot().map(l => l.id), [r.lesson.id]);
});

test('invalid merges are refused with a clear message and change nothing', () => {
  const dir = tmp(); const L = createLessons(dir);
  const a = add(L, { scope: 'project', folder: PROJ_A }), b = add(L, { scope: 'project', folder: PROJ_B });
  const c = add(L), d = add(L);
  const pend = L.propose({ title: 'P', text: 'Still pending.', scope: 'all', source: 'self-review' }).lesson;
  // at proposal time
  assert.throws(() => L.propose({ title: 'M', text: 'Mixed folders.', scope: 'project', folder: PROJ_A, replaces: [a.id, b.id] }), /same scope and folder/);
  assert.throws(() => L.propose({ title: 'M', text: 'Mixed scopes.', scope: 'all', replaces: [c.id, a.id] }), /same scope and folder/);
  assert.throws(() => L.propose({ title: 'M', text: 'Unknown id.', scope: 'all', replaces: [c.id, 'Lnope00'] }), /Lnope00 does not exist/);
  assert.throws(() => L.propose({ title: 'M', text: 'Not approved.', scope: 'all', replaces: [c.id, pend.id] }), /only replace approved/);
  // at approval time: a replaced lesson was retired after the merge was proposed
  const m = L.propose({ title: 'M', text: 'Merge of c and d.', scope: 'all', source: 'lead-review', replaces: [c.id, d.id] }).lesson;
  L.setStatus(d.id, 'retired', 'manager');
  assert.match(L.pendingText(), new RegExp(d.id + ' \\(gone\\)'));
  const before = JSON.stringify(read(dir));
  assert.throws(() => L.decide(m.id, 'approve', 'Team Lead'), new RegExp('can no longer be approved. Lesson ' + d.id + ' does not exist'));
  assert.throws(() => L.setStatus(m.id, 'approved', 'manager'), /can no longer be approved/); // the manager's Keep too
  assert.strictEqual(JSON.stringify(read(dir)), before);
  assert.strictEqual(L.snapshot().find(l => l.id === m.id).status, 'proposed');
  assert.ok(L.snapshot().find(l => l.id === c.id)); // nothing deleted
  // a replaced lesson whose scope was edited after the proposal
  const e = add(L), f = add(L);
  const m2 = L.propose({ title: 'M2', text: 'Merge of e and f.', scope: 'all', source: 'lead-review', replaces: [e.id, f.id] }).lesson;
  L.update(f.id, { scope: 'project', folder: PROJ_B });
  assert.throws(() => L.decide(m2.id, 'approve', 'Team Lead'), /same scope and folder/);
});

test('lessons_read tells the lead the merge rule, without the old "offer the manager" hint', () => {
  const L = createLessons(tmp());
  for (let i = 0; i < 17; i++) add(L);
  const lead = L.readText({ role: 'lead' });
  assert.match(lead, /approve it yourself with lessons_decide/);
  assert.match(lead, /keep every instruction/);
  assert.doesNotMatch(lead, /Offer the manager/);
  assert.doesNotMatch(L.readText({ role: 'worker', cwd: PROJ_A }), /Merging lessons/);
});

// ---- categories (0.12.0) ----
const { CATEGORIES, categoryOf, guessCategory } = require('../src/lessons');
const { system } = require('../src/prompts');

test('category names are matched loosely and unknown ones are refused', () => {
  assert.strictEqual(categoryOf('git'), 'Git');
  assert.strictEqual(categoryOf('Secrets and keys'), 'Secrets & keys');
  assert.strictEqual(categoryOf('secrets'), 'Secrets & keys');
  assert.strictEqual(categoryOf('ON-CHAIN & MONEY'), 'On-chain & money');
  assert.strictEqual(categoryOf('claude hq'), 'Claude HQ');
  assert.strictEqual(categoryOf('Cooking'), null);
  const L = createLessons(tmp());
  assert.throws(() => L.propose({ title: 'x', text: 'Do x.', scope: 'all', category: 'Cooking' }), /Unknown category "Cooking". Use one of: Git, Testing/);
});

test('a lesson keeps the category it was proposed with, or gets a guess marked as such', () => {
  const L = createLessons(tmp());
  const a = L.propose({ title: 'a', text: 'Never force-push a shared branch.', scope: 'all', category: 'git' }).lesson;
  assert.strictEqual(a.category, 'Git'); assert.strictEqual(a.categoryGuessed, false);
  const b = L.propose({ title: 'b', text: 'Never print an API key in a log.', scope: 'all' }).lesson;
  assert.strictEqual(b.category, 'Secrets & keys'); assert.strictEqual(b.categoryGuessed, true);
  const c = L.propose({ title: 'c', text: 'Say hello first.', scope: 'all' }).lesson;
  assert.strictEqual(c.category, 'Other');
  assert.match(L.pendingText(), /all sessions; Secrets & keys, guessed\) Never print/);
});

test('guesses: the specific topic wins over testing words', () => {
  const g = (text) => guessCategory({ text });
  assert.strictEqual(g('Before a Netlify deploy, check each zip.'), 'Deploy');
  assert.strictEqual(g('Once a branch is pushed to an open PR, add commits on top.'), 'Git');
  assert.strictEqual(g('Pass paths with forward slashes: a backslash path through Git Bash is dropped.'), 'Windows & shell');
  assert.strictEqual(g('Before writing that a site blocks bots in a PR, test each site.'), 'Browser');
  assert.strictEqual(g('In a hidden HQ_DEV window, take every screenshot twice.'), 'Claude HQ');
  assert.strictEqual(g('Before funding a market, check its source.'), 'On-chain & money');
  assert.strictEqual(g('Test texts that merely mention the word (a market about Cloudflare).'), 'Testing');
  assert.strictEqual(g('Read token use from usage entries.'), 'Other');
});

test('system prompts group lessons by category: project first, then all sessions, no reasons', () => {
  const L = createLessons(tmp());
  const mk = (text, category, scope = 'all', folder) => L.propose({ title: text, text, scope, folder, category, why: 'WHY-' + text, approved: true }).lesson;
  mk('All testing one.', 'Testing'); mk('All git one.', 'Git'); mk('All other one.', 'Other');
  mk('Proj HQ one.', 'Claude HQ', 'project', PROJ_A); mk('Proj git one.', 'Git', 'project', PROJ_A);
  mk('Other project.', 'Git', 'project', PROJ_B);
  const p = L.promptText({ cwd: PROJ_A });
  assert.strictEqual(p, [
    `For project ${PROJ_A}:`, 'Git:', '- Proj git one.', 'Claude HQ:', '- Proj HQ one.',
    'For all sessions:', 'Git:', '- All git one.', 'Testing:', '- All testing one.', 'Other:', '- All other one.',
  ].join('\n'));
  assert.doesNotMatch(p, /WHY-|Other project/);
  const s = system({ role: 'worker' }, { roots: [] }, p);
  assert.match(s, /Playbook: the approved lessons from past work as of when this conversation began\. Follow them\. The list is current for the task you begin with\. .*so call hq lessons_read at the start of each later task/);
  assert.ok(s.endsWith('- All other one.'));
  // lessons_read: the same headings, with ids
  assert.match(L.readText({ role: 'worker', cwd: PROJ_A }), /For project .*:\nGit:\n- \[L[0-9a-f]{6}\] Proj git one\.\nClaude HQ:/);
  // the lead's own prompt tells it about lessons_update
  assert.match(system({ role: 'lead' }, { roots: ['D:\\Code'] }, ''), /fix it with lessons_update/);
});

test('lessons_update (relabel): category and scope change, id/text/approver kept, change recorded', () => {
  const L = createLessons(tmp());
  const l = L.propose({ title: 'T', text: 'Run the tests before reporting done.', scope: 'all', why: 'W', source: 'self-review', from: 'w1' }).lesson;
  assert.throws(() => L.relabel(l.id, { category: 'Git' }, 'Team Lead'), /is proposed, not approved/);
  L.setStatus(l.id, 'approved', 'manager');
  const before = JSON.parse(JSON.stringify(L.snapshot().find(x => x.id === l.id)));
  let r = L.relabel(l.id, { category: 'Git' }, 'Team Lead');
  assert.strictEqual(r.change, 'category Testing → Git');
  assert.strictEqual(r.lesson.categoryGuessed, false);
  r = L.relabel(l.id, { scope: 'project', folder: PROJ_A }, 'Team Lead');
  assert.match(r.change, /^scope all sessions → only project /);
  r = L.relabel(l.id, { scope: 'all', category: 'testing' }, 'Team Lead');
  assert.match(r.change, /category Git → Testing; scope only project .* → all sessions/);
  const now = L.snapshot().find(x => x.id === l.id);
  for (const k of ['id', 'text', 'title', 'why', 'source', 'from', 'decidedBy', 'decidedAt', 'createdAt']) assert.deepStrictEqual(now[k], before[k], k);
  assert.deepStrictEqual(now.history.map(h => h.by), ['Team Lead', 'Team Lead', 'Team Lead']);
  // saved to disk
  const dir = tmp(); const L2 = createLessons(dir);
  const m = L2.propose({ title: 'x', text: 'X rule.', scope: 'all', approved: true }).lesson;
  L2.relabel(m.id, { category: 'Deploy' }, 'Team Lead');
  assert.strictEqual(read(dir).lessons[0].category, 'Deploy');
  // nothing to change, unknown ids, bad input
  assert.strictEqual(L.relabel(l.id, { category: 'Testing' }, 'Team Lead').change, '');
  assert.throws(() => L.relabel('Lnope00', { category: 'Git' }, 'Team Lead'), /No lesson has id/);
  assert.throws(() => L.relabel(l.id, {}, 'Team Lead'), /Nothing to change/);
  assert.throws(() => L.relabel(l.id, { category: 'Food' }, 'Team Lead'), /Unknown category/);
  assert.throws(() => L.relabel(l.id, { scope: 'project' }, 'Team Lead'), /needs a folder/);
  assert.throws(() => L.relabel(l.id, { folder: PROJ_A }, 'Team Lead'), /together with folder/);
  // the same text already exists in the target scope
  L.propose({ title: 'dup', text: 'Run the tests before reporting done.', scope: 'project', folder: PROJ_B, approved: true });
  assert.throws(() => L.relabel(l.id, { scope: 'project', folder: PROJ_B }, 'Team Lead'), /already says the same/);
  // the manager's Edit records its changes too
  L.update(l.id, { category: 'Other' });
  assert.deepStrictEqual(L.snapshot().find(x => x.id === l.id).history.slice(-1)[0].by, 'manager');
});

test('lessons_update is a lead-only tool in main.js (workers never get it)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const leadT = src.slice(src.indexOf('const LEAD_T = {'), src.indexOf('function toolsFor(tab)'));
  const workerT = src.slice(src.indexOf('const T = {'), src.indexOf('const LEAD_T = {'));
  assert.match(leadT, /\n  lessons_update: \{/);
  assert.doesNotMatch(workerT, /lessons_update/);
  assert.match(src, /function toolsFor\(tab\) \{\n  const all = \{ \.\.\.T, \.\.\.\(tab\.role === 'lead' \? LEAD_T : \{\}\) \};/);
  assert.match(src, /case 'lessons_update': \{\n      if \(!lead\) break;/);
});

test('migration: every lesson gets a category once, with a backup, and nothing else changes', () => {
  const dir = tmp();
  const old = { lessons: [
    { id: 'La00001', text: 'Never rebase a branch with an open PR.', scope: 'all', status: 'approved', title: 'No rebase' },
    { id: 'La00002', text: 'In HQ_DEV, shoot twice.', scope: 'project', folder: PROJ_A, status: 'approved' },
    { id: 'La00003', text: 'Waiting one about a wallet.', scope: 'all', status: 'proposed' },
    { id: 'La00004', text: 'Already sorted.', scope: 'all', status: 'approved', category: 'Deploy' },
  ], approvedSinceCompact: 3, checkSince: 1 };
  const raw = JSON.stringify(old, null, 2);
  fs.writeFileSync(path.join(dir, 'lessons.json'), raw);
  createLessons(dir);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'lessons.before-categories.json'), 'utf8'), raw);
  const now = read(dir);
  assert.deepStrictEqual(now.lessons.map(l => [l.id, l.category, !!l.categoryGuessed]),
    [['La00001', 'Git', true], ['La00002', 'Claude HQ', true], ['La00003', 'On-chain & money', true], ['La00004', 'Deploy', false]]);
  for (const [i, l] of now.lessons.entries()) {
    const { category, categoryGuessed, ...rest } = l;
    const { category: c0, ...was } = old.lessons[i];
    assert.deepStrictEqual(rest, was);
  }
  assert.strictEqual(now.approvedSinceCompact, 3);
  // a second start changes nothing
  const again = fs.readFileSync(path.join(dir, 'lessons.json'), 'utf8');
  createLessons(dir);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'lessons.json'), 'utf8'), again);
});

// run with HQ_REAL_LESSONS=<a COPY of the manager's lessons.json> (never the real file: the copy is changed)
test('migration on a copy of the real lessons.json', { skip: !process.env.HQ_REAL_LESSONS }, () => {
  const dir = tmp();
  fs.copyFileSync(process.env.HQ_REAL_LESSONS, path.join(dir, 'lessons.json'));
  const before = JSON.parse(fs.readFileSync(path.join(dir, 'lessons.json'), 'utf8'));
  const L = createLessons(dir);
  const now = read(dir);
  assert.strictEqual(now.lessons.length, before.lessons.length);
  for (const l of now.lessons) {
    assert.ok(CATEGORIES.includes(l.category), l.id);
    const b = before.lessons.find(x => x.id === l.id);
    assert.strictEqual(l.text, b.text); assert.strictEqual(l.status, b.status); assert.strictEqual(l.scope, b.scope);
  }
  // every approved lesson that applies to a session is in its prompt, in full or by its title, under a category heading
  const cwd = 'D:\\Code\\claude-hq';
  const c = L.compose({ cwd }), p = c.text;
  const want = now.lessons.filter(l => l.status === 'approved' && (l.scope === 'all' || (l.folder && path.resolve(l.folder).toLowerCase() === cwd.toLowerCase())));
  // (the same text can be both a project and an all-sessions lesson: then it is listed once per scope)
  for (const l of want) {
    if (c.held[l.id]) assert.strictEqual(p.split('\n').filter(s => s === '- ' + l.text).length, want.filter(x => x.text === l.text && c.held[x.id]).length, l.id);
    else assert.ok(p.includes(`- [${l.id}] `), l.id);
  }
  for (const l of want) if (l.scope !== 'all' || ['Secrets & keys', 'On-chain & money', 'Deploy', 'Git'].includes(l.category)) assert.ok(c.held[l.id], 'in full: ' + l.category + ' ' + l.id);
  if (process.env.HQ_SHOW) console.log('prompt', p.length, 'in full', c.full, 'by title', c.left);
  const heads = p.split('\n').filter(s => !s.startsWith('- ')).map(h => h.replace(/ \((?:\d+ more, )?by title only\):$/, ':')).filter(h => !/^\d+ of these \d+ lessons/.test(h));
  for (const h of heads) assert.ok(/^For (project .*|all sessions):$/.test(h) || CATEGORIES.includes(h.slice(0, -1)), h);
  if (process.env.HQ_SHOW) console.log(now.lessons.map(l => `${l.category.padEnd(17)} ${l.status === 'approved' ? '' : '(' + l.status + ') '}${l.scope === 'all' ? 'all' : path.basename(l.folder)} ${l.id} ${l.title || ''}`).join('\n'));
});

// ---------------------------------------------------------------- what a system prompt holds, and lessons_read (0.23.0)
// a Playbook as big as a real one: far more on testing than fits
function big() {
  const L = createLessons(tmp());
  const mk = (category, k, len, scope = 'all', folder) => L.propose({ title: `${category} title ${k}`, text: `${category} rule ${k} ${'x'.repeat(len)}.`, scope, folder, category, approved: true }).lesson;
  for (let k = 0; k < 75; k++) mk('Testing', k, 350);
  for (let k = 0; k < 7; k++) { mk('Git', k, 380); mk('Windows & shell', k, 420); }
  for (let k = 0; k < 24; k++) mk('On-chain & money', k, 320);
  for (let k = 0; k < 5; k++) { mk('Deploy', k, 390); mk('Secrets & keys', k, 420); }
  mk('Browser', 0, 200);
  for (let k = 0; k < 6; k++) mk('Testing', 'own ' + k, 400, 'project', PROJ_A);
  mk('Testing', 'other', 50, 'project', PROJ_B);
  return L;
}
const W = () => ({ role: 'worker', cwd: PROJ_A, sessionId: 's1' });

test('a system prompt: own project, money, keys, deploys and git in full; every other lesson by its title', () => {
  const L = big(), c = L.compose(W()), mine = L.snapshot().filter((l) => l.scope === 'all' || l.folder === PROJ_A);
  for (const l of mine) {
    const full = c.text.includes('\n- ' + l.text), title = c.text.includes(`\n- [${l.id}] ${l.title}`);
    assert.ok(full !== title, `${l.title}: in full ${full}, by title ${title}`);
    assert.strictEqual(c.held[l.id], full ? mark(l) : undefined);
    if (l.scope === 'project' || /^(Secrets|On-chain|Deploy|Git)/.test(l.category)) assert.ok(full, l.title);
  }
  assert.ok(c.text.length <= PROMPT_CAP, String(c.text.length));
  assert.doesNotMatch(c.text, /older ones|Testing rule other/);
  // what it says is missing is what is missing
  const m = /(\d+) of these (\d+) lessons stand above in full\. The other (\d+) \((.*?)\)/.exec(c.text);
  assert.deepStrictEqual(m.slice(1, 4).map(Number), [Object.keys(c.held).length, mine.length, mine.length - Object.keys(c.held).length]);
  assert.match(m[4], /75 on Testing/);
  // with little room even the money lessons do not all fit: then they are there by title, never left out
  const small = L.compose(W(), 9000);
  for (const l of mine) assert.ok(small.text.includes('- ' + l.text) || small.text.includes(`- [${l.id}] `), l.title);
  assert.match(small.text, /On-chain & money \((\d+ more, )?by title only\):/);
});

test('the Team Lead has every project in its prompt, in full or by title', () => {
  const L = big(), c = L.compose({ role: 'lead', cwd: 'D:\\x' });
  for (const l of L.snapshot()) assert.ok(c.text.includes('- ' + l.text) || c.text.includes(`- [${l.id}] ${l.title}`), l.title);
  assert.ok(c.text.length <= PROMPT_CAP);
});

test('lessons_read gives only what the instructions do not hold in full, and nothing is lost', () => {
  const L = big(), tab = W();
  assert.strictEqual(memory.had(tab), null);
  assert.ok(L.read(tab, {}, memory.had(tab)).given.length === L.snapshot().length - 1, 'nothing known: every lesson');
  const c = L.compose(tab); memory.begins(tab, c.held);
  const mine = () => L.snapshot().filter((l) => l.scope === 'all' || l.folder === PROJ_A);
  const go = (a = {}) => { const r = L.read(tab, a, memory.had(tab)); memory.wasRead(tab, r.given, mark); return r; };
  let r = go();
  assert.deepStrictEqual(new Set([...r.given.map((l) => l.id), ...Object.keys(c.held)]), new Set(mine().map((l) => l.id)), 'both together: all of them');
  assert.ok(r.given.every((l) => !c.held[l.id]), 'none twice');
  assert.match(r.text, new RegExp(`Not repeated here: ${c.full} more stand in full in your instructions`));
  assert.match(go().text, /Nothing new\./);
  // approved since, and edited since: both come in full
  const fresh = L.propose({ title: 'New', text: 'A new rule.', category: 'Other', scope: 'all', approved: true }).lesson;
  const edited = mine().find((l) => l.category === 'Deploy'); L.update(edited.id, { text: 'Deploy rule, changed.' });
  assert.deepStrictEqual(new Set(go().given.map((l) => l.id)), new Set([fresh.id, edited.id]));
  // the ids and the heading that the prompt's own words name; all of them on request
  const id = /- \[(L[0-9a-f]{6})\] Testing title 3$/m.exec(c.text)[1];
  assert.ok(go({ ids: [`[${id}]`] }).text.includes('Testing rule 3 '));
  assert.match(go({ ids: ['L000000'] }).text, /No approved lesson for you has the id l000000/);
  assert.strictEqual(go({ category: 'testing' }).given.filter((l) => l.scope === 'all').length, 75);
  assert.strictEqual(go({ all: true }).given.length, mine().length);
  // a compacted conversation has lost what the tool gave, not its instructions
  memory.hook(tab, {}, { hook_event_name: 'SessionStart', source: 'compact' });
  assert.ok(go().given.length >= 75);
  // another conversation in the same tab (/clear): nothing is taken for known
  tab.sessionId = 's2';
  assert.strictEqual(L.read(tab, {}, memory.had(tab)).given.length, mine().length);
});

test('a lesson that is too long: the refusal says how long it is', () => {
  const L = createLessons(tmp());
  assert.throws(() => L.propose({ text: 'y'.repeat(TEXT_MAX + 25), scope: 'all' }), /too long: 625 characters, 25 more than the 600 allowed/);
  assert.ok(L.propose({ text: 'y'.repeat(TEXT_MAX), scope: 'all' }).lesson);
});
