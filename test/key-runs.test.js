// Tests for src/key-runs.js and its use in keys_run: the same command never runs twice at a time, and the result of a
// call that was cut off is kept, still without any key value. Only made-up values. Run: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createKeys } = require('../src/keys');
const { createKeyRuns, KEEP_MS, KEEP_MAX } = require('../src/key-runs');

const FAKE = 'fake-SECRET-value-0123456789';
const win = process.platform === 'win32';
const fakeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('enc:' + s, 'utf8'),
  decryptString: (b) => Buffer.from(b).toString('utf8').slice(4),
};
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hq-runs-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cut = { onSent: () => {} };                 // a call that was cut off: its answer never goes out
const got = { onSent: (fn) => fn() };             // a call whose answer arrived
const idOf = (s) => (/\bR[0-9a-f]{6}\b/.exec(s) || [])[0];
// a command that adds one line to count.txt each time it really runs, then prints the key
// (no ping here: test/keys.test.js counts those while this runs)
const CMD = (sec) => `echo x>>count.txt& node -e "setTimeout(()=>console.log('v='+process.env.HQ_TEST_KEY),${sec * 1000})"`;
const count = (dir) => { try { return fs.readFileSync(path.join(dir, 'count.txt'), 'utf8').trim().split(/\s+/).length; } catch { return 0; } };
async function setup(projects) {
  const dir = tmp(), data = tmp(), logs = [];
  const K = createKeys(data, (...a) => logs.push(a.join(' ')), fakeStorage);
  await K.set({ name: 'HQ_TEST_KEY', value: FAKE, projects });
  return { dir, data, logs, K, a: { id: 'aaaa0001', name: 'One', cwd: dir }, b: { id: 'bbbb0002', name: 'Two', cwd: dir } };
}

test('a command that is still running is not started again, by the same session or another; the result can be read', { skip: !win, timeout: 60000 }, async () => {
  const { dir, K, a, b, data, logs } = await setup();
  const args = { keys: ['HQ_TEST_KEY'], command: CMD(4) };
  const first = K.run(a, args, cut);
  const twice = await K.run(a, args, got); // at once: before the first has even started its process
  assert.match(twice, /^NOT STARTED AGAIN/);
  const id = idOf(twice);
  await sleep(1500);
  const other = await K.run(b, { keys: ['hq_test_key'], command: '  ' + CMD(4) + ' ', cwd: dir.toUpperCase(), shell: 'powershell' }, got);
  assert.match(other, /^NOT STARTED AGAIN/);
  assert.ok(other.includes(id) && other.includes('by session "One"'), other);
  assert.match(await K.result(a, { id }, got), /still running/);
  // the file of what runs now: no value, no output
  const file = fs.readFileSync(path.join(data, 'key-runs.json'), 'utf8');
  assert.ok(file.includes(id) && !file.includes(FAKE));
  // the message's own words, used as they stand
  const m = /keys_result \(id "(\w+)"; wait_seconds: (\d+)/.exec(twice);
  const res = await K.result(a, { id: m[1], wait_seconds: Number(m[2]) }, cut);
  assert.ok(res.includes('v=[KEY:HQ_TEST_KEY]') && !res.includes(FAKE), res);
  await first;
  assert.strictEqual(count(dir), 1, 'it ran once');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(data, 'key-runs.json'), 'utf8')).running, []);
  assert.ok(!logs.join('\n').includes(FAKE));
  // cut off, never read: sending it again gives the kept result and runs nothing
  const again = await K.run(a, args, got);
  assert.match(again, /^NOT RUN AGAIN/);
  assert.ok(again.includes('v=[KEY:HQ_TEST_KEY]') && !again.includes(FAKE));
  assert.strictEqual(count(dir), 1);
  // now it has been seen: the next one is a new run
  assert.match(await K.run(a, { keys: ['HQ_TEST_KEY'], command: CMD(4), timeout_seconds: 20 }, got), /^Exit code 0/);
  assert.strictEqual(count(dir), 2);
});

