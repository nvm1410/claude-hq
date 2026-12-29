// Days, repeats and reading a typed line (src/reminder-dates.js). The clock change needs a time zone that has one:
// Node reads TZ only when it is set inside the process on Windows, before the first Date.
process.env.TZ = 'Europe/Paris';
const test = require('node:test');
const assert = require('node:assert');
const D = require('../src/reminder-dates');

const T = (day, time = '12:00') => D.at(day, time);
const NOW = T('2026-12-29', '14:00'); // a Tuesday
const run = (r, from, n) => { const out = []; let d = D.onOrAfter(r, from); while (d && out.length < n) { out.push(d); d = D.after(r, d); } return out; };

test('the test really runs in a zone with a clock change', () => {
  assert.notStrictEqual(new Date(2027, 0, 1).getTimezoneOffset(), new Date(2027, 6, 1).getTimezoneOffset());
});

test('the 31st falls on the last day of a short month, and on the 31st again after it', () => {
  const r = { repeat: 'monthly', dom: 31, date: '2026-12-31', time: '10:00', until: '' };
  assert.deepStrictEqual(run(r, '2026-12-01', 6), ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
});
test('29 February falls on the 28th in other years', () => {
  const r = { repeat: 'yearly', mon: 2, dom: 29, date: '2027-01-01', time: '09:00', until: '' };
  assert.deepStrictEqual(run(r, '2027-01-01', 4), ['2027-02-28', '2028-02-29', '2029-02-28', '2030-02-28']);
});
test('chosen weekdays, and the end date is the last day', () => {
  const r = { repeat: 'weekly', days: [1, 5], date: '2026-12-29', time: '16:00', until: '2027-01-08' };
  assert.deepStrictEqual(run(r, '2026-12-01', 9), ['2027-01-01', '2027-01-04', '2027-01-08']);
});
test('every kind agrees with a plain walk over the days, over four years', () => {
  const kinds = [{ repeat: 'daily' }, { repeat: 'weekly', days: [0, 3] }, { repeat: 'monthly', dom: 30 }, { repeat: 'monthly', dom: 1 }, { repeat: 'yearly', mon: 12, dom: 31 }, { repeat: 'yearly', mon: 1, dom: 1 }];
  for (const k of kinds) {
    const r = { ...k, date: '2026-12-29', time: '09:00', until: '' }, slow = [];
    for (let d = r.date; d < '2030-12-31'; d = D.addDays(d, 1)) {
      const [y, m, day] = D.parts(d), last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      if (k.repeat === 'daily' || (k.repeat === 'weekly' && k.days.includes(D.weekday(d))) || (k.repeat !== 'weekly' && day === Math.min(k.dom, last) && (k.repeat === 'monthly' || m === k.mon))) slow.push(d);
    }
    assert.deepStrictEqual(run(r, r.date, slow.length), slow, JSON.stringify(k));
  }
});
test('clock changes: 9:00 stays 9:00, a left-out time comes an hour later, a repeated one is one moment', () => {
  for (const d of ['2027-03-27', '2027-03-28', '2027-03-29', '2027-10-31', '2027-11-01']) assert.strictEqual(D.localTime(D.at(d, '09:00')), '09:00', d);
  assert.strictEqual(D.localTime(D.at('2027-03-28', '02:30')), '03:30');
  const r = { repeat: 'daily', date: '2027-10-30', time: '02:30', until: '' };
  const second = D.at('2027-10-31', '02:30') + 36e5; // the second 02:30 of that night
  assert.strictEqual(D.localTime(second), '02:30');
  assert.deepStrictEqual(D.past(r, '2027-10-30', second), ['2027-10-31']);
});

test('clean: fills in, and refuses with a sentence', () => {
  assert.deepStrictEqual(D.clean({ time: '9:00' }, NOW), { date: '2026-12-30', time: '09:00', repeat: 'once', until: '' });
  assert.strictEqual(D.clean({ time: '15:00' }, NOW).date, '2026-12-29');
  const m = D.clean({ repeat: 'monthly', dom: 31, time: '10:00' }, NOW);
  assert.strictEqual(m.date, '2026-12-31'); assert.strictEqual(m.dom, 31);
  assert.strictEqual(D.clean({ repeat: 'monthly', dom: 28, time: '10:00' }, NOW).date, '2027-01-28');
  assert.deepStrictEqual(D.clean({ repeat: 'weekly', date: '2027-01-01' }, NOW).days, [5]);
  for (const [p, re] of [[{ time: '25:00' }, /not a time/], [{ date: '2027-02-30' }, /not a day/], [{ date: 'tomorrow' }, /not a day/], [{ date: '2099-01-01' }, /not a day/], [{ repeat: 'hourly' }, /repeat must be/],
    [{ repeat: 'daily', date: '2027-01-05', until: '2027-01-04' }, /ends before/], [{ repeat: 'daily', until: 'soon' }, /not a day/], [{ repeat: 'yearly', mon: 2, dom: 30 }, /no day 30/]]) assert.throws(() => D.clean(p, NOW), re, JSON.stringify(p));
});

// [typed, text, date, time, the rest]
const LINES = [
  ['tomorrow 9:00 send the report', 'send the report', '2026-12-30', '09:00'],
  ['send the report to the accountant tomorrow', 'send the report to the accountant', '2026-12-30', '09:00'],
  ['remind me to send the report tomorrow at 4pm', 'send the report', '2026-12-30', '16:00'],
  ['tomorrow send the report at 9:30', 'send the report', '2026-12-30', '09:30'],
  ['call the bank', 'call the bank', '2026-12-30', '09:00', { read: false }],
  ['15:00 call the bank', 'call the bank', '2026-12-29', '15:00'],
  ['13:00 call the bank', 'call the bank', '2026-12-30', '13:00'],
  ['call the bank friday', 'call the bank', '2027-01-01', '09:00'],
  ['tuesday 15:00 x', 'x', '2026-12-29', '15:00'],
  ['tuesday 9:00 x', 'x', '2027-01-05', '09:00'],
  ['fri 16:00 send hours', 'send hours', '2027-01-01', '16:00'],
  ['31 Dec 10:00 pay the rent', 'pay the rent', '2026-12-31', '10:00'],
  ['5 January pay', 'pay', '2027-01-05', '09:00'],
  ['on 5/6/2027 renew the passport', 'renew the passport', '2027-06-05', '09:00'],
  ['2027-03-01 look at the prices', 'look at the prices', '2027-03-01', '09:00'],
  ['29 Feb leap day', 'leap day', '2028-02-29', '09:00'],
  ['in 20 minutes check the oven', 'check the oven', '2026-12-29', '14:20'],
  ['call back in two hours', 'call back', '2026-12-29', '16:00'],
  ['in 3 days water the plants', 'water the plants', '2027-01-01', '09:00'],
  ['this evening call Mum', 'call Mum', '2026-12-29', '18:00'],
  ['tomorrow morning: stand-up notes', 'stand-up notes', '2026-12-30', '09:00'],
  ['every day 08:30 read the inbox', 'read the inbox', '2026-12-30', '08:30', { repeat: 'daily' }],
  ['every weekday 8:30 read the inbox', 'read the inbox', '2026-12-30', '08:30', { repeat: 'weekly', days: [1, 2, 3, 4, 5] }],
  ['every Friday 16:00 send the hours until 30 June 2027', 'send the hours', '2027-01-01', '16:00', { repeat: 'weekly', days: [5], until: '2027-06-30' }],
  ['every mon, wed and fri gym', 'gym', '2026-12-30', '09:00', { repeat: 'weekly', days: [1, 3, 5] }],
  ['pay the rent on the 31st of every month at 10:00', 'pay the rent', '2026-12-31', '10:00', { repeat: 'monthly', dom: 31 }],
  ['every month on the 1st pay the rent', 'pay the rent', '2027-01-01', '09:00', { repeat: 'monthly', dom: 1 }],
  ['every year on 1 March look at the prices', 'look at the prices', '2027-03-01', '09:00', { repeat: 'yearly', mon: 3, dom: 1 }],
  ['every 24 December buy a present', 'buy a present', '2027-12-24', '09:00', { repeat: 'yearly', mon: 12, dom: 24 }],
  ['every week call the shop', 'call the shop', '2026-12-30', '09:00', { repeat: 'weekly', days: [3] }],
  // words that belong to the text stay there
  ['tomorrow read the Sunday paper to Mum', 'read the Sunday paper to Mum', '2026-12-30', '09:00'],
  ['tomorrow buy cream for the sun', 'buy cream for the sun', '2026-12-30', '09:00'],
  ['sat nav update', 'sat nav update', '2026-12-30', '09:00', { read: false }],
  ['tomorrow pay invoice 9.30', 'pay invoice 9.30', '2026-12-30', '09:00'],
  ['tomorrow ask May about the flat', 'ask May about the flat', '2026-12-30', '09:00'],
  ['31/02 nonsense', '31/02 nonsense', '2026-12-30', '09:00', { read: false }],
  ['25:00 nonsense', '25:00 nonsense', '2026-12-30', '09:00', { read: false }],
];
test('reading a line', () => {
  for (const [line, text, date, time, more = {}] of LINES) {
    const r = D.parseLine(line, NOW), want = { text, date, time, repeat: 'once', until: '', read: true, ...more };
    for (const k of Object.keys(want)) assert.deepStrictEqual(r[k], want[k], `${line}: ${k}`);
    // what was read is always something that can be saved
    assert.doesNotThrow(() => D.clean(r, NOW), line);
  }
});
test('a way of repeating that is not known is said, never taken for one time in silence', () => {
  for (const l of ['every 2 weeks water the plants', 'every other day run', 'pay every first monday', 'each quarter report']) assert.match(D.parseLine(l, NOW).note, /does not know this way/, l);
  assert.strictEqual(D.parseLine('every day run', NOW).note, '');
});
test('today at a time that has passed stays today: the form must refuse it, not move it in silence', () => {
  const r = D.parseLine('today 9:00 send it', NOW);
  assert.strictEqual(r.date, '2026-12-29'); assert.ok(D.at(r.date, r.time) < NOW);
});
test('any line gives something, quickly', () => {
  for (const l of ['', '   ', 'every', 'at', 'on the', '99999999999999999999 am', 'until', 'every until 5', 'a'.repeat(5000), 'monday '.repeat(300), 'every monday and '.repeat(100), '(((', '\\']) {
    const t0 = Date.now(), r = D.parseLine(l, NOW); assert.ok(D.isDay(r.date) && D.isTime(r.time), l.slice(0, 30)); assert.ok(Date.now() - t0 < 500, l.slice(0, 30));
  }
});

test('words', () => {
  const t = (r) => D.repeatText({ until: '', ...r });
  assert.strictEqual(t({ repeat: 'weekly', days: [1, 2, 3, 4, 5] }), 'Every weekday, Mon to Fri');
  assert.strictEqual(t({ repeat: 'weekly', days: [0, 1, 3] }), 'Every Mon, Wed and Sun');
  assert.strictEqual(t({ repeat: 'weekly', days: [5], until: '2027-06-30' }), 'Every Friday, until 30 June 2027');
  assert.strictEqual(t({ repeat: 'monthly', dom: 31 }), 'Every month on the 31st, or on its last day');
  assert.strictEqual(t({ repeat: 'monthly', dom: 12 }), 'Every month on the 12th');
  assert.strictEqual(t({ repeat: 'yearly', mon: 3, dom: 1 }), 'Every year on 1 March');
  assert.deepStrictEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 30].map(D.ordinal).join(' '), '1st 2nd 3rd 4th 11th 12th 13th 21st 22nd 23rd 30th');
  assert.strictEqual(D.dayLong('2026-12-30'), 'Wed 30 December 2026');
  assert.strictEqual(D.dayNear('2027-01-01', NOW), 'Fri 1 Jan');
  assert.strictEqual(D.dayNear('2027-12-01', NOW), 'Wed 1 Dec 2027');
});
