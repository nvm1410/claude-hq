// The manager's to-do list: what only the manager can do (press a button, decide, sign in, top up a wallet). The Team
// Lead fills it with todo_add / todo_update / todo_finish; in the drawer (src/renderer/todo.js) the manager ticks an item
// (done) or removes it ("I don't want to do this"), and the Team Lead is told. Stored in <userData>/todos.json; finished
// and removed items stay there (the last KEEP_DONE of each), so both can be taken back and todo_list can show them.
// A removed item has `removed: true` AND doneAt: 0.18.0 and older know only doneAt and would show it as open again.
// Whether the Team Lead was told about a removal is in `removalTold`, not in `told`, which an older version would report
// as "ticked as done".
// An item with `showOn` (a local date, 2027-01-31) that is still to come is postponed: folded away in the drawer, out of the
// number on the button, and back by itself on that day. 0.22.0 and older don't know the field: there it is simply open.
// What the drawer also shows is not stored here: "needs you" lines come from the board cards (a skipped one:
// src/skipped.js) and the waiting prompts from the sessions' screens (src/prompt-watch.js), and go away with them.
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');
const { cleanCtl } = require('./safe-text');

const KEEP_DONE = 100, MAX_OPEN = 100, TEXT_MAX = 500, RECENT = 12;
const day = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const line = (v, max) => cleanCtl(String(v == null ? '' : v)).replace(/\s+/g, ' ').trim().slice(0, max);

const isRemoved = (x) => !!(x.doneAt && x.removed);
const sameText = (a, b) => a.toLowerCase() === b.toLowerCase();
// goes last, in its own group: what the Team Lead marked (optional: true / false), else what the text starts with
const isOptional = (x) => (typeof x.optional === 'boolean' ? x.optional : /^(?:optional(?:ly)?|no hurry)\b/i.test(x.text));

const pad = (n) => String(n).padStart(2, '0');
const localDay = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const isLater = (x, now) => !!x.showOn && x.showOn > localDay(now);
// '' or null: show it now. Otherwise a day after today and within two years, or it would be lost out of sight
function showOnDay(v, now = Date.now()) {
  const s = String(v == null ? '' : v).trim(); if (!s) return '';
  const d = new Date(s + 'T12:00:00');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || localDay(d) !== s) throw new Error(`"${s.slice(0, 40)}" is not a date. Write it as year-month-day, e.g. ${localDay(now + 7 * 864e5)}.`);
  if (s <= localDay(now)) throw new Error(`${s} is not after today (${localDay(now)}). Leave the date out to show the item now.`);
  if (d.getTime() > now + 731 * 864e5) throw new Error(`${s} is more than two years away.`);
  return s;
}

