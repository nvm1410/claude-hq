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
  ['on 25/6/2027 renew the passport', 'renew the passport', '2027-06-25', '09:00'],
  // a weekday with its date, as HQ writes it, at both ends
  ['wed 30 dec 10:00 call the bank', 'call the bank', '2026-12-30', '10:00', { note: '' }],
  ['friday 1 january 10:00 call', 'call', '2027-01-01', '10:00', { note: '' }],
  ['call the bank on Wednesday, 30 December at 10:00', 'call the bank', '2026-12-30', '10:00', { note: '' }],
  // a clock time next to a part of the day
  ['tomorrow evening at 7 call mum', 'call mum', '2026-12-30', '19:00', { note: '' }],
  ['call at 7 tomorrow evening', 'call', '2026-12-30', '19:00', { note: '' }],
  ['tonight at 8 film', 'film', '2026-12-29', '20:00', { note: '' }],
  ['tomorrow afternoon 3:30 x', 'x', '2026-12-30', '15:30', { note: '' }],
  ['tomorrow evening 19:30 x', 'x', '2026-12-30', '19:30', { note: '' }],
  ['tomorrow evening 7 pm x', 'x', '2026-12-30', '19:00', { note: '' }],
  ['tomorrow morning 9:30 x', 'x', '2026-12-30', '09:30', { note: '' }],
  ['in 2 hours 30 minutes check the oven', 'check the oven', '2026-12-29', '16:30', { note: '' }],
  ['in an hour and a half check the oven', 'check the oven', '2026-12-29', '15:30', { note: '' }],
  ['tmr 9:00 call the bank', 'call the bank', '2026-12-30', '09:00', { note: '' }],
  ['call the bank tomorow at 9:00', 'call the bank', '2026-12-30', '09:00', { note: '' }],
  ["tomorrow 9 o'clock stand-up", 'stand-up', '2026-12-30', '09:00', { note: '' }],
  ['tomorrow at nine o\u2019clock stand-up', 'stand-up', '2026-12-30', '09:00', { note: '' }],
  ['tomorrow half past nine call', 'call', '2026-12-30', '09:30', { note: '' }],
  ['quarter to 1 pm tomorrow lunch', 'lunch', '2026-12-30', '12:45', { note: '' }],
  // no end without a repeat: the words are kept
  ['tomorrow 9:00 wait for Anna until friday', 'wait for Anna until friday', '2026-12-30', '09:00', { note: '' }],
  ['tomorrow call once', 'call once', '2026-12-30', '09:00', { note: '' }],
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
test('what HQ is not sure of it says, with the field to look at; a day that can mean two is asked for', () => {
  for (const [l, re, field, more = {}] of [
    ['thursday 30 dec x', /^30 December 2026 is a Wednesday, not a Thursday/, 'date', { date: '2026-12-30' }], ['tomorrow, fri 1 jan x', /^Tomorrow is Wed 30 Dec, not Fri 1 Jan/, 'date', { date: '2027-01-01' }],
    ['12/31 pay rent', /^Is "12\/31" day\/month or month\/day/, 'date', { date: '', text: 'pay rent' }], ['pay rent 1/2', /^Is "1\/2"/, 'date', { date: '' }], ['on 5/6/2027 x', /^Is "5\/6\/2027"/, 'date', { date: '' }], ['every 1/2 x', /^Is "1\/2"/, 'date', { date: '', repeat: 'yearly' }],
    ['every day 9:00 x until 1/2', /last day under Ends/, 'until', { until: '' }], ['every friday x until thu 30 june 2027', /^30 June 2027 is a Wednesday/, 'until', { until: '2027-06-30' }], ['every day x until next week', /could not read the end/, 'until', { until: '', text: 'x until next week' }],
    ['call the bank', /^No day or time found, so this is the next 09:00/, 'date'], ['at midnight x', /^No day or time/, 'date'], ['tomorro 9:00 x', /^No day or time/, 'date'], ['31/02 x', /^No day or time/, 'date'],
    ['tonight at 1 x', /^"night" and 01:00 do not fit/, 'time', { time: '01:00' }], ['tomorrow morning 15:00 x', /^"morning" and 15:00/, 'time', { time: '15:00' }],
    ['tomorrow 12/31 x', /may still stand in the text/, 'text'], ['9:00 send it mon', /may still stand/, 'text'], ['tomorrow 9:00 10:00 x', /may still stand/, 'text'], ['every 2 weeks x', /does not know this way/, 'kind'],
  ]) { const r = D.parseLine(l, NOW); assert.match(r.note, re, l); assert.strictEqual(r.field, field, l); for (const k of Object.keys(more)) assert.strictEqual(r[k], more[k], `${l}: ${k}`); }
  for (const l of ['31/12 x', '5/5 x', '24.12.2027 x', 'tomorrow buy cream for the sun', 'tomorrow read chapter 4', 'every day run']) assert.strictEqual(D.parseLine(l, NOW).note, '', l);
});
test('every form in which HQ writes a day, a time or a repeat is read back as the same', () => {
  let n = 0; const same = (l, want) => { n++; for (const [line, text] of [[l + ' call the bank', 'call the bank'], ['call the bank ' + l.replace(/[.]$/, ''), 'call the bank']]) { const r = D.parseLine(line, NOW); for (const [k, v] of Object.entries({ note: '', text, until: '', ...want })) assert.deepStrictEqual(r[k], v, `${line}: ${k}`); } };
  for (let i = 0; i < 364; i++) {
    const d = D.addDays('2026-12-29', i), time = i % 2 ? '10:00' : '16:30', once = { date: d, time, repeat: 'once' }, w = D.dayWord(d, NOW);
    for (const f of [D.dayText, D.dayYear, D.dayLong, (x) => D.dayNear(x, NOW), (x) => D.dayText(x).replace(/^\S+ /, ''), (x) => x]) { // the last two: "Skip 1 Jan", the tools
      same(`${f(d)}, ${time}`, once); same(`${f(d)} ${time}`, once); if (w && f(d) !== d) same(`${w}, ${f(d)}, ${time}`, once);
    }
  }
  for (const time of ['00:00', '00:05', '09:00', '12:00', '23:59']) same('Thu 31 Dec, ' + time, { date: '2026-12-31', time });
  for (const u of ['', '2027-06-30', '2028-02-29']) for (const x of [{ repeat: 'daily' }, { repeat: 'weekly', days: [1, 2, 3, 4, 5] }, { repeat: 'weekly', days: [0, 6] }, { repeat: 'weekly', days: [0, 1, 3] }, ...[0, 1, 2, 3, 4, 5, 6].map((k) => ({ repeat: 'weekly', days: [k] })),
    ...Array.from({ length: 31 }, (_, k) => ({ repeat: 'monthly', dom: k + 1 })), { repeat: 'yearly', mon: 2, dom: 29 }, { repeat: 'yearly', mon: 3, dom: 1 }, { repeat: 'yearly', mon: 12, dom: 31 }]) {
    const r = D.clean({ ...x, time: '10:00', until: u }, NOW), says = `First time: ${D.dayLong(r.date)}, 10:00. ${D.repeatText(r)}.`; // the sentence of the form
    for (const l of [`${says} call the bank`, `${D.repeatText(r)} 10:00 call the bank`]) { n++; const y = D.parseLine(l, NOW); assert.strictEqual(y.note, '', l); assert.deepStrictEqual(D.clean(y, NOW), r, l); assert.strictEqual(y.text, 'call the bank', l); }
  }
  const one = D.parseLine('Tomorrow, Wed 30 December 2026, 10:00. Once. call the bank', NOW); assert.deepStrictEqual([one.date, one.time, one.text, one.note], ['2026-12-30', '10:00', 'call the bank', '']);
  assert.ok(n > 4000, String(n));
});
test('today at a time that has passed stays today: the form must refuse it, not move it in silence', () => {
  const r = D.parseLine('today 9:00 send it', NOW);
  assert.strictEqual(r.date, '2026-12-29'); assert.ok(D.at(r.date, r.time) < NOW); assert.strictEqual(D.parseLine('tue 29 dec 9:00 send it', NOW).date, '2026-12-29');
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
