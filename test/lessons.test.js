// Tests for src/lessons.js with made-up lessons in a temp folder. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLessons, COMPACT_EVERY } = require('../src/lessons');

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