function createTodos(dataDir, log = () => {}) {
  const FILE = path.join(dataDir, 'todos.json');
  let items = [];
  // a damaged file is kept aside (todos.json.bad-<time>); one that cannot be read right now is never written over
  const loaded = loadJson(FILE, { log, isValid: (o) => !!o && typeof o === 'object' && Array.isArray(o.items) });
  const locked = loaded.status === 'unreadable' || (loaded.status === 'damaged' && !loaded.bad);
  if (loaded.status === 'ok') items = loaded.data.items.filter((x) => x && typeof x.id === 'string' && typeof x.text === 'string');

  function writable() { if (locked) throw new Error('The to-do list file (todos.json) could not be read when Claude HQ started, so changes are not saved. Restart Claude HQ once the file can be read.'); }
  function save() {
    const last = (removed) => closed().filter((x) => isRemoved(x) === removed).slice(0, KEEP_DONE);
    const keep = new Set([...last(false), ...last(true)]);
    items = items.filter((x) => !x.doneAt || keep.has(x));
    atomicWrite(FILE, JSON.stringify({ version: 1, items }, null, 2));
  }
  const closed = () => items.filter((x) => x.doneAt).sort((a, b) => b.doneAt - a.doneAt);
  const byId = (id) => items.find((x) => x.id.toLowerCase() === String(id || '').trim().toLowerCase()) || null;
  function need(id) { const x = byId(id); if (!x) throw new Error(`No to-do item has id ${id}. Use todo_list.`); return x; }

  // the manager removed this very text: it does not come back by itself
  function refuseRemoved(t) {
    const x = items.find((y) => isRemoved(y) && sameText(y.text, t));
    if (x) throw new Error(`The manager removed this from their to-do list (${day(x.doneAt)}): they don't want to do it. Don't add it again. If something depends on it, tell them so once.`);
  }

  // session: { id, name } of the tab it is about, or null; optional: true / false, or not given (then the text decides)
  // showOn: the day it comes back, or nothing
  function add({ text, project, session, optional, showOn }, by) {
    writable();
    const later = showOnDay(showOn);
    const t = line(text, TEXT_MAX);
    if (!t) throw new Error('Give text: what the manager has to do.');
    const open = items.filter((x) => !x.doneAt);
    const same = open.find((x) => sameText(x.text, t));
    if (same) throw new Error(`Already on the list: [${same.id}] ${same.text}${isLater(same) ? ` (postponed: shown again on ${same.showOn})` : ''}`);
    refuseRemoved(t);
    if (open.length >= MAX_OPEN) throw new Error(`The list has ${open.length} open items already: finish some first.`);
    const x = { id: 'T' + crypto.randomBytes(2).toString('hex'), text: t, project: line(project, 80), session: session || null, createdAt: Date.now(), createdBy: by, doneAt: null, doneBy: null, ...(typeof optional === 'boolean' ? { optional } : {}), ...(later ? { showOn: later } : {}) };
    while (byId(x.id)) x.id = 'T' + crypto.randomBytes(3).toString('hex');
    items.push(x); save();
    return x;
  }
  function update(id, p) {
    writable();
    const x = need(id);
    if (isRemoved(x)) throw new Error(`[${x.id}] was removed by the manager: they don't want to do it.`);
    if (x.doneAt) throw new Error(`[${x.id}] is already done.`);
    const later = p.showOn == null ? null : showOnDay(p.showOn);
    if (p.text != null) { const t = line(p.text, TEXT_MAX); if (!t) throw new Error('text is empty.'); refuseRemoved(t); x.text = t; }
    if (typeof p.optional === 'boolean') x.optional = p.optional;
    if (p.project != null) x.project = line(p.project, 80);
    if (p.session !== undefined) x.session = p.session;
    if (later) x.showOn = later; else if (later === '') delete x.showOn;
    x.updatedAt = Date.now(); save();
    return x;
  }
  // told: the Team Lead knows about it (it finished it itself, or HQ told it that the manager ticked it)
  // via: 'phone' when the manager ticked it there
  function finish(id, by, { told = true, note = '', via = '' } = {}) {
    writable();
    const x = need(id);
    if (x.doneAt) return { item: x, already: true };
    x.doneAt = Date.now(); x.doneBy = by; x.told = told; if (note) x.note = line(note, 300); if (via) x.doneVia = via;
    save();
    return { item: x, already: false };
  }
  // the manager does not want to do it
  function remove(id) {
    writable();
    const x = need(id);
    if (x.doneAt) return { item: x, already: true };
    x.doneAt = Date.now(); x.doneBy = 'manager'; x.removed = true; x.told = true; x.removalTold = false;
    save();
    return { item: x, already: false };
  }
  // the manager takes a tick or a removal back; true if the Team Lead had been told
  function reopen(id) {
    writable();
    const x = need(id); if (!x.doneAt) return false;
    const same = items.find((y) => !y.doneAt && sameText(y.text, x.text));
    if (same) throw new Error('The same item is on your list already.');
    const told = isRemoved(x) ? x.removalTold !== false : x.told;
    x.doneAt = null; x.doneBy = null; delete x.told; delete x.removed; delete x.removalTold; delete x.doneVia; save();
    return told;
  }
  const untold = () => items.filter((x) => x.doneAt && !x.removed && x.told === false);
  const untoldRemoved = () => items.filter((x) => isRemoved(x) && x.removalTold === false);
  function markTold(list) { for (const x of list) if (isRemoved(x)) x.removalTold = true; else x.told = true; save(); }

  const open = () => items.filter((x) => !x.doneAt);
  const about = (x) => [x.project, x.session && `session "${x.session.name}"`].filter(Boolean).join(', ');
  function listText(withDone) {
    const all = open(), row = (x) => `- [${x.id}] ${x.text}${about(x) ? ` (${about(x)})` : ''} - added ${day(x.createdAt)}`;
    const now = all.filter((x) => !isLater(x)), L = now.filter((x) => !isOptional(x)).map(row), O = now.filter(isOptional).map(row);
    const P = all.filter((x) => isLater(x)).sort((a, b) => (a.showOn < b.showOn ? -1 : 1)).map((x) => `${row(x)}, shown again on ${x.showOn}${isOptional(x) ? ', optional' : ''}`);
    let s = all.length ? `The manager's to-do list, ${all.length} open:${L.length ? '\n' + L.join('\n') : ''}${O.length ? '\nOptional, no hurry (shown last):\n' + O.join('\n') : ''}${P.length ? '\nPostponed (folded away until their day, not in the number on the button):\n' + P.join('\n') : ''}` : 'The manager\'s to-do list is empty.';
    const X = closed().filter(isRemoved);
    if (!withDone && X.length) s += `\n\n${X.length} removed by the manager (they don't want to do them); done: true lists them.`;
    if (withDone) {
      const D = closed().filter((x) => !isRemoved(x)).slice(0, 20);
      s += D.length ? '\n\nDone lately:\n' + D.map((x) => `- [${x.id}] ${x.text} - ${x.doneBy === 'manager' ? 'ticked by the manager' : 'finished by ' + x.doneBy} ${day(x.doneAt)}`).join('\n') : '\n\nNothing done yet.';
      if (X.length) s += '\n\nRemoved by the manager: they don\'t want to do these, so don\'t add them again:\n' + X.slice(0, 20).map((x) => `- [${x.id}] ${x.text} - removed ${day(x.doneAt)}`).join('\n');
    }
    return s;
  }
  return { add, update, finish, remove, reopen, untold, untoldRemoved, markTold, open, byId, listText, file: FILE,
    snapshot: () => open().map((x) => ({ ...x, optional: isOptional(x) })),
    // the drawer's "Recently finished"
    recent: () => closed().slice(0, RECENT).map((x) => ({ id: x.id, text: x.text, project: x.project, doneAt: x.doneAt, doneBy: x.doneBy, doneVia: x.doneVia || '', removed: isRemoved(x) })) };
}

