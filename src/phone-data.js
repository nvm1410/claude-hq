// What the phone page shows besides the cards: the to-do list, the waiting lessons, the plan usage, and the notes of a
// paired phone. Explicit lists of fields, like phoneSnapshot in main.js. The snapshot lies on the small server, so
// notes are never in it: they are read one at a time, on request (src/phone-actions.js), and never an archived one.
const { revOf } = require('./phone-actions');
const Usage = require('./usage');
const { isLater } = require('./todos');
const D = require('./reminder-dates');

const NOTE_MAX = 200_000; // characters of one note; the page says so when a note is longer
const todoRev = (x) => revOf(x.text, x.project || '');
// everything that counts for the decision: also the title, and the Team Lead's flag with its note ("don't approve this")
const lessonRev = (l) => revOf(l.title || '', !!l.flagged, l.flagNote || '', l.text || '', l.scope || '', l.folder || '', l.why || '', [...(l.replaces || [])].sort());

// The same lines as the drawer in Claude HQ (src/renderer/todo.js), in its order. tabs: [{ id, name, role }]; card(id):
// the board card as the manager sees it; prompts: Map tab id -> { since }; inApp(tab): Remote Control is on, so it can
// be answered there. What a prompt says is left out: it can hold a command or a path.
// Reminders go in the same lists, marked `remind`: a page from before 0.25.0 shows them as items, and its tick works
const NEXT_REMINDERS = 12;
function reminderRows(reminders, now) {
  if (!reminders) return { due: [], coming: [] };
  const due = reminders.dues().map((x) => ({ id: x.id, rev: x.rev, text: x.text, session: '', createdAt: null, project: `Reminder, due ${x.day === D.localDay(now) ? '' : D.dayText(x.day) + ', '}${x.time}`,
    remind: { day: x.day, time: x.time, missed: x.missed, repeat: x.repeat, by: x.lead } }));
  const s = reminders.snapshot().items.filter((x) => x.next && !x.due).map((x) => ({ text: `${x.next.time} ${x.text}`, showOn: x.next.day, remind: { text: x.text, time: x.next.time, repeat: x.repeatText } }));
  return { due, coming: s.sort((a, b) => (a.showOn + a.remind.time < b.showOn + b.remind.time ? -1 : 1)).slice(0, NEXT_REMINDERS) };
}
function todoPart({ tabs, card, prompts, items, recent, inApp, reminders, now = Date.now() }) {
  const rem = reminderRows(reminders, now);
  const who = (t) => ({ name: t.name, role: t.role });
  const item = (x) => ({ id: x.id, rev: todoRev(x), text: x.text, project: x.project || '', session: (x.session && x.session.name) || '', createdAt: x.createdAt });
  return {
    prompts: tabs.filter((t) => prompts.has(t.id)).map((t) => ({ ...who(t), since: prompts.get(t.id).since, app: !!inApp(t) })),
    needs: tabs.filter((t) => (card(t.id) || {}).needs).map((t) => ({ ...who(t), text: card(t.id).needs, at: card(t.id).updatedAt || null,
      ...(card(t.id).ready ? { ready: { headline: card(t.id).headline || '', yes: card(t.id).ready.yes, facts: card(t.id).ready.facts || '' } } : {}) })), // a page from before 0.24.0 shows the text
    items: [...rem.due, ...items.filter((x) => !x.optional && !isLater(x)).map(item)], optional: items.filter((x) => x.optional && !isLater(x)).map(item),
    later: [...items.filter((x) => isLater(x)).map((x) => ({ text: x.text, showOn: x.showOn })), ...rem.coming].sort((a, b) => (a.showOn < b.showOn ? -1 : a.showOn > b.showOn ? 1 : 0)), // postponed: to look at only
    recent: recent.slice(0, 8).map((x) => ({ text: x.text, doneAt: x.doneAt, how: x.removed ? 'removed by you' : x.doneBy === 'manager' ? 'ticked by you' + (x.doneVia ? ' on the ' + x.doneVia : '') : 'finished by ' + x.doneBy })),
  };
}

// percentages and reset times only. The page works out what is too old or past its reset by itself (its data can be
// older than HQ's), so nothing here changes by the minute
function usagePart(u, now = Date.now()) {
  const v = Usage.view(u, now);
  if (v.state !== 'ok') return { at: (u && u.at) || null, limits: [], reason: v.reason || 'No usage reading right now.' };
  return { at: u.at, staleMs: Usage.STALE_MS, reason: '', limits: u.data.limits.map((r) => ({ label: r.label, short: r.short, percent: Math.round(r.precise != null ? r.precise : r.percent),
    level: Usage.level(r.percent), resetsAt: r.resetsAt == null ? null : r.resetsAt, main: r.kind === 'session' || r.kind === 'weekly_all' })) };
}

function lessonsPart(list, folderName) {
  return list.filter((l) => l.status === 'proposed').map((l) => ({ id: l.id, rev: lessonRev(l), title: l.title || '', text: l.text || '', why: l.why || '', scope: l.scope,
    folder: folderName(l.folder), from: l.from || '', createdAt: l.createdAt || null, flagged: !!l.flagged, flagNote: l.flagNote || '',
    // a merge: what approving it deletes, as the Playbook shows it on the PC
    replaces: (l.replaces || []).map((id) => { const x = list.find((y) => y.id === id); return x ? x.title || x.text : id; }) }));
}

// snap: notes.snapshot(); the live notes in their order
const liveNotes = (snap) => snap.order.map((id) => snap.notes.find((n) => n.id === id)).filter((n) => n && !n.archived);
function notesList(snap) {
  return { ok: true, notes: liveNotes(snap).map((n) => ({ id: n.id, title: n.title, readOnly: !!n.readOnly })) };
}
function oneNote(snap, id) {
  const n = liveNotes(snap).find((x) => x.id === id);
  if (!n) return { ok: false, error: 'That note is gone or archived.' };
  if (n.readOnly) return { ok: false, error: 'Claude HQ could not read that note from the disk.' };
  return { ok: true, note: n.id, title: n.title, text: n.text.slice(0, NOTE_MAX), cut: n.text.length > NOTE_MAX };
}

module.exports = { todoPart, usagePart, lessonsPart, notesList, oneNote, todoRev, lessonRev };
