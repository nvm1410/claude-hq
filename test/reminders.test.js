// The manager's reminders (src/reminders.js): when they come due, what is told once, what survives a restart, a clock that
// is set back, a broken file; and that a reminder can do nothing but show a message.
process.env.TZ = 'Europe/Paris';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createReminders, notice, MAX_ITEMS } = require('../src/reminders');
const { partOf } = require('./helpers/part-of');
const D = require('../src/reminder-dates');

const MIN = 60_000, HOUR = 60 * MIN;
const dirs = [];
function world(day = '2026-12-29', time = '14:00') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-rem-')); dirs.push(dir);
  const w = { dir, t: D.at(day, time), logs: [], told: [] };
  w.open = () => { w.r = createReminders(dir, (...a) => w.logs.push(a.join(' ')), { now: () => w.t }); return w.r; };
  w.go = (d, tm) => { w.t = D.at(d, tm); };
  w.look = (o) => { const x = w.r.look(o).fresh; w.told.push(...x.map((y) => y.text + ' ' + y.day + ' ' + y.time)); return x; };
  // lets the time pass the way HQ does: a look every 20 seconds
  w.run = (d, tm) => { const end = D.at(d, tm); while (w.t < end) { w.t = Math.min(end, w.t + 20_000); w.look(); } };
  w.file = path.join(dir, 'reminders.json'); w.copy = path.join(dir, 'reminders.last-good.json');
  w.item = (text) => w.r.snapshot().items.find((x) => x.text === text);
  w.open();
  return w;
}
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const daily = { repeat: 'daily', time: '09:00' };