// ------------------------------------------------------------ what the Team Lead is told (main.js types it)
const HQ = '[Claude HQ, automatic] ';
const quote = (x) => `[${x.id}] "${x.text}"${x.session ? ` (session "${x.session.name}")` : x.project ? ` (${x.project})` : ''}`;
const NOT_WANTED = 'Don\'t add it to the list again or ask for it another way. If something depends on it, say so once.';
// ticked, removed: items; skipped: [{ name, text, lead }] what board cards ask and the manager skipped. '' if nothing
function closedNote({ ticked = [], removed = [], skipped = [] }) {
  const out = [];
  if (ticked.length) out.push(`The manager ticked ${ticked.length === 1 ? 'an item' : ticked.length + ' items'} off their to-do list as done: ${ticked.map(quote).join('; ')}. Go on with what was waiting for it.`);
  if (removed.length) out.push(`The manager removed ${removed.length === 1 ? 'an item' : removed.length + ' items'} from their to-do list because they don't want to do ${removed.length === 1 ? 'it' : 'them'} (not done): ${removed.map(quote).join('; ')}.`);
  if (skipped.length) out.push(`The manager skipped what ${skipped.map((s) => `${s.lead ? 'your own board card' : `the board card of "${s.name}"`} asks of them: "${s.text}"`).join('; and what ')}. They don't want to do it (not done), and it stays hidden until that card asks for something different.${skipped.some((s) => !s.lead) ? ' Tell that session if it waits for this.' : ''}`);
  if (removed.length || skipped.length) out.push(NOT_WANTED);
  return out.length ? HQ + out.join(' ') : '';
}
// was: the item as it was before the manager brought it back
function reopenedNote(was) {
  return HQ + (was.removed ? `The manager took back the removal of their to-do item ${quote(was)}: they will do it after all, and it is open again.`
    : was.doneBy === 'manager' ? `The manager took back the tick on their to-do item ${quote(was)}: it is open again.`
    : `The manager put ${quote(was)} back on their to-do list (it was finished by ${was.doneBy}): it is open again.`);
}
const unskippedNote = (s) => HQ + `The manager took back skipping what ${s.lead ? 'your own board card' : `the board card of "${s.name}"`} asks: "${s.text}". They see it on their to-do list again.`;

module.exports = { createTodos, closedNote, reopenedNote, unskippedNote, isOptional, isLater, localDay, TEXT_MAX };
