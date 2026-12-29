// Push messages for reminders (src/reminder-push.js) against a stand-in for ntfy.sh (test/helpers/fake-ntfy.js), with a clock the
// test moves: what the phone would show, with the PC off, the network down, an answer that never came.
process.env.TZ = 'Europe/Paris';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createReminders } = require('../src/reminders');
const { createPush, serverFor, message, fit, DAY_MAX, AHEAD } = require('../src/reminder-push');
const { fakeNtfy } = require('./helpers/fake-ntfy');
const D = require('../src/reminder-dates');

const HOUR = 36e5, dirs = [], open = [];
test.after(async () => { for (const f of open) await f.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
async function world(day = '2026-12-29', time = '14:00', { on = true, ...o } = {}) {
  const w = { t: D.at(day, time), logs: [], dir: fs.mkdtempSync(path.join(os.tmpdir(), 'hq-push-')) }; dirs.push(w.dir);
  w.ntfy = await fakeNtfy({ now: () => w.t }); open.push(w.ntfy);
  const log = (...a) => w.logs.push(a.join(' '));
  w.start = () => {
    w.r = createReminders(w.dir, log, { now: () => w.t });
    w.p = createPush(w.dir, { server: w.ntfy.url, reminders: w.r, log, now: () => w.t, wait: async () => {}, encrypt: async (s) => 'enc:' + Buffer.from(s).toString('base64'), decrypt: async (s) => Buffer.from(s.slice(4), 'base64').toString(), ...o });
  };
  w.stop = () => { w.p.stop(); };
  w.go = (d, tm) => { w.t = D.at(d, tm); w.ntfy.deliver(); };
  // the PC is on: a look and a sync every 20 s
  w.run = async (d, tm) => { const end = D.at(d, tm); while (w.t < end) { w.t = Math.min(end, w.t + 20_000); w.ntfy.deliver(); w.r.look(); await w.p.sync(); } };
  w.sync = async () => { w.r.look(); await w.p.sync(); };
  w.rang = () => w.ntfy.rang.map((m) => m.title + ' | ' + m.message);
  w.waits = () => [...w.ntfy.waiting.values()].sort((a, b) => a.time - b.time).map((m) => `${D.localDay(m.time * 1000).slice(5)} ${D.localTime(m.time * 1000)} ${m.message}`);
  w.start(); if (on) { await w.p.setOn(true); await w.p.sync(); }
  return w;
}
const once = (text, date, time = '09:00') => ({ text, date, time });

test('off until it is switched on: nothing is sent', async () => {
  const w = await world('2026-12-30', '08:00', { on: false }); w.r.add(once('a', '2026-12-30'), 'm'); await w.run('2026-12-30', '09:05');
  assert.strictEqual(w.ntfy.requests.length, 0); assert.strictEqual(w.p.snapshot().on, false); assert.ok(!fs.existsSync(path.join(w.dir, 'reminder-push.json')));
  await assert.rejects(w.p.test(), /Switch it on/); await assert.rejects(w.p.address(), /Switch it on/);
  await w.p.setOn(true); await w.run('2026-12-30', '10:00'); assert.deepStrictEqual(w.rang(), [], 'what was due before the switch does not ring');
});
test('switched on after HQ looked many times while it was off: it works at once', async () => {
  const w = await world('2026-12-29', '14:00', { on: false }); w.r.add(once('a', '2026-12-30'), 'm'); for (let i = 0; i < 3; i++) await w.sync(); await w.p.setOn(true); await w.sync();
  assert.deepStrictEqual(w.waits(), ['12-30 09:00 a']); await w.p.setOn(false); await w.sync(); await w.sync(); await w.p.setOn(true); await w.sync(); assert.strictEqual(w.ntfy.waiting.size, 1);
});
const texts = (w) => w.ntfy.rang.map((m) => m.message), says = (w) => { const s = w.p.snapshot(); return [s.stray, s.soon, !!s.problem]; };
test('a text changed without internet: the section says that the old one may ring, until it is over; the new one still comes, once', async () => {
  const w = await world('2026-12-30', '08:00'); const r = w.r.add(once('OLD', '2026-12-30'), 'm'); w.r.add(once('other', '2026-12-30', '12:00'), 'm'); await w.sync(); assert.deepStrictEqual(says(w), [0, false, false]);
  w.ntfy.mode = 'down'; w.r.update(r.id, { text: 'NEW' }); assert.strictEqual(w.p.snapshot().stray, 1, 'at once, before the first try'); await w.sync(); assert.deepStrictEqual(says(w), [1, false, true]); assert.strictEqual(w.p.snapshot().ahead, 1);
  w.stop(); w.start(); assert.strictEqual(w.p.snapshot().stray, 1, 'also after a restart');
  await w.run('2026-12-30', '08:59'); assert.strictEqual(w.p.snapshot().stray, 1); await w.run('2026-12-30', '09:01'); assert.deepStrictEqual(texts(w), ['OLD']); assert.strictEqual(w.p.snapshot().stray, 0, 'it rang: over');
  w.ntfy.mode = ''; await w.run('2026-12-30', '12:30'); assert.deepStrictEqual(texts(w), ['OLD', 'NEW', 'other']); assert.strictEqual(w.p.snapshot().problem, null);
});
test('a text changed without internet that comes back in time: only the new one rings', async () => {
  const w = await world('2026-12-30', '08:00'); const r = w.r.add(once('OLD', '2026-12-30'), 'm'); await w.sync(); w.ntfy.mode = 'down'; w.r.update(r.id, { text: 'NEW' }); await w.run('2026-12-30', '08:30'); w.ntfy.mode = ''; await w.run('2026-12-30', '09:05'); assert.deepStrictEqual(texts(w), ['NEW']);
});
test('a wrong one that rings soon does not wait for the next try, and is not asked for all the time either', async () => {
  const w = await world('2026-12-30', '08:00'); const r = w.r.add(once('OLD', '2026-12-30'), 'm'); await w.sync(); w.go('2026-12-30', '08:52'); w.ntfy.mode = 'refuse'; w.r.update(r.id, { text: 'NEW' }); await w.sync(); // a pause of 15 minutes
  w.t = D.at('2026-12-30', '08:58'); const n = w.ntfy.requests.length; await w.sync(); assert.strictEqual(w.ntfy.requests.length, n, 'two minutes before: the pause holds');
  w.t += 40_000; for (let i = 0; i < 5; i++) await w.sync(); assert.strictEqual(w.ntfy.requests.length, n + 1); w.t += 10_000; await w.sync(); assert.strictEqual(w.ntfy.requests.length, n + 1);
  w.ntfy.mode = ''; await w.run('2026-12-30', '09:05'); assert.deepStrictEqual(texts(w), ['NEW']);
});
test('without internet a wrong one is not asked for in a flood', async () => {
  const w = await world('2026-12-30', '08:00'); const r = w.r.add(once('OLD', '2026-12-30'), 'm'); await w.sync(); const n = w.ntfy.requests.length; w.ntfy.mode = 'refuse'; w.r.update(r.id, { text: 'NEW' }); await w.run('2026-12-30', '09:00'); assert.ok(w.ntfy.requests.length - n <= 12, String(w.ntfy.requests.length - n));
});
test('changed and saved, then HQ closed before it could say so: the new text comes after the start', async () => {
  const w = await world('2026-12-30', '08:58'); const r = w.r.add(once('OLD', '2026-12-30'), 'm'); await w.sync(); w.r.update(r.id, { text: 'NEW' }); w.stop(); w.go('2026-12-30', '09:30'); w.start(); await w.run('2026-12-30', '09:31'); assert.deepStrictEqual(texts(w), ['OLD', 'NEW']);
});
test('"only that a reminder is due", chosen without internet: said as long as a text may still ring', async () => {
  const w = await world('2026-12-30', '08:00'); w.r.add(once('SECRET', '2026-12-30'), 'm'); await w.sync(); w.ntfy.mode = 'down'; w.p.setMode('short'); await w.sync(); assert.deepStrictEqual(says(w), [1, false, true]);
  await w.run('2026-12-30', '08:30'); assert.strictEqual(w.p.snapshot().stray, 1); w.ntfy.mode = ''; await w.run('2026-12-30', '09:01'); assert.deepStrictEqual(texts(w), ['A reminder is due.']); assert.strictEqual(w.p.snapshot().stray, 0);
});
test('changed in the last 15 seconds: the old one is taken back, and the right one comes when it is due', async () => {
  const at12 = async (...l) => { const w = await world('2026-12-30', '08:00'); w.ids = l.map((x) => w.r.add(x, 'm').id); await w.sync(); w.t = D.at('2026-12-30', '09:00') - 12_000; w.r.look(); return w; };
  const go = async (w) => { await w.sync(); await w.run('2026-12-30', '09:02'); return texts(w); };
  let w = await at12(once('OLD', '2026-12-30')); w.r.update(w.ids[0], { text: 'NEW' }); assert.deepStrictEqual(says(w), [1, true, false], 'said also without a failure'); assert.deepStrictEqual(await go(w), ['NEW']);
  w = await at12(once('a', '2026-12-30'), once('b', '2026-12-30')); w.r.remove(w.ids[0]); assert.deepStrictEqual(await go(w), ['b']);
  w = await at12(once('SECRET', '2026-12-30')); w.p.setMode('short'); assert.deepStrictEqual(await go(w), ['A reminder is due.']);
  w = await at12({ text: 'skipped', repeat: 'daily', time: '09:00' }); w.r.skip(w.ids[0], '2026-12-30'); assert.deepStrictEqual(await go(w), []);
  w = await at12({ text: 'back', repeat: 'daily', time: '09:00' }); w.r.skip(w.ids[0], '2026-12-30'); await w.sync(); w.r.unskip(w.ids[0], '2026-12-30'); assert.deepStrictEqual(await go(w), ['back']);
  w = await at12(once('a', '2026-12-30')); w.r.add(once('added', '2026-12-30'), 'm'); assert.deepStrictEqual(says(w)[0], 0, 'nothing wrong about the first'); assert.deepStrictEqual(await go(w), ['a', 'added']); assert.strictEqual(new Set(w.ntfy.rang.map((m) => m.sequence_id)).size, 2, 'the second does not replace the first on the phone');
});
test('random changes and a random network: nothing old rings unsaid, and every text that is due arrives in the end', async (t) => {
  t.mock.method(fs, 'fsyncSync', () => {}); let olds = 0, rings = 0;
  for (let seed = 1; seed <= 30; seed++) {
    let x = seed * 7919; const rnd = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const w = await world('2026-12-30', '08:00'), ids = []; let v = 0; for (let i = 0; i < 4; i++) ids.push(w.r.add(once(`r${i} v0`, '2026-12-30', `09:0${rnd(4)}`), 'm').id); await w.sync();
    const good = new Set(); let seen = 0; // the reminders that rang with the text they had at that moment
    const mark = () => { const all = w.ntfy.rang.slice(seen).map((m) => m.message).join('\n') + '\n'; seen = w.ntfy.rang.length; for (const r of w.r.snapshot().items) if (all.includes(r.text + '\n') || all.includes(r.text + ' (')) good.add(r.id); };
    const texts0 = () => new Set(w.r.snapshot().items.map((r) => r.text));
    while (w.t < D.at('2026-12-30', '09:06')) {
      w.t += 1000 * (3 + rnd(w.t < D.at('2026-12-30', '08:55') ? 200 : 12));
      const now = texts0(), stray = w.p.snapshot().stray, n = w.ntfy.rang.length, bad = () => w.ntfy.rang.slice(n).filter((m) => m.message.split('\n').some((l) => !now.has(l.replace(/^- /, '').replace(/ \(09:0\d\)$/, ''))));
      w.ntfy.deliver(); rings += w.ntfy.rang.length - n;
      if (bad().length) { olds++; assert.ok(w.said || stray, `seed ${seed}: ${bad().map((m) => m.message)}`); }
      mark(); w.r.look(); if (!rnd(3)) w.ntfy.mode = ['', '', '', 'down', 'lost', 'refuse', 'error'][rnd(7)];
      if (!rnd(3)) { const id = ids[rnd(4)], r = w.r.byId(id); if (r) { if (rnd(5)) w.r.update(id, { text: r.text.replace(/v\d+/, 'v' + ++v) }); else w.r.remove(id); } }
      if (rnd(4)) { await w.sync(); mark(); }
      if (!rnd(12)) { w.stop(); w.start(); }
      w.said = w.p.snapshot().stray > 0;
    }
    w.ntfy.mode = ''; const n = w.ntfy.rang.length; await w.run('2026-12-30', '10:00'); mark();
    for (const d of w.r.dues()) assert.ok(good.has(d.id), `seed ${seed}: ${d.text} never rang as it was`);
    assert.ok(w.ntfy.rang.length - n <= 4, 'no flood'); assert.deepStrictEqual([w.p.snapshot().stray, w.p.snapshot().problem], [0, null]); w.stop();
  }
  assert.ok(rings > 20 && olds > 3, `${rings} rang, ${olds} old ones`); // else this test proves nothing
});
test('put off again, 12 seconds before it comes: the new time counts', async () => {
  const w = await world('2026-12-30', '08:59'); const r = w.r.add(once('a', '2026-12-30'), 'm'); await w.run('2026-12-30', '09:01'); w.r.later(r.id, 'hour'); await w.sync(); w.t = D.at('2026-12-30', '10:01') - 12_000; w.r.update(r.id, { date: '2026-12-31', time: '08:00' }); await w.sync(); await w.run('2026-12-30', '10:30');
  assert.strictEqual(w.ntfy.rang.length, 1); assert.deepStrictEqual(w.waits(), ['12-31 08:00 a']);
});
test('taken back without an answer, then wanted again: it is handed over again', async () => {
  const w = await world('2026-12-30', '08:00'); const r = w.r.add({ text: 'a', repeat: 'daily', time: '09:00' }, 'm'); await w.sync(); w.ntfy.mode = 'lost'; w.r.skip(r.id, '2026-12-30'); await w.sync(); w.r.unskip(r.id, '2026-12-30'); w.ntfy.mode = '';
  await w.run('2026-12-30', '09:01'); assert.deepStrictEqual(texts(w), ['a']);
});
test('more than are handed over at once: one that was handed over before and changed is put right all the same', async () => {
  const w = await world(); const r = w.r.add(once('OLD', '2026-12-31', '20:00'), 'm'); await w.sync(); for (let i = 0; i < 25; i++) w.r.add(once('n' + i, '2026-12-30', `${String(8 + Math.floor(i / 6)).padStart(2, '0')}:${i % 6}0`), 'm'); await w.sync();
  w.r.update(r.id, { text: 'NEW' }); await w.sync(); assert.ok(w.waits().includes('12-31 20:00 NEW')); assert.ok(!w.waits().some((x) => /OLD/.test(x)));
});
test('a message is written down before it is sent, and before it is taken back', async () => {
  const seen = [], w = await world('2026-12-29', '14:00', { fetch: async (u, o) => { seen.push([o.method, ...Object.values(JSON.parse(fs.readFileSync(path.join(w0.dir, 'reminder-push.json'), 'utf8')).sent).map((v) => [v.there, v.may.length])]); return fetch(u, o); } , on: false }), w0 = w;
  await w.p.setOn(true); const r = w.r.add(once('a', '2026-12-30'), 'm'); await w.sync(); w.r.remove(r.id); await w.sync(); assert.deepStrictEqual(seen, [['POST', [false, 1]], ['DELETE', [false, 1]]]);
});
test('a new secret name is refused as long as a message waits at the old one', async () => {
  const w = await world(); w.r.add(once('a', '2026-12-30'), 'm'); await w.sync(); w.ntfy.mode = 'down'; await w.p.setOn(false); await w.p.sync(); assert.throws(() => w.p.forget(), /taken back/); w.ntfy.mode = ''; w.t += HOUR; await w.p.sync(); w.p.forget(); assert.strictEqual(w.p.snapshot().hasAddress, false);
});
test('a settings file that can not be read just now is never written over; a full disk: saved again by itself', async (t) => {
  const w = await world('2026-12-30', '08:58'); w.r.add(once('a', '2026-12-30'), 'm'); w.stop(); const f = path.join(w.dir, 'reminder-push.json'), before = fs.readFileSync(f, 'utf8'), read = fs.readFileSync;
  const m = t.mock.method(fs, 'readFileSync', (p, ...a) => { if (String(p) === f) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return read(p, ...a); }); w.start(); m.mock.restore(); w.p.setMode('short'); await w.sync(); assert.strictEqual(fs.readFileSync(f, 'utf8'), before); w.stop();
  w.start(); await w.sync(); const open = fs.openSync, full = t.mock.method(fs, 'openSync', (p, ...a) => { if (/reminder-push/.test(p)) throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); return open(p, ...a); });
  await w.run('2026-12-30', '09:01'); full.mock.restore(); await w.run('2026-12-30', '09:02'); const told = JSON.parse(fs.readFileSync(f, 'utf8')).told; assert.strictEqual(Object.keys(told).length, 1); w.stop(); w.start(); await w.run('2026-12-30', '09:05'); assert.strictEqual(w.ntfy.rang.length, 1);
});
test('one request at a time, a pause between them, and each with an end; the last seconds are not handed over', async () => {
  const seen = [], w = await world('2026-12-29', '14:00', { wait: async (ms) => { seen.push('wait ' + ms); }, fetch: async (u, o) => { seen.push(o.signal instanceof AbortSignal ? 'ask' : 'ask without an end'); const r = await fetch(u, o); seen.push('answer'); return r; } });
  for (const h of ['10', '11', '12']) w.r.add(once(h, '2026-12-30', h + ':00'), 'm'); await w.sync();
  assert.deepStrictEqual(seen, ['ask', 'answer', 'wait 1200', 'ask', 'answer', 'wait 1200', 'ask', 'answer']);
  w.r.add(once('soon', '2026-12-29', '14:01'), 'm'); w.t += 52_000; seen.length = 0; await w.sync(); assert.deepStrictEqual(seen, [], 'ntfy takes nothing under 10 seconds');
  w.t += 8_000; await w.sync(); assert.deepStrictEqual(w.rang(), ['Reminder, 14:01 | soon']);
});
test('the phone rings on time while the PC is off, and HQ sends nothing a second time after the start', async () => {
  const w = await world(); w.r.add(once('report', '2026-12-30'), 'm'); w.r.add({ text: 'inbox', repeat: 'daily', time: '08:30' }, 'm'); await w.sync();
  assert.deepStrictEqual(w.waits(), ['12-30 08:30 inbox', '12-30 09:00 report', '12-31 08:30 inbox', '01-01 08:30 inbox']); assert.strictEqual(w.p.snapshot().ahead, 4);
  w.stop(); w.go('2026-12-31', '12:00');
  assert.deepStrictEqual(w.rang(), ['Reminder, 08:30 | inbox', 'Reminder, 09:00 | report', 'Reminder, 08:30 | inbox']);
  w.start(); await w.run('2026-12-31', '12:10'); assert.strictEqual(w.ntfy.rang.length, 3); assert.strictEqual(w.r.snapshot().due, 2);
});
test('several due in one minute ring once', async () => {
  const w = await world(); for (const t of ['a', 'b', 'c']) w.r.add(once(t, '2026-12-30'), 'm'); await w.run('2026-12-30', '09:10');
  assert.deepStrictEqual(w.rang(), ['3 reminders, 09:00 | - a\n- b\n- c']);
});
test('what changed does not ring: removed, skipped, moved, put off, another text, switched off', async () => {
  const w = await world(); const a = w.r.add(once('a', '2026-12-30'), 'm'), b = w.r.add({ text: 'b', repeat: 'daily', time: '10:00' }, 'm'), c = w.r.add(once('c', '2026-12-30', '11:00'), 'm'), d = w.r.add(once('d', '2026-12-30', '12:00'), 'm'); await w.sync();
  w.r.remove(a.id); w.r.skip(b.id, '2026-12-30'); w.r.update(c.id, { time: '11:30' }); w.r.update(d.id, { text: 'D' }); await w.sync();
  assert.deepStrictEqual(w.waits().slice(0, 3), ['12-30 11:30 c', '12-30 12:00 D', '12-31 10:00 b']);
  await w.run('2026-12-30', '12:01'); assert.deepStrictEqual(w.rang(), ['Reminder, 11:30 | c', 'Reminder, 12:00 | D']);
  w.r.later(c.id, 'hour'); await w.sync(); assert.strictEqual(w.waits()[0], '12-30 13:01 c');
  await w.p.setOn(false); await w.p.sync(); assert.deepStrictEqual(w.waits(), []); assert.strictEqual(w.p.snapshot().stray, 0);
});
test('no network: cancelled as soon as it is back; the section says that the phone may still ring', async () => {
  const w = await world(); const a = w.r.add(once('a', '2026-12-30'), 'm'); await w.sync();
  w.ntfy.mode = 'down'; w.r.remove(a.id); await w.sync();
  let s = w.p.snapshot(); assert.strictEqual(s.stray, 1); assert.match(s.problem.text, /no connection/); assert.strictEqual(w.logs.filter((l) => /not sent/.test(l)).length, 1);
  await w.run('2026-12-29', '15:00'); assert.strictEqual(w.logs.filter((l) => /not sent/.test(l)).length, 1, 'said once'); assert.ok(w.ntfy.requests.length < 20, 'pauses: ' + w.ntfy.requests.length);
  w.ntfy.mode = ''; await w.run('2026-12-29', '15:20'); s = w.p.snapshot(); assert.deepStrictEqual([s.stray, s.problem], [0, null]); assert.deepStrictEqual(w.waits(), []);
});
test('no network when it is due: it rings when the network is back, once, and the list never waited for it', async () => {
  const w = await world('2026-12-30', '08:50'); w.ntfy.mode = 'down'; w.r.add(once('a', '2026-12-30'), 'm'); await w.run('2026-12-30', '09:01'); assert.strictEqual(w.r.snapshot().due, 1);
  await w.run('2026-12-30', '09:30'); w.ntfy.mode = ''; await w.run('2026-12-30', '12:00'); assert.deepStrictEqual(w.rang(), ['Reminder, was due 09:00 | a']);
  w.ntfy.mode = 'down'; const b = w.r.add(once('b', '2026-12-30', '12:05'), 'm'); await w.run('2026-12-30', '12:10'); w.r.finish(b.id); w.ntfy.mode = ''; await w.run('2026-12-30', '13:00');
  assert.strictEqual(w.ntfy.rang.length, 1, 'ticked before the network came back: no push any more');
});
test('an answer that never came: sent again under the same number, and it rings once', async () => {
  for (const mode of ['lost', 'login', 'error', 'refuse']) {
    const w = await world('2026-12-30', '08:00'); w.ntfy.mode = mode; w.r.add(once('a', '2026-12-30'), 'm'); await w.sync(); assert.ok(w.p.snapshot().problem, mode); assert.strictEqual(w.p.snapshot().ahead, 0);
    w.stop(); w.start(); w.ntfy.mode = ''; await w.run('2026-12-30', '09:05'); assert.deepStrictEqual(w.rang(), ['Reminder, 09:00 | a'], mode);
  }
});
test('an answer that never came and then no network until after the due time: the second one replaces the first on the phone', async () => {
  const w = await world('2026-12-30', '08:50'); w.ntfy.mode = 'lost'; w.r.add(once('a', '2026-12-30'), 'm'); await w.sync(); w.ntfy.mode = 'down'; await w.run('2026-12-30', '09:05'); w.ntfy.mode = ''; await w.run('2026-12-30', '10:00');
  assert.strictEqual(new Set(w.ntfy.rang.map((m) => m.sequence_id)).size, 1);
});
test('a request that hangs ends, and holds nothing up', async () => {
  const w = await world('2026-12-30', '08:00', { fetch: (u, o) => fetch(u, { ...o, signal: AbortSignal.timeout(150) }) }); w.ntfy.mode = 'hang'; w.r.add(once('a', '2026-12-30'), 'm');
  const t0 = Date.now(), p = w.p.sync(); w.r.look(); w.r.add(once('b', '2026-12-31'), 'm'); await p; assert.ok(Date.now() - t0 < 3000); assert.match(w.p.snapshot().problem.text, /did not answer/);
});
test('PC off, and those were never handed over: one message for all of them', async () => {
  const w = await world('2026-12-30', '08:00'); w.ntfy.mode = 'down'; w.r.add(once('a', '2026-12-30'), 'm'); w.r.add(once('b', '2026-12-31', '10:00'), 'm'); w.r.add({ text: 'c', repeat: 'daily', time: '08:30' }, 'm'); await w.sync();
  w.stop(); w.ntfy.mode = ''; w.go('2027-01-01', '08:00'); w.start(); await w.run('2027-01-01', '08:10');
  assert.deepStrictEqual(w.rang(), ['3 reminders came due | - a (Wed 30 Dec, 09:00)\n- c (Thu 31 Dec, 08:30)\n- b (Thu 31 Dec, 10:00)']);
});
test('off for weeks: after three days nothing lies there; one message for what came after', async () => {
  const w = await world(); w.r.add({ text: 'x', repeat: 'daily', time: '09:00' }, 'm'); await w.sync(); w.stop(); w.go('2027-01-20', '12:00'); assert.strictEqual(w.ntfy.rang.length, 3); w.start(); await w.run('2027-01-20', '12:10'); assert.deepStrictEqual(w.rang().slice(3), ['Reminder, was due 09:00 | x']);
});
test('made less than ten seconds before it is due: it still rings', async () => {
  const w = await world('2026-12-30', '08:59'); w.t += 52_000; w.r.add(once('a', '2026-12-30'), 'm'); await w.run('2026-12-30', '09:02'); assert.deepStrictEqual(w.rang(), ['Reminder, 09:00 | a']);
});
test('a clock change and a journey: the ones that wait move with the PC\'s clock', async () => {
  const w = await world('2027-03-27', '12:00'); w.r.add({ text: 'x', repeat: 'daily', time: '09:00' }, 'm'); await w.sync(); assert.deepStrictEqual(w.waits(), ['03-28 09:00 x', '03-29 09:00 x', '03-30 09:00 x']);
  process.env.TZ = 'Asia/Ho_Chi_Minh'; await w.sync(); const l = w.waits(); process.env.TZ = 'Europe/Paris'; assert.ok(l.length >= 2 && l.every((x) => / 09:00 x$/.test(x)), l.join());
});

test('many: the soonest are handed over, the others follow; never a flood', async () => {
  const w = await world(); for (let i = 0; i < 60; i++) w.r.add(once('n' + i, '2026-12-30', `${String(8 + Math.floor(i / 6)).padStart(2, '0')}:${i % 6}0`), 'm'); await w.sync();
  assert.strictEqual(w.ntfy.waiting.size, AHEAD); const n = w.ntfy.requests.length; await w.sync(); assert.strictEqual(w.ntfy.requests.length, n, 'nothing changed, nothing sent');
  await w.run('2026-12-30', '18:00'); assert.strictEqual(w.ntfy.rang.length, 60); assert.strictEqual(w.ntfy.requests.filter((r) => r.method === 'DELETE').length, 0);
});
test('a day\'s limit of our own: it stops, says so, still cancels, and goes on the next day', async () => {
  const w = await world('2026-12-29', '01:00'); const r = w.r.add(once('a', '2026-12-30'), 'm');
  for (let i = 0; i < 130; i++) { w.r.update(r.id, { text: 'a' + i }); w.t += 20_000; await w.sync(); }
  assert.ok(w.ntfy.requests.length <= DAY_MAX + 1, String(w.ntfy.requests.length)); assert.deepStrictEqual(w.waits(), [], 'the last one is an old text by now: taken back'); assert.match(w.p.snapshot().problem.text, /more than 100/);
  w.t += HOUR; w.r.remove(r.id); await w.sync(); assert.deepStrictEqual(w.waits(), []);
  w.r.add(once('b', '2026-12-30', '12:00'), 'm'); await w.run('2026-12-30', '00:30'); assert.deepStrictEqual(w.waits(), ['12-30 12:00 b']); assert.strictEqual(w.p.snapshot().problem, null);
});
test('"too many" from ntfy.sh: a long pause', async () => {
  const w = await world(); w.ntfy.mode = 'refuse'; w.r.add(once('a', '2026-12-30'), 'm'); await w.run('2026-12-29', '15:00'); assert.ok(w.ntfy.requests.length <= 5, String(w.ntfy.requests.length)); assert.match(w.p.snapshot().problem.text, /takes no more/);
});

test('"only say that a reminder is due": no text leaves the PC, also not of those already handed over', async () => {
  const w = await world(); w.r.add(once('SECRET', '2026-12-30'), 'm'); await w.sync(); const n = w.ntfy.requests.length;
  w.p.setMode('short'); await w.sync(); assert.deepStrictEqual(w.waits(), ['12-30 09:00 A reminder is due.']); w.r.add(once('SECRET2', '2026-12-30'), 'm'); await w.sync(); assert.deepStrictEqual(w.waits(), ['12-30 09:00 2 reminders are due.']);
  assert.ok(!JSON.stringify(w.ntfy.requests.slice(n)).includes('SECRET')); w.stop(); w.start(); assert.strictEqual(w.p.snapshot().mode, 'short');
});
test('the secret address: long, encrypted on the disk, in no log, error or snapshot; the same after a restart', async () => {
  const w = await world(); const { topic, server } = await w.p.address(); assert.match(topic, /^hq-reminders-[-_A-Za-z0-9]{32}$/); assert.match(server, /^127\.0\.0\.1/);
  const other = await world(); assert.notStrictEqual((await other.p.address()).topic, topic);
  w.r.add(once('a', '2026-12-30'), 'm'); for (const m of ['down', 'login', 'error', 'refuse', 'lost', '']) { w.ntfy.mode = m; w.t += HOUR; await w.sync(); await w.p.test().catch((e) => assert.ok(!e.message.includes(topic))); w.t += 6000; }
  for (const f of fs.readdirSync(w.dir)) assert.ok(!fs.readFileSync(path.join(w.dir, f), 'utf8').includes(topic), f);
  assert.ok(!(w.logs.join('\n') + JSON.stringify(w.p.snapshot()) + JSON.stringify(w.r.snapshot()) + w.r.listText()).includes(topic));
  w.stop(); w.start(); assert.strictEqual((await w.p.address()).topic, topic);
  assert.throws(() => w.p.forget(), /Switch the push/); await w.p.setOn(false); await w.p.sync(); w.p.forget(); await w.p.setOn(true); assert.notStrictEqual((await w.p.address()).topic, topic);
});
test('the test message', async () => {
  const w = await world(); await w.p.test(); assert.deepStrictEqual(w.rang(), ['Test from Claude HQ | Push messages for your reminders work.']); await assert.rejects(w.p.test(), /One moment/); w.t += 6000; w.ntfy.mode = 'down'; await assert.rejects(w.p.test(), /Not sent: no connection/);
});
test('no encryption: it stays off. An address that can no longer be read: off, and said', async () => {
  const w = await world('2026-12-29', '14:00', { on: false, encrypt: async () => { throw new Error('Windows encryption is not available.'); } }); await assert.rejects(w.p.setOn(true), /encryption/); assert.strictEqual(w.p.snapshot().on, false);
  const v = await world(); v.stop(); const f = path.join(v.dir, 'reminder-push.json'), o = JSON.parse(fs.readFileSync(f, 'utf8')); o.enc = 'enc:AAAA'; fs.writeFileSync(f, JSON.stringify(o)); v.start(); await v.sync(); assert.strictEqual(v.p.snapshot().on, false); assert.match(v.p.snapshot().problem.text, /subscribe again/); await v.p.setOn(true); assert.strictEqual(v.p.snapshot().on, true);
});
test('a broken settings file: the copy is used; with both broken it is off, and said', async () => {
  const w = await world(); const f = path.join(w.dir, 'reminder-push.json'), c = path.join(w.dir, 'reminder-push.last-good.json'); w.r.add(once('a', '2026-12-30'), 'm'); await w.sync(); w.stop(); const n = w.ntfy.requests.length;
  fs.writeFileSync(f, '{"on":tr'); w.start(); await w.sync(); assert.strictEqual(w.p.snapshot().on, true); assert.strictEqual(w.ntfy.requests.length, n); w.stop();
  fs.writeFileSync(f, 'x'); fs.writeFileSync(c, 'y'); w.start(); assert.strictEqual(w.p.snapshot().on, false); assert.match(w.p.snapshot().problem.text, /could not be read/);
});

test('a dev instance never sends to ntfy.sh', async () => {
  assert.strictEqual(serverFor(false, { HQ_DEV_NTFY: 'http://127.0.0.1:1234' }), 'https://ntfy.sh'); assert.strictEqual(serverFor(true, { HQ_DEV_NTFY: 'http://127.0.0.1:1234' }), 'http://127.0.0.1:1234');
  for (const v of [undefined, '', 'https://ntfy.sh', 'http://127.0.0.1:80@ntfy.sh', 'http://127.0.0.1:1234/x', 'http://localhost:1234', 'http://127.0.0.1.ntfy.sh:80']) assert.strictEqual(serverFor(true, { HQ_DEV_NTFY: v }), '', String(v));
  const calls = [], w = await world('2026-12-29', '14:00', { on: false, server: '', fetch: async (u) => { calls.push(u); } }); w.r.add(once('a', '2026-12-30'), 'm'); await assert.rejects(w.p.setOn(true), /test instance/); await w.sync(); assert.deepStrictEqual(calls, []);
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8').includes('server: serverFor(DEV, process.env)'), 'main.js uses it');
});
test('texts: a long one stays under ntfy\'s limit, letters stay whole', () => {
  const now = D.at('2026-12-30', '09:00'), l = (n, text) => Array.from({ length: n }, () => ({ text, day: '2026-12-30', time: '09:00' }));
  const m = message(l(100, 'é'.repeat(300)), 'full', false, now); assert.ok(Buffer.byteLength(m.message) <= 3500); assert.match(m.message, /and \d+ more$/); assert.ok(!m.message.includes('\ufffd'));
  assert.ok(Buffer.byteLength(fit(['é'.repeat(3000)])) <= 3500); assert.strictEqual(fit(['a', 'b']), 'a\nb');
});