test('once: told once at its time, due until it is ticked, then gone from the list and in "done"', () => {
  const w = world(); const r = w.r.add({ text: 'send the report', date: '2026-12-30', time: '09:00' }, 'manager');
  w.run('2026-12-30', '08:59'); assert.deepStrictEqual(w.told, []);
  w.run('2026-12-30', '09:01'); assert.deepStrictEqual(w.told, ['send the report 2026-12-30 09:00']);
  w.run('2026-12-30', '12:00'); assert.strictEqual(w.told.length, 1, 'never repeated');
  w.open(); w.look(); assert.strictEqual(w.told.length, 1, 'not after a restart either');
  assert.strictEqual(w.r.snapshot().due, 1);
  w.r.finish(r.id);
  assert.strictEqual(w.r.snapshot().items.length, 0); assert.strictEqual(w.r.snapshot().done[0].text, 'send the report');
  assert.throws(() => w.r.finish(r.id), /not there/);
});
test('daily: a tick waits for the next day; unticked it stays one line with the newest time', () => {
  const w = world(); const r = w.r.add({ text: 'inbox', ...daily }, 'manager');
  w.run('2026-12-30', '09:01'); w.r.finish(r.id);
  assert.deepStrictEqual(w.item('inbox').next, { day: '2026-12-31', time: '09:00' });
  w.run('2027-01-02', '10:00');
  assert.deepStrictEqual(w.told.map((x) => x.slice(6, 16)), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.strictEqual(w.r.snapshot().items.length, 1); assert.strictEqual(w.r.snapshot().due, 1);
  assert.deepStrictEqual(w.item('inbox').due, { day: '2027-01-02', time: '09:00' }); assert.strictEqual(w.item('inbox').missed, 0);
});
test('HQ off: each missed one is one line that says how often, and all are told at once', () => {
  const w = world('2026-12-31', '09:00');
  w.r.add({ text: 'inbox', repeat: 'weekly', days: [1, 2, 3, 4, 5], time: '08:30' }, 'manager'); w.r.add({ text: 'rent', repeat: 'monthly', dom: 31, time: '10:00' }, 'manager'); w.r.add({ text: 'hours', repeat: 'weekly', days: [5], time: '16:00' }, 'manager');
  w.look(); w.go('2027-01-04', '08:00'); w.open();
  const fresh = w.look();
  assert.strictEqual(fresh.length, 3); assert.strictEqual(w.look().length, 0);
  assert.strictEqual(notice(fresh, w.t)[0], '3 reminders came due while Claude HQ was not running');
  assert.deepStrictEqual([w.item('inbox').missed, w.item('inbox').missedLast], [1, { day: '2027-01-01', time: '08:30' }]);
  w.go('2027-01-07', '12:00'); w.open(); w.look();
  assert.deepStrictEqual([w.item('inbox').missed, w.item('inbox').missedLast.day], [5, '2027-01-07'], 'it counts on from the unticked one');
  w.r.finish(w.item('inbox').id);
  assert.strictEqual(w.item('inbox').due, null); assert.strictEqual(w.item('inbox').missed, 0); assert.strictEqual(w.item('inbox').next.day, '2027-01-08');
});
test('a restart that takes two minutes over the due time does not call it missed', () => {
  const w = world('2026-12-30', '08:59'); w.r.add({ text: 'x', ...daily }, 'manager'); w.look();
  w.go('2026-12-30', '09:02'); w.open(); assert.strictEqual(w.look()[0].missed, 0);
});
test('locked PC: on the list at once, told by the first look after the unlock, in one notification', () => {
  const w = world('2026-12-30', '08:59'); w.r.add({ text: 'a', date: '2026-12-30', time: '09:00' }, 'manager'); w.r.add({ text: 'b', date: '2026-12-30', time: '10:00' }, 'manager');
  w.go('2026-12-30', '09:00'); w.look({ announce: false }); w.go('2026-12-30', '10:00'); w.look({ announce: false });
  assert.deepStrictEqual(w.told, []); assert.strictEqual(w.r.snapshot().due, 2);
  w.go('2026-12-30', '11:00'); const f = w.look();
  assert.deepStrictEqual(f.map((x) => [x.text, x.missed]), [['a', 0], ['b', 0]]); assert.strictEqual(notice(f, w.t)[0], '2 reminders are due'); assert.strictEqual(w.look().length, 0);
});
test('a clock that goes back brings nothing twice and takes nothing away', () => {
  const w = world('2027-10-30', '20:00'); w.r.add({ text: 'night', repeat: 'daily', time: '02:30' }, 'manager'); const b = w.r.add({ text: 'b', repeat: 'daily', time: '02:20' }, 'manager');
  w.run('2027-10-31', '02:40'); assert.strictEqual(w.told.length, 2); // the autumn night: 02:30 comes a second time
  w.r.finish(b.id); const end = w.t + 3 * HOUR; while (w.t < end) { w.t += 20_000; w.look(); }
  assert.strictEqual(w.told.length, 2);
  w.go('2027-10-30', '23:00'); w.look(); // set back by hand
  assert.strictEqual(w.r.snapshot().due, 1, 'the unticked one stays'); w.run('2027-10-31', '05:00'); assert.strictEqual(w.told.length, 2);
  w.run('2027-11-01', '03:00'); assert.strictEqual(w.told.length, 4);
});
test('a clock that was a year ahead for a while: the reminders come again when it is right', () => {
  const w = world('2026-12-29', '14:00'); const a = w.r.add({ text: 'a', ...daily }, 'manager'); w.r.add({ text: 'b', ...daily }, 'manager');
  w.go('2027-12-29', '14:00'); w.look(); w.r.finish(a.id); w.told.length = 0;
  w.go('2026-12-29', '14:05'); w.look(); assert.strictEqual(w.r.snapshot().due, 0);
  w.run('2026-12-30', '09:01'); assert.deepStrictEqual(w.told.sort(), ['a 2026-12-30 09:00', 'b 2026-12-30 09:00']); assert.strictEqual(w.item('b').missed, 0);
});
test('looking at a reminder that is months away writes no file every time', () => {
  const w = world(); w.r.add({ text: 'far', date: '2027-08-01', time: '09:00' }, 'manager'); w.r.add({ text: 'far2', repeat: 'yearly', mon: 9, dom: 1, date: '2027-09-01' }, 'manager');
  w.look(); const m = fs.statSync(w.file).mtimeMs; fs.utimesSync(w.file, 1, 1); assert.ok(m > 0);
  for (let i = 0; i < 20; i++) { w.t += 20_000; assert.strictEqual(w.r.look().changed, false); }
  assert.strictEqual(fs.statSync(w.file).mtimeMs, 1000);
});

test('later: moves only this one time; the regular ones go on', () => {
  const w = world('2026-12-30', '08:59'); const r = w.r.add({ text: 'x', ...daily }, 'manager'); w.run('2026-12-30', '09:10');
  w.r.later(r.id, 'hour'); assert.strictEqual(w.r.snapshot().due, 0); assert.deepStrictEqual(w.item('x').next, { day: '2026-12-30', time: '10:10', moved: true });
  w.open(); w.run('2026-12-30', '10:11'); assert.deepStrictEqual(w.told, ['x 2026-12-30 09:00', 'x 2026-12-30 10:10']);
  w.r.later(r.id, 'tomorrow'); w.run('2026-12-31', '09:01'); assert.strictEqual(w.told.length, 3, 'put off to the regular time: once'); assert.strictEqual(w.r.snapshot().due, 1);
  assert.throws(() => w.r.later(r.id, { date: '2027-01-05', time: '08:00' }), /comes again before that, on Fri 1 Jan, 09:00/, 'said, not dropped in silence'); w.r.later(r.id, { date: '2027-01-01', time: '08:00' }); w.run('2027-01-01', '07:00');
  w.run('2027-01-01', '09:01'); assert.strictEqual(w.told.length, 5, 'the put-off one, and the regular one takes its place');
  w.r.finish(r.id); w.run('2027-01-02', '08:00'); assert.strictEqual(w.r.snapshot().due, 0); assert.strictEqual(w.item('x').next.day, '2027-01-02');
  assert.throws(() => w.r.later(r.id, 'hour'), /not due/);
});
test('later: once, over a restart; a passed time is refused', () => {
  const w = world('2026-12-30', '08:59'); const r = w.r.add({ text: 'x', date: '2026-12-30', time: '09:00' }, 'manager'); w.run('2026-12-30', '09:01');
  assert.throws(() => w.r.later(r.id, { date: '2026-12-30', time: '08:00' }), /has passed/);
  w.r.later(r.id, 'evening'); w.go('2026-12-31', '07:00'); w.open(); const f = w.look();
  assert.deepStrictEqual(f.map((x) => [x.day, x.time, x.missed]), [['2026-12-30', '18:00', 1]]); assert.strictEqual(notice(f, w.t)[1], 'It was due Wed 30 Dec, 18:00.');
  assert.throws(() => w.r.later(r.id, 'nonsense'), Error);
  w.r.finish(r.id); assert.strictEqual(w.r.snapshot().items.length, 0);
});
test('skip: only the next one, can be taken back, never the last one', () => {
  const w = world(); const r = w.r.add({ text: 'x', ...daily }, 'manager');
  assert.throws(() => w.r.skip(r.id, '2027-01-05'), /not its next/); w.r.skip(r.id, '2026-12-30');
  assert.strictEqual(w.item('x').next.day, '2026-12-31'); assert.deepStrictEqual(w.item('x').skip, ['2026-12-30']);
  w.open(); w.run('2026-12-31', '09:01'); assert.deepStrictEqual(w.told, ['x 2026-12-31 09:00']); assert.deepStrictEqual(w.item('x').skip, []);
  w.r.skip(r.id, '2027-01-01'); w.r.unskip(r.id, '2027-01-01'); w.r.finish(r.id); assert.strictEqual(w.item('x').next.day, '2027-01-01');
  const l = w.r.add({ text: 'last', ...daily, date: '2027-01-01', until: '2027-01-02' }, 'manager'); w.r.skip(l.id, '2027-01-01'); assert.throws(() => w.r.skip(l.id, '2027-01-02'), /last time/); assert.strictEqual(w.item('last').next.day, '2027-01-02');
});
test('the end date: after the last tick it is gone from the list', () => {
  const w = world(); const r = w.r.add({ text: 'x', ...daily, until: '2026-12-31' }, 'manager');
  w.run('2026-12-30', '09:01'); w.r.finish(r.id); w.run('2027-01-03', '09:00'); assert.strictEqual(w.told.length, 2); assert.strictEqual(w.item('x').next, null);
  w.r.finish(r.id); assert.strictEqual(w.r.snapshot().items.length, 0);
});
test('change: the text keeps a due one due; a new time starts afresh; a passed one is refused and nothing changes', () => {
  const w = world('2026-12-30', '08:59'); const r = w.r.add({ text: 'x', ...daily }, 'manager'); w.run('2026-12-30', '09:01');
  w.r.update(r.id, { text: 'y', time: '09:00', repeat: 'daily' }); assert.strictEqual(w.r.snapshot().due, 1); assert.strictEqual(w.item('y').text, 'y');
  w.r.update(r.id, { time: '18:00' }); assert.strictEqual(w.r.snapshot().due, 0); assert.strictEqual(w.item('y').next.time, '18:00'); assert.strictEqual(w.item('y').next.day, '2026-12-30');
  w.r.update(r.id, { time: '08:00' }); assert.strictEqual(w.item('y').next.day, '2026-12-31'); w.look(); assert.strictEqual(w.r.snapshot().due, 0);
  assert.throws(() => w.r.update(r.id, { repeat: 'once', date: '2026-12-29' }), /has passed/); assert.strictEqual(w.item('y').repeat, 'daily');
  w.r.update(r.id, { repeat: 'monthly', date: '2026-12-31' }); assert.strictEqual(w.item('y').dom, 31);
  w.r.update(r.id, { date: '2027-01-15' }); assert.strictEqual(w.item('y').dom, 15);
  assert.throws(() => w.r.update(r.id, { until: '2027-01-01' }), /ends before|last day/); assert.strictEqual(w.item('y').until, '');
});
test('undo: a tick, a removal, a tick after which it came again; not after a change', () => {
  const w = world('2026-12-30', '08:59'); const r = w.r.add({ text: 'x', ...daily }, 'manager'), o = w.r.add({ text: 'o', date: '2026-12-30', time: '09:00' }, 'manager'); w.run('2026-12-30', '09:01');
  const last = () => w.r.snapshot().done[0].key;
  w.r.finish(o.id); w.r.undo(last()); assert.ok(w.item('o').due); assert.strictEqual(w.look().length, 0, 'told already');
  w.r.finish(r.id); const k = last(); w.r.undo(k); assert.ok(w.item('x').due); assert.throws(() => w.r.undo(k), /no longer/);
  w.r.finish(r.id); const k2 = last(); w.run('2026-12-31', '09:01'); w.r.undo(k2); assert.strictEqual(w.item('x').due.day, '2026-12-31'); w.r.finish(r.id); assert.strictEqual(w.item('x').due, null);
  w.r.remove(r.id); const k3 = last(); w.go('2027-01-05', '12:00'); w.open(); w.r.undo(k3); w.look(); assert.strictEqual(w.item('x').due, null, 'what came while it was removed is not missed'); assert.strictEqual(w.item('x').next.day, '2027-01-06');
  w.run('2027-01-06', '09:01'); w.r.finish(r.id); const k4 = last(); w.r.update(r.id, { time: '10:00' }); assert.throws(() => w.r.undo(k4), /changed/);
});
test('add: refuses the empty, the passed, the double', () => {
  const w = world(); assert.throws(() => w.r.add({ text: '  ' }, 'm'), /Write what/); assert.throws(() => w.r.add({ text: 'x', date: '2026-12-29', time: '09:00' }, 'm'), /Tue 29 Dec 2026, 09:00 has passed/);
  assert.throws(() => w.r.add({ text: 'x', ...daily, date: '2026-12-01', until: '2026-12-10' }, 'm'), /last day/); assert.strictEqual(w.r.snapshot().items.length, 0);
  w.r.add({ text: 'x', ...daily }, 'm'); assert.throws(() => w.r.add({ text: 'X', ...daily }, 'm'), /there already/);
  assert.strictEqual(w.r.add({ text: 'a\u0007\nb\u202e' + 'c'.repeat(900), date: '2027-01-05' }, 'm').text.length, 300);
});

// a slow model with nothing remembered but the ticks: minute by minute, random reminders, ticks and nights with HQ off
test('against a slow model: 40 random weeks, nothing told twice, nothing lost', (t) => {
  t.mock.method(fs, 'fsyncSync', () => {}); // thousands of saves: the flush to the disk took 12 s and is not what is tested here
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 40; round++) {
    const w = world('2027-03-22', '12:00'), model = [];
    for (let i = 0; i < 4; i++) {
      const p = [{ repeat: 'daily' }, { repeat: 'weekly', days: [rnd(7), rnd(7)] }, { repeat: 'monthly', dom: 1 + rnd(31) }, { repeat: 'once', date: D.addDays('2027-03-23', rnd(9)) }][rnd(4)];
      const r = w.r.add({ text: 'r' + i, ...p, time: `${String(rnd(24)).padStart(2, '0')}:${String(rnd(60)).padStart(2, '0')}` }, 'm'); model.push({ r: { ...r }, ticked: 0, id: r.id });
    }
    const start = w.t; let off = 0;
    for (let m = 0; m < 9 * 1440; m++) {
      w.t += MIN; if (off) { if (--off) continue; w.open(); } else if (rnd(2500) === 0) { off = 1 + rnd(2000); continue; }
      w.look();
      if (m % 7) continue;
      for (const x of model) {
        const days = []; for (let d = '2027-03-22'; d <= D.localDay(w.t); d = D.addDays(d, 1)) if (D.onOrAfter(x.r, d) === d && D.at(d, x.r.time) <= w.t && D.at(d, x.r.time) > Math.max(start, x.ticked)) days.push(d);
        const it = w.r.snapshot().items.find((y) => y.id === x.id), due = it && it.due ? it.due.day : null;
        assert.strictEqual(due, days.length ? days[days.length - 1] : null, `round ${round}, ${JSON.stringify(x.r)}, ${new Date(w.t)}`);
        if (due && rnd(150) === 0) { w.r.finish(x.id); x.ticked = w.t; }
      }
    }
    assert.strictEqual(new Set(w.told).size, w.told.length, 'told twice');
  }
});

