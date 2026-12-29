// Tests for src/key-runs.js and its use in keys_run: the same command never runs twice at a time, and the result of a
// call that was cut off is kept, still without any key value. Only made-up values. Run: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createKeys } = require('../src/keys');
const { createKeyRuns, KEEP_MS, KEEP_MAX, LOST_MS } = require('../src/key-runs');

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
const got = { onSent: (fn) => fn(() => true) };   // a call whose answer arrived
const idOf = (s) => (/\bR[0-9a-f]{6}\b/.exec(s) || [])[0];
// a command that adds one line to count.txt each time it really runs, then prints the key
// (no ping here: test/keys.test.js counts those while this runs)
const CMD = (sec) => `echo x>>count.txt& node -e "setTimeout(()=>console.log('v='+process.env.HQ_TEST_KEY),${sec * 1000})"`;
const count = (dir) => { try { return fs.readFileSync(path.join(dir, 'count.txt'), 'utf8').trim().split(/\s+/).length; } catch { return 0; } };
const inFile = (data) => JSON.parse(fs.readFileSync(path.join(data, 'key-runs.json'), 'utf8')).runs;
async function setup(projects) {
  const dir = tmp(), data = tmp(), logs = [];
  const start = () => createKeys(data, (...a) => logs.push(a.join(' ')), fakeStorage, { arrivedMs: 50 }); // again = HQ restarted
  const K = start();
  await K.set({ name: 'HQ_TEST_KEY', value: FAKE, projects });
  return { dir, data, logs, K, start, a: { id: 'aaaa0001', name: 'One', cwd: dir }, b: { id: 'bbbb0002', name: 'Two', cwd: dir } };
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
  const [kept, ...more] = inFile(data); // not seen yet: that it ran and when it ended is written down, not what it printed
  assert.ok(kept.id === id && kept.endedAt > kept.at && !more.length && !JSON.stringify(kept).includes('[KEY:'), JSON.stringify(kept));
  assert.ok(!logs.join('\n').includes(FAKE));
  // cut off, never read: sending it again gives the kept result and runs nothing
  const again = await K.run(a, args, got);
  assert.match(again, /^NOT RUN AGAIN/);
  assert.ok(again.includes('v=[KEY:HQ_TEST_KEY]') && !again.includes(FAKE));
  assert.strictEqual(count(dir), 1);
  await sleep(120); assert.deepStrictEqual(inFile(data), [], 'seen: nothing left to remember');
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

test('a command that was running when HQ stopped: refused while its process is there, then each session is told once', async () => {
  const dir = tmp(), file = path.join(dir, 'key-runs.json');
  const o = { command: 'node pay.mjs', cwd: 'D:\\x', names: ['K'], tabId: 'aaaa0001', by: 'One' };
  let t = 1_000_000, there = true;
  const open = (o2) => createKeyRuns({ file, now: () => t, arrivedMs: 1, ...o2 });
  const one = open();
  one.started(one.begin(o).run, { cmd: 'node pay.mjs', pid: 4242 });
  t += 60_000;
  const two = open({ alive: (p) => p === 4242 && there });
  for (let i = 0; i < 2; i++) { const r = two.begin(o); assert.deepStrictEqual([r.why, r.still], ['lost', true]); }
  there = false;
  const b = { ...o, tabId: 'bbbb0002' };
  for (let i = 0; i < 2; i++) { const r = two.begin(b); assert.deepStrictEqual([r.why, r.still], ['lost', false], 'as long as the answer has not gone out'); }
  two.told(two.begin(b).run, 'bbbb0002');
  assert.strictEqual(two.begin(o).why, 'lost', 'the session that started it is told too');
  two.told(two.begin(o).run, 'aaaa0001', () => false); // its Claude ended right after: it may not have it
  await sleep(30);
  // who was told outlives another restart
  const three = open({ alive: () => false });
  assert.strictEqual(three.begin(o).why, 'lost');
  assert.ok(!three.begin(b).why, 'told once: it may run now');
  // a process number is soon another program's: after 15 minutes it says nothing; days later it is still known, not for ever
  const file2 = path.join(dir, 'other.json'), x = createKeyRuns({ file: file2, now: () => t });
  x.started(x.begin(o).run, { cmd: 'node pay.mjs', pid: 4242 });
  for (const [ms, why] of [[25 * 3600_000, 'lost'], [6 * 24 * 3600_000, 'lost'], [LOST_MS, undefined]]) assert.strictEqual(createKeyRuns({ file: file2, now: () => t + ms, alive: () => false }).begin(o).why, why);
  assert.strictEqual(createKeyRuns({ file: file2, now: () => t + 16 * 60_000, alive: () => true }).begin(o).still, false);
});

test('results are kept for hours, but not without end; unseen ones go last, running ones never', () => {
  let t = 0;
  const X = createKeyRuns({ now: () => ++t });
  const add = (c, seen) => { const { run } = X.begin({ command: c, cwd: 'D:\\x', names: ['K'], tabId: 'a', by: 'One' }); if (seen !== null) { X.end(run, 'out ' + c); run.delivered = seen; } return run; };
  const runs = add('long', null), unseen = add('unseen', false);
  for (let i = 0; i < KEEP_MAX + 20; i++) add('c' + i, true);
  assert.ok(X.all().length <= KEEP_MAX + 1);
  assert.ok(X.byId(runs.id) && X.byId(unseen.id));
  t += KEEP_MS + 1;
  assert.deepStrictEqual(X.all().map((r) => r.id), [unseen.id, runs.id], 'the results are gone, not that an unseen one ran');
  assert.deepStrictEqual([X.byId(unseen.id).text, X.byId(unseen.id).lost], ['', true]);
  // hundreds of unseen ones: their results go first, that they ran stays
  for (let i = 0; i < 100; i++) add('u' + i, false);
  X.all(); assert.strictEqual(X.begin({ command: 'u3', cwd: 'D:\\x', names: ['K'], tabId: 'a', by: 'One' }).why, 'lost');
});

test('a command that ended unseen is known after a restart of HQ: the session that started it and others are told once each', { skip: !win, timeout: 60000 }, async () => {
  const { dir, start, K, a, b, data } = await setup(), args = { keys: ['HQ_TEST_KEY'], command: CMD(0) };
  await K.run(a, args, cut);
  assert.strictEqual(count(dir), 1);
  const K2 = start(), id = inFile(data)[0].id;
  const list = await K2.result(a, {}, got), one = await K2.result(a, { id }, got);
  assert.match(list, /ended .* UTC, result lost: check what it did/);
  assert.match(one, /ran: started .* ended .* by an earlier call of yours\. Nobody has seen its result, and it is lost: Claude HQ was restarted since\. .*Check that first/);
  // a warning whose call was cut off does not count
  for (let i = 0; i < 2; i++) assert.match(await K2.run(a, args, cut), /^NOT STARTED: this same command already ran \(R\w+\), started .* by an earlier call of yours, ended .*Check that first/);
  assert.match(await K2.run(b, args, got), /^NOT STARTED: .* by session "One", ended/);
  assert.match(await K2.run(a, args, got), /^NOT STARTED/, 'session Two was told, session One was not');
  assert.strictEqual(count(dir), 1, 'it ran once so far');
  await sleep(120);
  assert.match(await start().run(a, args, got), /^Exit code 0/, 'told: it may run now, also after one more restart');
  assert.strictEqual(count(dir), 2);
});

test('another session\'s command whose result nobody has seen: told once, with where to read it', { skip: !win, timeout: 60000 }, async () => {
  const { dir, K, a, b } = await setup(), args = { keys: ['HQ_TEST_KEY'], command: CMD(0) };
  await K.run(a, args, cut);
  assert.match(await K.run(b, args, cut), /^NOT STARTED/);
  const w = await K.run(b, args, got);
  assert.match(w, /^NOT STARTED: this same command already ran .* by session "One", ended .* nobody has seen its result/);
  const read = await K.result(b, { id: /keys_result \(id "(\w+)"\)/.exec(w)[1] }, got); // the id from its own words
  assert.ok(read.includes('v=[KEY:HQ_TEST_KEY]') && !read.includes(FAKE));
  assert.strictEqual(count(dir), 1);
  assert.match(await K.run(b, args, got), /^Exit code 0/); assert.strictEqual(count(dir), 2);
  assert.match(await K.run(a, args, got), /^NOT RUN AGAIN/, 'the one that started it still gets its result first');
  assert.match(await K.run(b, args, got), /^Exit code 0/, 'seen by its own session: nothing more to tell');
  const c = { id: 'cccc0003', name: 'Three', cwd: dir };
  assert.match(await K.run(c, args, got), /^Exit code 0/);
});

test('a result that went out to a Claude that ended right after counts as not seen', async () => {
  const X = createKeyRuns({ arrivedMs: 20 }), o = { command: 'x', cwd: 'D:\\x', names: ['K'], tabId: 'a', by: 'One' };
  const { run } = X.begin(o); X.end(run, 'out');
  X.delivered(run, () => false); assert.strictEqual(run.delivered, true); await sleep(50);
  assert.strictEqual(X.begin(o).why, 'kept');
  X.delivered(run, () => true); await sleep(50); assert.ok(!X.begin(o).why);
});

test('keys_result never sounds as if a command had not run', async () => {
  const { K, a } = await setup();
  assert.match(await K.result(a, {}, got), /does not mean that a command never ran.*check what it did/);
  await assert.rejects(K.result(a, { id: 'R000000' }, got), /does not mean that a command never ran/);
});

test('a command stopped in the middle of printing a value shows no part of it, on either stream', { skip: !win, timeout: 60000 }, async () => {
  const { dir, K, a } = await setup();
  const go = async (js) => { fs.writeFileSync(path.join(dir, 'p.js'), js + ';setInterval(()=>{},999)'); return (await K.run(a, { keys: ['HQ_TEST_KEY'], command: 'node p.js', timeout_seconds: 2 }, got)).split('---\n')[1]; };
  const k = 'const k=process.env.HQ_TEST_KEY;';
  assert.strictEqual(await go(k + 'process.stdout.write("v="+k.slice(0,20))'), 'v=[KEY:HQ_TEST_KEY?]');
  assert.strictEqual(await go(k + 'process.stdout.write("v="+k.slice(0,20));setTimeout(()=>process.stderr.write(" warning"),300)'), 'v=[KEY:HQ_TEST_KEY?] warning');
  assert.strictEqual(await go(k + 'process.stdout.write(k.slice(0,12));setTimeout(()=>process.stderr.write(k.slice(12)+" end"),300)'), '[KEY:HQ_TEST_KEY] end', 'half on each: hidden whole');
  assert.strictEqual(await go(k + 'process.stdout.write("x".repeat(3e6)+Buffer.from(k).toString("base64").slice(0,24))').then((s) => s.slice(-22)), 'xx[KEY:HQ_TEST_KEY?]'.padStart(22, 'x'));
  assert.strictEqual(await go(k + 'process.stdout.write("all of it "+k+" done")'), 'all of it [KEY:HQ_TEST_KEY] done');
});
test('the text of a command that is kept hides the value of every stored key, not only of those it uses', { skip: !win, timeout: 60000 }, async () => {
  const { data, K, a, b } = await setup(), OTHER = 'other-SECRET-value-9876543210';
  await K.set({ name: 'HQ_OTHER_KEY', value: OTHER }); await K.set({ name: 'HQ_FAR_KEY', value: 'far-key-0001', projects: ['D:\\elsewhere'] });
  const files = () => fs.readdirSync(data).map((f) => fs.readFileSync(path.join(data, f), 'utf8')).join('\n');
  const clean = (what) => assert.ok(!files().includes(OTHER) && !files().includes(Buffer.from(OTHER).toString('base64')), what);
  await K.run(a, { keys: ['HQ_TEST_KEY'], command: `echo ok ${OTHER} ${Buffer.from(OTHER).toString('base64')}` }, cut); clean('it ran');
  assert.match(inFile(data)[0].cmd, /^echo ok \[KEY:HQ_OTHER_KEY\] \[KEY:HQ_OTHER_KEY\]/);
  const list = await K.result(b, {}, got); assert.ok(list.includes('[KEY:HQ_OTHER_KEY]') && !list.includes(OTHER), 'another session lists it');
  await assert.rejects(K.run(a, { keys: ['HQ_FAR_KEY'], command: `node x ${OTHER}` }, got), /Not allowed here/); clean('not allowed here');
  await assert.rejects(K.run(a, { keys: ['HQ_TEST_KEY'], command: `echo %HQ_TEST_KEY% && set ${OTHER}` }, got)); clean('refused');
  assert.strictEqual(K.meta().find((k) => k.name === 'HQ_OTHER_KEY').lastUsed, null, 'and that is no use of it');
});
test('a run is settled for further sessions once somebody who knew of it saw a later result, or read its own', async () => {
  const file = path.join(tmp(), 'key-runs.json'), o = { command: 'node pay.mjs', cwd: 'D:\\x', names: ['K'], tabId: 'a', by: 'One' }, by = (tabId) => ({ ...o, tabId });
  const open = () => createKeyRuns({ file, arrivedMs: 1, alive: () => false });
  const run = (X, w) => { const r = X.begin(w).run; X.started(r, { cmd: 'node pay.mjs', pid: 0 }); X.end(r, 'out'); return r; };
  const x = open(), first = run(x, o); // ended, its session's call was cut off
  const y = open(); // HQ restarted: the result is lost
  assert.strictEqual(y.begin(o).why, 'lost'); y.told(y.begin(o).run, 'a');
  const second = run(y, o);
  assert.strictEqual(y.begin(by('b')).why, 'unseen', 'nobody saw either of them yet');
  y.delivered(second, () => false); await sleep(20);
  assert.strictEqual(y.begin(by('b')).why, 'unseen', 'its Claude ended right after: it may not have it');
  y.delivered(second); y.save();
  assert.ok(!JSON.parse(fs.readFileSync(file, 'utf8')).runs.some((r) => r.settled), 'not in the file before it counts');
  await sleep(20);
  for (const z of [y, open()]) { const b = z.begin(by('b')); assert.ok(!b.why, 'also after another restart'); z.drop(b.run); }
  void first;
  // a session whose result is lost and that was not told itself still is
  const x2 = open(); const q = { ...o, command: 'other' }, lost = run(x2, q); void lost;
  const z = open(); z.told(z.begin({ ...q, tabId: 'b' }).run, 'b'); z.delivered(run(z, { ...q, tabId: 'b' })); await sleep(20);
  assert.strictEqual(z.begin(q).why, 'lost', 'its own session'); assert.ok(!z.begin({ ...q, tabId: 'c' }).why);
});
test('a result that another session read is not "seen by nobody" for a third one; its own session still gets it', { skip: !win, timeout: 60000 }, async () => {
  const { dir, K, a, b } = await setup(), args = { keys: ['HQ_TEST_KEY'], command: CMD(0) }, c = { id: 'cccc0003', name: 'Three', cwd: dir };
  await K.run(a, args, cut);
  const id = idOf(await K.run(b, args, got));
  assert.match(await K.run(c, args, cut), /^NOT STARTED/, 'told of, but not read yet');
  await K.result(b, { id }, got);
  assert.match(await K.run(c, args, cut), /^Exit code 0/);
  assert.strictEqual(count(dir), 2);
});
test('where a stopped command breaks off, "https" stays: only what goes on into the address is hidden', () => {
  const { makeRedactor } = require('../src/keys'), url = 'https://rpc.example/v2/k7secret0123456789', R = makeRedactor([{ name: 'RPC', value: url }]);
  const cut = (s) => R.redact(s, [s.length]).text;
  for (const s of ['Fetching http', 'Fetching https', 'Fetching HTTPS', 'Fetching https:', 'Fetching https://', 'to https%3A%2F%2F']) { assert.strictEqual(cut(s), s); assert.strictEqual(R.cutEdge(s, true).text, s); }
  for (const s of ['https://r', url.slice(0, 30), url.slice(0, -1), encodeURIComponent(url).slice(0, 15), 'k7secr', Buffer.from(url).toString('base64').slice(0, 12)]) { assert.strictEqual(cut('at ' + s), 'at [KEY:RPC?]', s); assert.strictEqual(R.cutEdge('at ' + s, true).text, 'at [KEY:RPC?]', s); }
  assert.strictEqual(R.redact('at ' + url).text, 'at [KEY:RPC]');
  assert.strictEqual(makeRedactor([{ name: 'P', value: 'https://rpc.example/https-secret-0123456' }]).redact('v https-s', [9]).text, 'v [KEY:P?]', 'a secret part of the address that begins like it');
  assert.strictEqual(makeRedactor([{ name: 'K', value: 'https-like-secret' }]).redact('v https', [7]).text, 'v [KEY:K?]', 'no address: hidden as before');
});
test('a result that only just went out stays in the file until its Claude is seen still running', async () => {
  const file = path.join(tmp(), 'key-runs.json'), X = createKeyRuns({ file, arrivedMs: 60 }), o = { command: 'x', cwd: 'D:\\x', names: ['K'], tabId: 'a', by: 'One' };
  const { run } = X.begin(o); X.started(run, { cmd: 'x', pid: 0 }); X.end(run, 'out'); X.delivered(run); X.save();
  const inIt = () => JSON.parse(fs.readFileSync(file, 'utf8')).runs.length;
  assert.strictEqual(inIt(), 1, 'HQ killed now: the next start still knows of it'); await sleep(120); assert.strictEqual(inIt(), 0);
});
test('told about the newest run of a command: every earlier one is told with it', () => {
  const X = createKeyRuns(), o = { command: 'x', cwd: 'D:\\x', names: ['K'], tabId: 'a', by: 'One' }, b = { ...o, tabId: 'b' };
  const once = () => { const r = X.begin(o).run; X.end(r, 'out'); return r; };
  const first = once(); X.delivered(first); const second = once(); first.delivered = false; // both unseen: the first one's Claude ended right after
  const w = X.begin(b); assert.strictEqual(w.run, second); X.told(w.run, 'b');
  assert.ok(!X.begin(b).why, 'one warning, not one for each');
});
