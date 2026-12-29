// The manager's reminders: a text, a day, a time and perhaps a repeat (src/reminder-dates.js). When one is due the manager
// gets one Windows notification, a push message on the phone if that is switched on (src/reminder-push.js), and a line in
// the to-do drawer until it is ticked. The section in the side panel is src/renderer/reminders.js.
// A reminder is only a message to the manager. Nothing here may type into a session, start, send or approve anything
// (test/reminders.test.js guards that): this module gets no such function.
//
// Stored in <userData>/reminders.json, with the last good copy next to it (reminders.last-good.json), which is used when the
// file is broken. 0.24.0 and older know neither file and leave both alone.
//
// What an item remembers, besides what D.clean gives:
//   settled  every occurrence up to this day is dealt with (ticked, or before it was made)
//   seen     the newest occurrence that came due. It is due while seen > settled. An occurrence is known by its day, so a
//            clock that is set back brings none a second time
//   told     the due one that was announced ("2026-12-30 09:00")
//   missed   how many came due while Claude HQ was not running, missedLast: { day, time } of the newest
//   skip     days that are left out
//   later    { date, time, due }: the due one was put off to that moment, this one time
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, loadItems } = require('./fsutil');
const { cleanCtl } = require('./safe-text');
const D = require('./reminder-dates');