test('a broken file: the last good copy is used, the broken one kept, and it is said', () => {
  const w = world(); w.r.add({ text: 'a', ...daily }, 'm'); w.r.add({ text: 'b', ...daily }, 'm');
  for (const bad of ['{"version":1,"items":[{"id"', '', '[]', 'null', '{"items":{}}']) {
    fs.writeFileSync(w.file, bad); w.open();
    assert.deepStrictEqual(w.r.snapshot().items.map((x) => x.text), ['a', 'b'], JSON.stringify(bad)); assert.strictEqual(w.r.snapshot().note.kind, 'copy');
    w.open(); assert.strictEqual(w.r.snapshot().note, null, 'the file is whole again'); assert.strictEqual(w.r.snapshot().items.length, 2);
  }
  assert.ok(fs.readdirSync(w.dir).some((f) => f.startsWith('reminders.json.bad-')));
  fs.unlinkSync(w.file); w.open(); assert.strictEqual(w.r.snapshot().items.length, 2, 'the file is gone');
  fs.writeFileSync(w.file, 'x'); fs.writeFileSync(w.copy, 'y'); w.open(); assert.strictEqual(w.r.snapshot().note.kind, 'lost'); w.r.add({ text: 'c', ...daily }, 'm'); w.open(); assert.strictEqual(w.r.snapshot().items.length, 1);
});
test('one bad entry: the others stay, and it comes back from the copy', () => {
  const w = world(); w.r.add({ text: 'a', ...daily }, 'm'); w.r.add({ text: 'b', ...daily }, 'm');
  const o = JSON.parse(fs.readFileSync(w.file, 'utf8')); o.items[0].time = '99:99'; o.items.push(null, 5, { id: 'x' });
  fs.writeFileSync(w.file, JSON.stringify(o)); w.open();
  assert.deepStrictEqual(w.r.snapshot().items.map((x) => x.text).sort(), ['a', 'b']); assert.deepStrictEqual(w.r.snapshot().note, { kind: 'dropped', n: 3 });
});
test('no copy and a first start: no note; unknown fields and kinds do no harm', () => {
  const w = world(); assert.strictEqual(w.r.snapshot().note, null); assert.ok(!fs.existsSync(w.file));
  w.r.add({ text: 'a', ...daily }, 'm'); const o = JSON.parse(fs.readFileSync(w.file, 'utf8')); o.later = 1; o.items[0].seen = 5; o.items[0].skip = 'x'; o.items[0].missed = -1; o.items[0].later = { date: 1 }; o.done = 'no';
  fs.writeFileSync(w.file, JSON.stringify(o)); w.open(); w.look(); assert.strictEqual(w.r.snapshot().items.length, 1);
});
test('a disk that refuses: a change says so and does not happen; a due reminder is told all the same, once', () => {
  const w = world('2026-12-30', '08:59'); w.r.add({ text: 'a', ...daily }, 'm');
  fs.rmSync(w.file); fs.mkdirSync(w.file); // no file can be written there
  assert.throws(() => w.r.add({ text: 'b', ...daily }, 'm')); assert.strictEqual(w.r.snapshot().items.length, 1);
  w.run('2026-12-30', '09:05'); assert.strictEqual(w.told.length, 1); assert.strictEqual(w.r.snapshot().notSaved, true);
  assert.strictEqual(w.logs.filter((l) => /^reminders: not saved/.test(l)).length, 1, 'said once in the log');
  assert.throws(() => w.r.finish(w.item('a').id), (e) => /can't write the file.*nothing was changed/.test(e.message) && !e.message.includes(w.dir));
  // room again: saved by itself at the next look, the warning goes, and a restart tells nothing twice
  fs.rmdirSync(w.file); w.t += 20_000; assert.deepStrictEqual(w.r.look(), { fresh: [], changed: true }); assert.strictEqual(w.r.snapshot().notSaved, false); w.open(); assert.deepStrictEqual(w.look(), []); assert.strictEqual(w.r.snapshot().due, 1);
});
test('a file that can not be read just now is never saved over', (t) => {
  const w = world('2026-12-30', '08:59'); const r = w.r.add({ text: 'a', ...daily }, 'm'), before = fs.readFileSync(w.file, 'utf8'), copy = fs.readFileSync(w.copy, 'utf8'), read = fs.readFileSync;
  const m = t.mock.method(fs, 'readFileSync', (p, ...a) => { if (String(p) === w.file) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return read(p, ...a); }); w.open(); m.mock.restore();
  assert.deepStrictEqual(w.r.snapshot().note, { kind: 'locked' }); assert.strictEqual(w.r.snapshot().items.length, 1, 'shown from the copy');
  for (const go of [() => w.r.add({ text: 'b', ...daily }, 'm'), () => w.r.update(r.id, { text: 'c' }), () => w.r.remove(r.id)]) assert.throws(go, /could not be read when Claude HQ started/);
  w.run('2026-12-30', '09:02'); assert.strictEqual(w.told.length, 1); w.r.saveAgain(); assert.strictEqual(fs.readFileSync(w.file, 'utf8'), before); assert.strictEqual(fs.readFileSync(w.copy, 'utf8'), copy);
});
test('texts: no control characters, no half letter, and an entry with something odd in it stops nothing', () => {
  const w = world(); assert.strictEqual(w.r.add({ text: 'a\u0007b\u001b[31m c\n\td', ...daily }, 'm').text.replace(/\[31m/, ''), 'ab c d');
  assert.strictEqual(w.r.add({ text: 'x'.repeat(299) + '\ud83d\ude00', ...daily }, 'm').text, 'x'.repeat(299));
  const o = JSON.parse(fs.readFileSync(w.file, 'utf8')); o.items[0].by = { toString: 1 }; o.items[1].text = { toString: 1 }; fs.writeFileSync(w.file, JSON.stringify(o)); assert.doesNotThrow(() => w.open()); assert.strictEqual(w.r.snapshot().items.length, 2);
});

test('what is handed over in advance: every time until the end, without skipped, ticked or put-off ones', () => {
  const w = world('2026-12-30', '08:59'); const r = w.r.add({ text: 'x', ...daily }, 'm'); w.r.add({ text: 'o', date: '2026-12-31', time: '09:00' }, 'm'); w.r.skip(r.id, '2026-12-30');
  const up = () => w.r.upcoming(w.t + 71 * HOUR).map((x) => x.text + x.day.slice(5) + ' ' + x.time);
  assert.deepStrictEqual(up().sort(), ['o12-31 09:00', 'x12-31 09:00', 'x01-01 09:00'].sort());
  w.run('2026-12-31', '09:01'); w.r.later(r.id, 'hour'); assert.deepStrictEqual(up(), ['x12-31 10:01', 'x01-01 09:00', 'x01-02 09:00', 'x01-03 09:00'].slice(0, up().length)); assert.ok(up().length >= 3);
});
test('the list for the Team Lead names the full date', () => {
  const w = world('2026-12-30', '08:59'); assert.strictEqual(w.r.listText(), 'No reminders.'); w.r.add({ text: 'x', ...daily }, 'Team Lead', { lead: true }); w.r.add({ text: 'y', date: '2027-03-01' }, 'manager'); w.run('2026-12-30', '09:01');
  const l = w.r.listText(); assert.match(l, /Now it is Wed 30 Dec 2026, 09:01/); assert.match(l, /x: DUE since Wed 30 Dec 2026, 09:00\. Every day\. Set by Team Lead\./); assert.match(l, /y: Mon 1 Mar 2027, 09:00\. Once\./);
});
test('the rev changes with what the manager sees, and with nothing else', () => {
  const w = world('2026-12-30', '08:59'); const r = w.r.add({ text: 'x', ...daily }, 'm'); w.run('2026-12-30', '09:01'); const a = w.r.dues()[0].rev; w.open(); assert.strictEqual(w.r.dues()[0].rev, a);
  w.r.update(r.id, { text: 'z' }); const b = w.r.dues()[0].rev; assert.notStrictEqual(a, b); w.run('2026-12-31', '09:01'); assert.notStrictEqual(w.r.dues()[0].rev, b);
});
test('the notification: a long text is cut, several are listed', () => {
  const t = D.at('2026-12-30', '09:00'), f = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ text: 'text ' + i, day: '2026-12-30', time: '09:00', missed: 0, ...more }));
  assert.deepStrictEqual(notice(f(1), t), ['Reminder: text 0', 'Due now, 09:00']); assert.deepStrictEqual(notice(f(5), t), ['5 reminders are due', 'text 0\ntext 1\ntext 2\nand 2 more']);
  assert.ok(notice([{ ...f(1)[0], text: 'y'.repeat(300) }], t)[0].length < 135);
});