test('a result that arrived is not replayed; other keys or another folder are another command', { skip: !win, timeout: 60000 }, async () => {
  const { dir, K, a } = await setup();
  await K.set({ name: 'HQ_TEST_KEY2', value: FAKE + 'b' });
  const command = 'echo x>>count.txt';
  for (let i = 1; i <= 2; i++) { assert.match(await K.run(a, { keys: ['HQ_TEST_KEY'], command }, got), /^Exit code 0/); assert.strictEqual(count(dir), i); }
  fs.mkdirSync(path.join(dir, 'sub'));
  const slow = CMD(3);
  const all = await Promise.all([
    K.run(a, { keys: ['HQ_TEST_KEY'], command: slow }, got),
    K.run(a, { keys: ['HQ_TEST_KEY', 'HQ_TEST_KEY2'], command: slow }, got),
    K.run(a, { keys: ['HQ_TEST_KEY'], command: slow, cwd: 'sub' }, got)]);
  for (const r of all) assert.match(r, /^Exit code 0/);
});

test('only a session that could run the command itself can read its result', { skip: !win, timeout: 60000 }, async () => {
  const { dir, K, a } = await setup();
  await K.run(a, { keys: ['HQ_TEST_KEY'], command: 'echo hello from it' }, cut);
  const id = idOf(await K.result(a, {}, got));
  assert.match(await K.result(a, { id }, got), /hello from it/);
  const outside = { id: 'cccc0003', name: 'Out', cwd: tmp() }, parent = { id: 'dddd0004', name: 'Up', cwd: path.dirname(dir) };
  await assert.rejects(K.result(outside, { id }, got), /No command/);
  assert.match(await K.result(outside, {}, got), /^No keys_run command/);
  assert.match(await K.result(parent, { id }, got), /hello from it/);
  // the key is limited to a project now: a session of another folder may not use it, so it may not read this either
  await K.set({ name: 'HQ_TEST_KEY', oldName: 'HQ_TEST_KEY', projects: [dir] });
  await assert.rejects(K.result(parent, { id }, got), /No command/);
});

test('a refused command leaves nothing behind, and is refused again', { skip: !win }, async () => {
  const { K, a, data } = await setup();
  for (let i = 0; i < 2; i++) await assert.rejects(K.run(a, { keys: ['HQ_TEST_KEY'], command: 'echo %HQ_TEST_KEY%' }, got), /would only print/);
  assert.match(await K.result(a, {}, got), /^No keys_run command/);
  assert.ok(!fs.existsSync(path.join(data, 'key-runs.json')));
});

test('a command that was running when HQ stopped: refused while its process is there, then told once', () => {
  const dir = tmp(), file = path.join(dir, 'key-runs.json');
  const o = { command: 'node pay.mjs', cwd: 'D:\\x', names: ['K'], tabId: 'aaaa0001', by: 'One' };
  let t = 1_000_000, there = true;
  const one = createKeyRuns({ file, now: () => t });
  one.started(one.begin(o).run, { cmd: 'node pay.mjs', pid: 4242 });
  t += 60_000;
  const two = createKeyRuns({ file, now: () => t, alive: (p) => p === 4242 && there });
  for (let i = 0; i < 2; i++) { const r = two.begin(o); assert.deepStrictEqual([r.why, r.still], ['lost', true]); }
  there = false;
  let r = two.begin({ ...o, tabId: 'bbbb0002' });
  assert.deepStrictEqual([r.why, r.still], ['lost', false]);
  r = two.begin(o);
  assert.ok(r.run && !r.why, 'told once: it may run now');
  // a process number is soon another program's: after 15 minutes it says nothing, and a day later all is forgotten
  const file2 = path.join(dir, 'other.json'), x = createKeyRuns({ file: file2, now: () => t });
  x.started(x.begin(o).run, { cmd: 'node pay.mjs', pid: 4242 });
  assert.ok(!createKeyRuns({ file: file2, now: () => t + 25 * 3600_000 }).begin(o).why);
  assert.strictEqual(createKeyRuns({ file: file2, now: () => t + 16 * 60_000, alive: () => true }).begin(o).still, false);
});

test('results are kept for hours, but not without end; unseen ones go last, running ones never', () => {
  let t = 0;
  const X = createKeyRuns({ now: () => ++t });
  const add = (c, seen) => { const { run } = X.begin({ command: c, cwd: 'D:\\x', names: ['K'], tabId: 'a', by: 'One' }); if (seen !== null) { X.end(run, 'out ' + c); run.delivered = seen; } return run; };
  const runs = add('long', null), unseen = add('unseen', false);
  for (let i = 0; i < KEEP_MAX + 20; i++) add('c' + i, true);
  assert.ok(X.all().length <= KEEP_MAX);
  assert.ok(X.byId(runs.id) && X.byId(unseen.id));
  t += KEEP_MS + 1;
  assert.deepStrictEqual(X.all().map((r) => r.id), [runs.id]);
});