const TEXT_MAX = 300, MAX_ITEMS = 200, KEEP_DONE = 60, KEEP_DONE_MS = 30 * 864e5;
const LATE_MS = 3 * 60_000;      // noticed later than this: it was missed (a restart for an update takes less)
const BACK_MS = 26 * 36e5;       // the clock went back by more than a journey can explain: what the wrong clock wrote is dropped
const line = (v, max) => cleanCtl(/^(string|number)$/.test(typeof v) ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, ''); // never half an emoji
const WHEN = ['date', 'time', 'repeat', 'days', 'dom', 'mon', 'until'];
const when = (r) => Object.fromEntries(WHEN.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
const plain = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

// an entry of the file, checked field by field, or null
function fix(x) {
  if (!plain(x) || typeof x.id !== 'string' || !/^[A-Za-z0-9]{1,12}$/.test(x.id) || typeof x.text !== 'string') return null;
  const int = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
  if (!D.isDay(x.date) || !D.isTime(x.time) || !D.REPEATS.includes(x.repeat) || (x.until && !D.isDay(x.until))) return null;
  if (x.repeat === 'weekly' && !(Array.isArray(x.days) && x.days.length && x.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) return null;
  if (/^(monthly|yearly)$/.test(x.repeat) && !int(x.dom, 31)) return null;
  if (x.repeat === 'yearly' && !int(x.mon, 12)) return null;
  const text = line(x.text, TEXT_MAX); if (!text) return null;
  const dayOr = (v) => (D.isDay(v) ? v : ''), at = (o) => (plain(o) && D.isDay(o.day) && D.isTime(o.time) ? { day: o.day, time: o.time } : null);
  const r = { id: x.id, text, ...when(x), until: x.until || '', by: line(x.by, 80), lead: x.lead === true, createdAt: Number(x.createdAt) || 0,
    settled: dayOr(x.settled) || D.addDays(x.date, -1), seen: dayOr(x.seen), told: typeof x.told === 'string' ? x.told.slice(0, 20) : '',
    missed: Number.isInteger(x.missed) && x.missed > 0 ? x.missed : 0, missedLast: at(x.missedLast), skip: Array.isArray(x.skip) ? x.skip.filter(D.isDay) : [] };
  if (plain(x.later) && D.isDay(x.later.date) && D.isTime(x.later.time)) r.later = { date: x.later.date, time: x.later.time, due: x.later.due === true };
  return r;
}
function fixDone(x) {
  if (!plain(x) || typeof x.key !== 'string' || typeof x.text !== 'string' || !Number.isFinite(x.at)) return null;
  const undo = plain(x.undo) ? fix(x.undo) : null;
  return undo ? { key: x.key, id: undo.id, text: line(x.text, TEXT_MAX), day: D.isDay(x.day) ? x.day : '', time: D.isTime(x.time) ? x.time : '', at: x.at, how: x.how === 'removed' ? 'removed' : 'done', via: x.via === 'phone' ? 'phone' : '', undo } : null;
}

function createReminders(dataDir, log = () => {}, { now = Date.now } = {}) {
  const FILE = path.join(dataDir, 'reminders.json'), COPY = path.join(dataDir, 'reminders.last-good.json');
  let items = [], done = [], note = null, notSaved = false;

  // ------------------------------------------------------------ file
  const got = loadItems(FILE, { log, fix });
  const locked = got.locked;
  const doneOf = (d) => (d && Array.isArray(d.done) ? d.done.map(fixDone).filter(Boolean) : []);
  if (got.data) { items = got.data.items; done = doneOf(got.data); }
  if (!got.data || got.dropped) {
    const copy = loadItems(COPY, { log, fix });
    if (!got.data && copy.data) {
      items = copy.data.items; done = doneOf(copy.data);
      note = { kind: locked ? 'locked' : 'copy' };
      log('reminders: the last good copy is used,', items.length, 'reminders');
    } else if (!got.data && copyBroken(copy)) note = { kind: 'lost' };
    else if (got.dropped) { // the same entries are whole in the copy: take them from there
      const have = new Set([...items.map((x) => x.id), ...done.map((x) => x.id)]), back = copy.data ? copy.data.items.filter((x) => !have.has(x.id)) : [];
      items.push(...back);
      const n = got.dropped - back.length; if (n > 0) note = { kind: 'dropped', n };
    }
  }
  if (locked) note = { kind: 'locked' };
  function copyBroken(copy) { const fs = require('fs'); return copy.locked || fs.readdirSync(dataDir).some((f) => /^reminders(\.last-good)?\.json\.bad-/.test(f)); }
  const seenIds = new Set(); items = items.filter((x) => !seenIds.has(x.id) && seenIds.add(x.id)); // two of one id: the first
  if (!locked && (note || got.dropped)) try { save(); } catch (e) { log('reminders: not saved,', e.message); }

  function save() {
    if (locked) throw new Error('The reminders file could not be read when Claude HQ started, so changes are not saved. Restart Claude HQ once the file can be read.');
    done = done.filter((x) => now() - x.at < KEEP_DONE_MS).slice(0, KEEP_DONE);
    const text = JSON.stringify({ version: 1, items, done }, null, 2);
    atomicWrite(FILE, text); // whole on the disk before the copy is touched, so one of the two is always good
    try { atomicWrite(COPY, text); } catch (e) { log('reminders: the copy was not written,', e.message); }
    notSaved = false;
  }
  // a change by a person: when it can't be saved it did not happen
  function change(fn) {
    const before = JSON.stringify({ items, done });
    try {
      const r = fn();
      try { save(); } catch (e) { if (locked) throw e; log('reminders: a change was not saved,', e.message); throw new Error('Claude HQ can\'t write the file with your reminders, so nothing was changed. Is the disk full?'); }
      return r;
    } catch (e) { ({ items, done } = JSON.parse(before)); throw e; }
  }
  // what look() could not save (a full disk): tried again at every look and at the end. -> is it saved now
  function saveAgain() { if (!notSaved || locked) return false; try { save(); log('reminders: saved again'); return true; } catch { return false; } }

  // ------------------------------------------------------------ when
  const byId = (id) => items.find((x) => x.id.toLowerCase() === String(id || '').trim().toLowerCase()) || null;
  function need(id) { const x = byId(id); if (!x) throw new Error('That reminder is not there any more.'); return x; }
  const dueOf = (r) => (r.later ? (r.later.due ? { day: r.later.date, time: r.later.time } : null) : r.seen > r.settled ? { day: r.seen, time: r.time } : null);
  const keyOf = (d) => d.day + ' ' + d.time;
  const reached = (r) => (r.seen > r.settled ? r.seen : r.settled);
  function nextDay(r) { let d = D.after(r, reached(r)); while (d && r.skip.includes(d)) d = D.after(r, d); return d; }
  const nextOf = (r) => { if (r.later && !r.later.due) return { day: r.later.date, time: r.later.time, moved: true }; const d = nextDay(r); return d ? { day: d, time: r.time } : null; };

  // Everything up to now is dealt with: for a new or changed schedule, whose earlier days were never promised
  function settle(r) {
    const gone = D.past(r, '', now());
    r.settled = gone.length ? gone[gone.length - 1] : D.addDays(r.date, -1);
    r.seen = ''; r.told = ''; r.missed = 0; r.missedLast = null; r.skip = []; delete r.later;
  }

  // Looks at the clock. -> { fresh: [what the manager must be told now], changed }. announce false (the PC is locked): what
  // came due is on the list and in the numbers, and is told by the first look with announce true.
  function look({ announce = true } = {}) {
    const t = now(); let changed = false;
    for (const r of items) {
      const limit = D.localDay(t + BACK_MS);
      if (r.settled > limit || r.seen > limit) {
        const gone = D.past(r, '', t), last = gone[gone.length - 1] || D.addDays(r.date, -1);
        if (r.settled > last) { r.settled = last; changed = true; }
        if (r.seen > last) { r.seen = last > r.settled ? last : ''; r.told = r.seen ? keyOf({ day: r.seen, time: r.time }) : ''; r.missed = 0; r.missedLast = null; changed = true; }
      }
      const came = D.past(r, reached(r), t).filter((d) => !r.skip.includes(d));
      if (came.length) {
        const late = came.filter((d) => t - D.at(d, r.time) > LATE_MS), last = came[came.length - 1];
        if (late[late.length - 1] === last) { r.missed += late.length; r.missedLast = { day: last, time: r.time }; } else { r.missed = 0; r.missedLast = null; }
        r.seen = last; delete r.later; changed = true;
      } else if (r.later && !r.later.due && D.at(r.later.date, r.later.time) <= t) {
        r.later.due = true; changed = true;
        if (t - D.at(r.later.date, r.later.time) > LATE_MS) { r.missed = 1; r.missedLast = { day: r.later.date, time: r.later.time }; } else { r.missed = 0; r.missedLast = null; }
      }
    }
    const fresh = [];
    if (announce) for (const r of items) {
      const d = dueOf(r); if (!d || r.told === keyOf(d)) continue;
      r.told = keyOf(d); changed = true;
      fresh.push({ id: r.id, text: r.text, ...d, missed: r.missed });
    }
    // saved before anybody is told: a crash in between must not tell it twice. A disk that refuses must not keep it back
    if (changed) try { save(); } catch (e) { if (!notSaved) log('reminders: not saved,', e.message); notSaved = true; }
    else changed = saveAgain(); // the warning goes away
    return { fresh, changed };
  }

  // ------------------------------------------------------------ changes
  const same = (a, b) => a.text.toLowerCase() === b.text.toLowerCase() && JSON.stringify(when(a)) === JSON.stringify(when(b));
  function checked(p) {
    const w = D.clean(p, now());
    if (w.repeat === 'once' && D.at(w.date, w.time) <= now()) throw new Error(`${D.dayYear(w.date)}, ${w.time} has passed. Choose a later time.`);
    return w;
  }
  function add(p, by, { lead = false } = {}) {
    const text = line(p.text, TEXT_MAX); if (!text) throw new Error('Write what you want to be reminded of.');
    const w = checked(p);
    if (items.length >= MAX_ITEMS) throw new Error(`There are ${items.length} reminders already. Remove some first.`);
    return change(() => {
      const r = { id: '', text, ...w, by: line(by, 80), lead: !!lead, createdAt: now(), settled: '', seen: '', told: '', missed: 0, missedLast: null, skip: [] };
      do r.id = 'M' + crypto.randomBytes(3).toString('hex'); while (byId(r.id));
      settle(r);
      if (!nextDay(r)) throw new Error('Its last day has passed.');
      const twin = items.find((x) => same(x, r)); if (twin) throw new Error(`That reminder is there already: ${twin.text}, ${sentence(twin)}`);
      items.push(r);
      return r;
    });
  }
  function update(id, p) {
    const old = need(id);
    const text = p.text == null ? old.text : line(p.text, TEXT_MAX); if (!text) throw new Error('Write what you want to be reminded of.');
    const given = WHEN.some((k) => p[k] !== undefined);
    // fields that are left out stay; those that belong to another kind of repeat, or to another first day, do not
    const base = when(old);
    if (p.repeat && p.repeat !== old.repeat) for (const k of ['days', 'dom', 'mon']) delete base[k];
    else if (p.date && p.date !== old.date) for (const k of ['dom', 'mon']) delete base[k];
    const merged = { ...base, ...Object.fromEntries(Object.entries(p).filter(([k, v]) => WHEN.includes(k) && v !== undefined)) };
    const moved = given && JSON.stringify(when(D.clean(merged, now()))) !== JSON.stringify(when(old));
    const w = moved ? checked(merged) : null;
    return change(() => {
      old.text = text;
      if (w) { for (const k of WHEN) delete old[k]; Object.assign(old, w); settle(old); if (!nextDay(old)) throw new Error('Its last day has passed.'); }
      return old;
    });
  }
  // what the undo of a tick needs is the item as it was
  function record(r, d, how, via) {
    done.unshift({ key: crypto.randomBytes(5).toString('hex'), id: r.id, text: r.text, day: d ? d.day : '', time: d ? d.time : '', at: now(), how, via, undo: JSON.parse(JSON.stringify(r)) });
  }
  function finish(id, via = '') {
    const r = need(id), d = dueOf(r); if (!d) throw new Error('That reminder is not due.');
    return change(() => {
      record(r, d, 'done', via);
      if (r.seen > r.settled) r.settled = r.seen;
      r.missed = 0; r.missedLast = null; delete r.later; r.skip = r.skip.filter((x) => x > r.settled);
      if (!nextDay(r)) items = items.filter((x) => x !== r);
      return r;
    });
  }
  function remove(id, via = '') {
    const r = need(id);
    return change(() => { record(r, dueOf(r) || nextOf(r), 'removed', via); items = items.filter((x) => x !== r); return r; });
  }
  // takes back a tick or a removal, as long as the schedule was not changed since
  function undo(key) {
    const x = done.find((y) => y.key === key); if (!x) throw new Error('That can no longer be taken back.');
    const r = byId(x.id);
    if (r && !same({ ...r, text: '' }, { ...x.undo, text: '' })) throw new Error('This reminder was changed since then.');
    if (r && done.some((y) => y.id === x.id && y.at > x.at)) throw new Error('Take back the newer one of this reminder first.');
    return change(() => {
      done = done.filter((y) => y !== x);
      const u = x.undo;
      if (!r) { if (items.length >= MAX_ITEMS) throw new Error('There are too many reminders. Remove some first.'); items.push(u); if (x.how === 'removed' && !dueOf(u) && u.repeat !== 'once') { const gone = D.past(u, reached(u), now()); if (gone.length) u.settled = gone[gone.length - 1]; } return u; }
      if (r.seen > u.seen) { r.settled = u.settled; delete r.later; } // it came again since: one line, with the newest time
      else Object.assign(r, { settled: u.settled, seen: u.seen, told: u.told, missed: u.missed, missedLast: u.missedLast }, u.later ? { later: u.later } : {});
      return r;
    });
  }
  // puts the due one off, this one time. to: 'hour' | 'evening' | 'tomorrow' | { date, time }
  function later(id, to) {
    const r = need(id); if (!dueOf(r)) throw new Error('That reminder is not due.');
    const t = now(), today = D.localDay(t);
    let l;
    if (to === 'hour') { const m = Math.ceil((t + 36e5) / 6e4) * 6e4; l = { date: D.localDay(m), time: D.localTime(m) }; }
    else if (to === 'evening') l = { date: today, time: D.EVENING };
    else if (to === 'tomorrow') l = { date: D.addDays(today, 1), time: D.DEFAULT_TIME };
    else { if (!plain(to) || !to.date || !to.time) throw new Error('Choose a day and a time.'); const c = D.clean({ date: to.date, time: to.time }, t); l = { date: c.date, time: c.time }; }
    if (D.at(l.date, l.time) <= t) throw new Error(`${D.dayText(l.date)}, ${l.time} has passed. Choose a later time.`);
    // its next regular time takes the place of a put-off one, so a later time than that would be dropped without a word
    const n = plain(to) && nextDay(r); if (n && D.at(n, r.time) < D.at(l.date, l.time)) throw new Error(`It comes again before that, on ${D.dayText(n)}, ${r.time}. Choose an earlier time, or tick this one.`);
    return change(() => { r.later = { ...l, due: false }; r.missed = 0; r.missedLast = null; r.told = ''; return r; });
  }
  function skip(id, day) {
    const r = need(id); if (r.repeat === 'once') throw new Error('It comes only once. Remove it instead.');
    if (r.skip.includes(day)) return r;
    if (nextDay(r) !== day) throw new Error('That is not its next day any more.');
    return change(() => { r.skip.push(day); if (!nextDay(r) && !dueOf(r) && !r.later) { r.skip.pop(); throw new Error('That is its last time. Remove it instead.'); } return r; });
  }
  function unskip(id, day) { const r = need(id); return change(() => { r.skip = r.skip.filter((d) => d !== day); return r; }); }

  // ------------------------------------------------------------ what others show
  const sentence = (r) => { const d = dueOf(r), n = nextOf(r), x = d || n; return (x ? `${D.dayLong(x.day)}, ${x.time}. ` : '') + D.repeatText(r) + '.'; };
  // short, and it changes with everything the manager can see of a due one: a phone may only decide on what it showed
  const rev = (r) => { const d = dueOf(r); return crypto.createHash('sha256').update(JSON.stringify([r.text, d && keyOf(d), r.missed])).digest('base64url').slice(0, 12); };
  const dues = () => items.filter(dueOf).map((r) => { const d = dueOf(r); return { id: r.id, text: r.text, ...d, at: D.at(d.day, d.time), key: r.id + ' ' + keyOf(d), missed: r.missed, repeat: D.repeatText(r), once: r.repeat === 'once', lead: r.lead ? r.by : '', rev: rev(r) }; }).sort((a, b) => a.at - b.at);
  // every time that is still to come until `end`, for the messages that are handed over in advance
  function upcoming(end) {
    const out = [], t = now();
    for (const r of items) {
      const put = (day, time) => { const at = D.at(day, time); if (at > t && at <= end) out.push({ id: r.id, text: r.text, day, time, at, key: r.id + ' ' + day + ' ' + time }); };
      if (r.later && !r.later.due) put(r.later.date, r.later.time);
      for (let d = nextDay(r), n = 0; d && n < 10 && D.at(d, r.time) <= end; d = D.after(r, d), n++) if (!r.skip.includes(d)) put(d, r.time);
    }
    return out.sort((a, b) => a.at - b.at);
  }
  function snapshot() {
    return {
      items: items.map((r) => ({ id: r.id, text: r.text, ...when(r), lead: r.lead ? r.by : '', due: dueOf(r), next: nextOf(r), missed: r.missed, missedLast: r.missedLast,
        skip: r.skip.filter((d) => d > reached(r) && D.at(d, r.time) > now()), repeatText: D.repeatText(r) })),
      done: done.map(({ undo, ...x }) => x), due: items.filter(dueOf).length, note, notSaved,
    };
  }
  function listText() {
    if (!items.length) return 'No reminders.';
    const row = (r) => { const d = dueOf(r), n = nextOf(r); return `[${r.id}] ${r.text}: ${d ? `DUE since ${D.dayYear(d.day)}, ${d.time}${r.missed > 1 ? ` (missed ${r.missed} times)` : ''}` : n ? `${D.dayYear(n.day)}, ${n.time}${n.moved ? ' (put off by the manager)' : ''}` : 'no day left'}. ${D.repeatText(r)}.${r.lead ? ` Set by ${r.by}.` : ''}`; };
    const sort = (r) => { const x = dueOf(r) || nextOf(r); return (dueOf(r) ? '0' : '1') + (x ? keyOf(x) : ''); };
    return `Now it is ${D.dayYear(D.localDay(now()))}, ${D.localTime(now())}.\n` + [...items].sort((a, b) => (sort(a) < sort(b) ? -1 : 1)).map(row).join('\n');
  }
  function closeNote() { note = null; }

  return { add, update, finish, remove, undo, later, skip, unskip, look, dues, upcoming, snapshot, listText, sentence, byId, rev, closeNote, saveAgain };
}

// the one Windows notification for everything that came due since the last look
function notice(fresh, now) {
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
  const missed = fresh.filter((x) => x.missed).length, one = fresh.length === 1 ? fresh[0] : null, today = D.localDay(now);
  if (one && !missed) return [`Reminder: ${cut(one.text, 120)}`, now - D.at(one.day, one.time) < 60_000 ? `Due now, ${one.time}` : one.day === today ? `Due today, ${one.time}` : `Due ${D.dayText(one.day)}, ${one.time}`];
  if (one) return [`Missed reminder: ${cut(one.text, 110)}`, `It was due ${one.day === today ? 'today' : D.dayText(one.day)}, ${one.time}.`];
  const rows = fresh.slice(0, 3).map((x) => cut(x.text, 60)).join('\n') + (fresh.length > 3 ? `\nand ${fresh.length - 3} more` : '');
  return [missed === fresh.length ? `${fresh.length} reminders came due while Claude HQ was not running` : `${fresh.length} reminders are due`, rows];
}

module.exports = { createReminders, notice, TEXT_MAX, MAX_ITEMS, LATE_MS };