// A reminder is only a message to the manager: these files get no way to reach a session, start anything or approve.
test('at most 200, and a second look tells nothing again', () => {
  const w = world(); w.r.add({ text: 'x', date: '2026-12-30', time: '09:00' }, 'm'); w.t = D.at('2026-12-30', '09:00'); assert.strictEqual(w.r.look().fresh.length, 1); w.t += 20_000; assert.deepStrictEqual(w.r.look(), { fresh: [], changed: false });
  const file = path.join(w.dir, 'reminders.json'), o = JSON.parse(fs.readFileSync(file, 'utf8')); o.items = Array.from({ length: MAX_ITEMS }, (_, i) => ({ ...o.items[0], id: 'M' + i, text: 'n' + i })); fs.writeFileSync(file, JSON.stringify(o));
  const r = createReminders(w.dir, () => {}, { now: () => w.t }); assert.throws(() => r.add({ text: 'one more', date: '2027-01-05' }, 'm'), /There are 200 reminders already/);
});
test('main.js: only the Team Lead and the Assistant have the tools; a locked PC tells nothing; an unlock looks again', () => {
  const one = { description: '' }, may = partOf('main.js', 'const mayRemind = ', {}, { end: ';', wrap: (s) => s.replace('const mayRemind = ', '').replace(/;$/, '') });
  const names = (role) => partOf('main.js', 'function toolsFor(', { T: { board_update: one }, LEAD_T: { notes_append: one }, REMIND_T: { reminder_add: one }, mayRemind: may })({ role }).map((x) => x.name);
  assert.deepStrictEqual([names('lead'), names('assistant'), names(undefined)].map((x) => x.includes('reminder_add')), [true, true, false]);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8').replace(/\r\n/g, '\n'), /case 'reminder_remove': ?\{?\n      if \(!mayRemind\(tab\)\) break;/);
  for (const pcLocked of [true, false]) { const got = []; partOf('main.js', 'function remindLook(', { pcLocked, DEV: true, powerMonitor: { getSystemIdleState: () => 'active' }, reminders: { look: (o) => { got.push(o); return { fresh: [], changed: false }; } }, remindPush: { sync() {} }, push() {}, log() {} })(); assert.deepStrictEqual(got, [{ announce: !pcLocked }]); }
});
test('main.js: a look every 20 seconds; every change wakes the push; no text of a reminder in the log', async () => {
  const w = world('2026-12-30', '08:59'), logs = [], timers = [], got = []; let pokes = 0; const log = (...a) => logs.push(a.join(' ')), push = () => {}, remindPush = { poke: () => { pokes++; }, sync() {} };
  partOf('main.js', 'function startReminders(', { powerMonitor: { getSystemIdleState: () => 'active' }, pcLocked: false, remindLook: () => got.push(1), setInterval: (fn, ms) => { timers.push(ms); fn(); return { unref() {} }; } })();
  assert.deepStrictEqual([timers, got.length], [[20_000], 2]);
  const base = { reminders: w.r, remindPush, log, push }, REMIND = partOf('main.js', 'const REMIND = {', base, { end: '\n}', wrap: (s) => s.replace('const REMIND = ', '') }), act = partOf('main.js', 'function remindDo(', { ...base, REMIND });
  const tool = partOf('main.js', 'function remindTool(', { ...base, REMIND_DAYS: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], localStamp: () => 'now' });
  const wakes = (go) => { const n = pokes, r = go(); assert.strictEqual(pokes, n + 1, String(go)); return r; }, id = wakes(() => act('add', [{ text: 'SECRET one', ...daily }])).id;
  wakes(() => act('update', [id, { text: 'SECRET two' }])); wakes(() => act('skip', [id, '2026-12-30'])); wakes(() => act('unskip', [id, '2026-12-30'])); w.go('2026-12-30', '09:00'); w.look(); wakes(() => act('later', [id, 'hour'], 'phone')); w.go('2026-12-30', '10:00'); w.look();
  wakes(() => act('finish', [id])); wakes(() => act('undo', [w.r.snapshot().done[0].key])); wakes(() => act('remove', [id]));
  assert.match(wakes(() => tool('reminder_add', { text: 'SECRET three', repeat: 'weekly', days: ['mon'], until: '2027-02-01' }, 'the Team Lead')), /until 1 February 2027/); const t = w.item('SECRET three').id;
  wakes(() => tool('reminder_update', { id: t, time: '10:00' }, 'the Team Lead')); assert.throws(() => tool('reminder_update', { id: t, repeat: 'once' , until: '2027-01-01' }, 'x'), /until is the last day of a repeating/);
  for (const [a, re] of [[{ text: 'x', until: '2027-01-05' }, /until is the last day/], [{ text: 'x', repeat: 'daily', days: ['mon'] }, /days goes with/], [{ text: 'x', days: ['mon'] }, /days goes with/]]) assert.throws(() => tool('reminder_add', a, 'x'), re);
  wakes(() => tool('reminder_remove', { id: t }, 'the Team Lead')); assert.ok(logs.length >= 9); assert.ok(!logs.concat(w.logs).join('\n').includes('SECRET'), logs.join('\n'));
  const no = act('later', ['M0', 'hour']); assert.strictEqual(no.ok, false);
});
test('main.js: the phone decides only on what it showed', () => {
  const w = world('2026-12-30', '08:59'), r = w.r.add({ text: 'a', date: '2026-12-30', time: '09:00' }, 'm'), CHANGED = 'It changed', go = partOf('main.js', 'const remindOnPhone = ', { reminders: w.r, CHANGED }, { wrap: (s) => s.replace('const remindOnPhone = ', '').replace(/;$/, '') });
  const press = (rev) => { let n = 0; const x = go(r.id, rev, () => { n++; return { ok: true }; }); return [x.ok, n]; };
  assert.deepStrictEqual(press('x'), [false, 0], 'not due yet'); w.go('2026-12-30', '09:00'); w.look(); const rev = w.r.dues()[0].rev; assert.deepStrictEqual(press(rev), [true, 1]);
  w.r.update(r.id, { text: 'b' }); assert.deepStrictEqual(press(rev), [false, 0], 'another text than the phone showed'); assert.deepStrictEqual(press(undefined), [false, 0]); assert.deepStrictEqual(press(w.r.dues()[0].rev), [true, 1]);
});
test('guard: a reminder reaches no session', () => {
  for (const f of ['reminders.js', 'reminder-push.js', 'reminder-dates.js']) {
    const s = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(s, /sendText|tellLead|managerInput|startPty|spawn|execFile|child_process|\.write\(|callTool|decideLesson|electron/, f);
    for (const m of s.matchAll(/require\('([^']+)'\)/g)) assert.ok(['path', 'crypto', 'fs', './fsutil', './safe-text', './reminder-dates'].includes(m[1]), `${f} loads ${m[1]}`);
  }
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8').replace(/\r\n/g, '\n'), a = main.indexOf('// ---- reminders'), b = main.indexOf('// ---- end of reminders');
  assert.ok(a > 0 && b > a, 'the marks around the reminder part of main.js');
  assert.doesNotMatch(main.slice(a, b), /sendText|tellLead|managerInput|startPty|newTab|spawnWorker|flushQueue|decideLesson|todoDo/);
});
