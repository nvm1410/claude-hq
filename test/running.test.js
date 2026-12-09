// Tests for src/running.js with made-up pieces in a temp folder. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRunning } = require('../src/running');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hq-running-'));
const S = { requireReason: true, defaultProject: 'D:\\Example' }; // what a session's call passes

test('two differently named pieces at the same place both stay (the review\'s case)', () => {
  const R = createRunning(tmp());
  const a = R.upsert({ name: 'Price bot', where: 'example VPS 203.0.113.7', reason: 'set up' }, 'w1', S);
  assert.ok(a.created);
  // the same place under another name is refused, with a way out
  assert.throws(() => R.upsert({ name: 'Alert bot', where: 'example VPS 203.0.113.7', reason: 'set up' }, 'w1', S),
    (e) => /Another piece already runs at this place/.test(e.message) && e.message.includes(a.piece.id) && /make where say what tells them apart/.test(e.message));
  // ...and works once where tells them apart
  const b = R.upsert({ name: 'Alert bot', where: 'example VPS 203.0.113.7, service alert-bot', reason: 'set up' }, 'w1', S);
  assert.ok(b.created);
  const names = R.snapshot().map((p) => p.name).sort();
  assert.deepStrictEqual(names, ['Alert bot', 'Price bot']);
  assert.strictEqual(R.byId(a.piece.id).name, 'Price bot', 'the first piece was not renamed');
});

test('the same place without a name updates that piece; with the same name too', () => {
  const R = createRunning(tmp());
  const a = R.upsert({ name: 'Nightly job', where: 'task scheduler: NightlyJob', schedule: 'daily 01:00', reason: 'set up' }, 'w', S).piece;
  const u = R.upsert({ where: 'task scheduler: NightlyJob', schedule: 'daily 02:00', reason: 'moved' }, 'w', S);
  assert.strictEqual(u.piece.id, a.id); assert.ok(!u.created);
  assert.strictEqual(R.byId(a.id).schedule, 'daily 02:00');
  const v = R.upsert({ name: 'nightly JOB', status: 'paused', reason: 'asked' }, 'w', S);
  assert.strictEqual(v.piece.id, a.id); assert.strictEqual(R.byId(a.id).status, 'paused');
  assert.strictEqual(R.snapshot().length, 1);
});

test('ended pieces are matched by name only when a status is given', () => {
  const R = createRunning(tmp());
  const old = R.upsert({ name: 'Sync bot', where: 'example host, sync-bot', reason: 'set up' }, 'w', S).piece;
  R.upsert({ id: old.id, status: 'cancelled', reason: 'retired' }, 'w', S);
  // re-created without a status: a new running piece, the cancelled one stays as it was
  const neu = R.upsert({ name: 'Sync bot', where: 'example host, sync-bot v2', reason: 'set up again' }, 'w', S);
  assert.ok(neu.created); assert.notStrictEqual(neu.piece.id, old.id);
  assert.strictEqual(neu.piece.status, 'running');
  assert.strictEqual(R.byId(old.id).status, 'cancelled');
  // the same place as the cancelled one, no status: not matched either (and so a new piece)
  const again = R.upsert({ name: 'Other bot', where: 'example host, sync-bot', reason: 'set up' }, 'w', S);
  assert.ok(again.created);
  // with a status, an ended piece is found by name (bringing it back) when it is the only one of that name
  const R2 = createRunning(tmp());
  const p = R2.upsert({ name: 'Cron A', reason: 'set up' }, 'w', S).piece;
  R2.upsert({ id: p.id, status: 'stopped', reason: 'paused for now' }, 'w', S);
  const back = R2.upsert({ name: 'Cron A', status: 'running', reason: 'resumed' }, 'w', S);
  assert.strictEqual(back.piece.id, p.id); assert.strictEqual(R2.byId(p.id).status, 'running');
});

test('ambiguous names or places are refused and list the ids', () => {
  const R = createRunning(tmp());
  const a = R.upsert({ name: 'Bot', where: 'host one', reason: 'x' }, 'w', S).piece;
  const b = R.upsert({ name: 'Bot', where: 'host two' }, 'manager', { create: true }).piece; // the manager's Add form
  assert.throws(() => R.upsert({ name: 'Bot', status: 'paused', reason: 'x' }, 'w', S), (e) => e.message.includes(a.id) && e.message.includes(b.id));
  R.upsert({ name: 'Job 1', where: 'shared host 1234' }, 'manager', { create: true });
  R.upsert({ name: 'Job 2', where: 'shared host 1234' }, 'manager', { create: true });
  assert.throws(() => R.upsert({ where: 'shared host 1234', notes: 'x' }, 'w', S), /2 pieces run at this place/);
});

test('the manager\'s Add form always adds; an id always updates that piece', () => {
  const R = createRunning(tmp());
  const a = R.upsert({ name: 'Bot', where: 'example place 1' }, 'manager', { create: true }).piece;
  const b = R.upsert({ name: 'Bot', where: 'example place 1' }, 'manager', { create: true }).piece;
  assert.notStrictEqual(a.id, b.id);
  R.upsert({ id: a.id, name: 'Bot renamed' }, 'manager');
  assert.strictEqual(R.byId(a.id).name, 'Bot renamed');
  assert.throws(() => R.upsert({ id: 'Rnope00', name: 'x' }, 'w', S), /No running piece has id/);
});

test('control characters never reach the register', () => {
  const R = createRunning(tmp());
  const p = R.upsert({ name: 'Bot\u001b[201~ evil\u0007', where: 'host\u009b1;2H', notes: 'a\r\nb\u0000', reason: 'set up' }, 'w', S).piece;
  assert.strictEqual(p.name, 'Bot[201~ evil');
  assert.strictEqual(p.where, 'host1;2H');
  assert.strictEqual(p.notes, 'a\nb');
});

test('a damaged running.json is kept aside once and replaced, without a re-seed', () => {
  const dir = tmp();
  const seed = path.join(dir, 'seed.json');
  fs.writeFileSync(seed, JSON.stringify({ pieces: [{ name: 'Seed piece' }] }));
  fs.writeFileSync(path.join(dir, 'running.json'), '{ "pieces": [ broken');
  const logs = [];
  const R = createRunning(dir, (...a) => logs.push(a.join(' ')), seed);
  assert.strictEqual(R.snapshot().length, 0, 'no seed after damage');
  const bad = fs.readdirSync(dir).filter((f) => f.startsWith('running.json.bad-'));
  assert.strictEqual(bad.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, bad[0]), 'utf8'), '{ "pieces": [ broken');
  assert.ok(logs.some((l) => /damaged/.test(l)));
  // the next start reads the fresh file: no second copy
  createRunning(dir, () => {}, seed);
  assert.strictEqual(fs.readdirSync(dir).filter((f) => f.startsWith('running.json.bad-')).length, 1);
});

test('the wrong shape counts as damaged too; a missing file imports the seed once', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'running.json'), '[1,2,3]');
  createRunning(dir);
  assert.strictEqual(fs.readdirSync(dir).filter((f) => f.startsWith('running.json.bad-')).length, 1);
  const dir2 = tmp();
  const seed = path.join(dir2, 'seed.json');
  fs.writeFileSync(seed, JSON.stringify({ pieces: [{ name: 'Seed piece', status: 'running' }] }));
  assert.strictEqual(createRunning(dir2, () => {}, seed).snapshot().length, 1);
  assert.strictEqual(createRunning(dir2, () => {}, seed).snapshot().length, 1, 'not imported again');
});
