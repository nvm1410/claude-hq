// The manager's to-do list: what only the manager can do (press a button, decide, sign in, top up a wallet). The Team
// Lead fills it with todo_add / todo_update / todo_finish; the manager ticks items in the panel at the top of the Team
// Lead tab (src/renderer/todo.js), and the Team Lead is told. Stored in <userData>/todos.json; finished items stay
// there (the last KEEP_DONE) so a tick can be taken back and todo_list can show them.
// What the panel also shows is not stored here: "needs you" lines come from the board cards and the waiting prompts
// from the sessions' screens (src/prompt-watch.js), and go away with them.
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');
const { cleanCtl } = require('./safe-text');

const KEEP_DONE = 100, MAX_OPEN = 100, TEXT_MAX = 500;
const line = (v, max) => cleanCtl(String(v == null ? '' : v)).replace(/\s+/g, ' ').trim().slice(0, max);

function createTodos(dataDir, log = () => {}) {
  const FILE = path.join(dataDir, 'todos.json');
  let items = [];
  // a damaged file is kept aside (todos.json.bad-<time>); one that cannot be read right now is never written over
  const loaded = loadJson(FILE, { log, isValid: (o) => !!o && typeof o === 'object' && Array.isArray(o.items) });
  const locked = loaded.status === 'unreadable' || (loaded.status === 'damaged' && !loaded.bad);
  if (loaded.status === 'ok') items = loaded.data.items.filter((x) => x && typeof x.id === 'string' && typeof x.text === 'string');

  function writable() { if (locked) throw new Error('The to-do list file (todos.json) could not be read when Claude HQ started, so changes are not saved. Restart Claude HQ once the file can be read.'); }
  function save() {
    const done = items.filter((x) => x.doneAt).sort((a, b) => b.doneAt - a.doneAt).slice(0, KEEP_DONE);
    items = items.filter((x) => !x.doneAt || done.includes(x));
    atomicWrite(FILE, JSON.stringify({ version: 1, items }, null, 2));
  }
  const byId = (id) => items.find((x) => x.id.toLowerCase() === String(id || '').trim().toLowerCase()) || null;
  function need(id) { const x = byId(id); if (!x) throw new Error(`No to-do item has id ${id}. Use todo_list.`); return x; }

  // session: { id, name } of the tab it is about, or null
  function add({ text, project, session }, by) {
    writable();
    const t = line(text, TEXT_MAX);
    if (!t) throw new Error('Give text: what the manager has to do.');
    const open = items.filter((x) => !x.doneAt);
    const same = open.find((x) => x.text.toLowerCase() === t.toLowerCase());
    if (same) throw new Error(`Already on the list: [${same.id}] ${same.text}`);
    if (open.length >= MAX_OPEN) throw new Error(`The list has ${open.length} open items already: finish some first.`);
    const x = { id: 'T' + crypto.randomBytes(2).toString('hex'), text: t, project: line(project, 80), session: session || null, createdAt: Date.now(), createdBy: by, doneAt: null, doneBy: null };
    while (byId(x.id)) x.id = 'T' + crypto.randomBytes(3).toString('hex');
    items.push(x); save();
    return x;
  }
  function update(id, p) {
    writable();
    const x = need(id);
    if (x.doneAt) throw new Error(`[${x.id}] is already done.`);
    if (p.text != null) { const t = line(p.text, TEXT_MAX); if (!t) throw new Error('text is empty.'); x.text = t; }
    if (p.project != null) x.project = line(p.project, 80);
    if (p.session !== undefined) x.session = p.session;
    x.updatedAt = Date.now(); save();
    return x;
  }
  // told: the Team Lead knows about it (it finished it itself, or HQ told it that the manager ticked it)
  function finish(id, by, { told = true, note = '' } = {}) {
    writable();
    const x = need(id);
    if (x.doneAt) return { item: x, already: true };
    x.doneAt = Date.now(); x.doneBy = by; x.told = told; if (note) x.note = line(note, 300);
    save();
    return { item: x, already: false };
  }
  // the manager takes a tick back; true if the Team Lead had been told
  function reopen(id) {
    writable();
    const x = need(id); if (!x.doneAt) return false;
    const told = x.told;
    x.doneAt = null; x.doneBy = null; delete x.told; save();
    return told;
  }
  const untold = () => items.filter((x) => x.doneAt && x.told === false);
  function markTold(list) { for (const x of list) x.told = true; save(); }

  const open = () => items.filter((x) => !x.doneAt);
  const day = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const about = (x) => [x.project, x.session && `session "${x.session.name}"`].filter(Boolean).join(', ');
  function listText(withDone) {
    const L = open().map((x) => `- [${x.id}] ${x.text}${about(x) ? ` (${about(x)})` : ''} - added ${day(x.createdAt)}`);
    let s = L.length ? `The manager's to-do list, ${L.length} open:\n${L.join('\n')}` : 'The manager\'s to-do list is empty.';
    if (withDone) {
      const D = items.filter((x) => x.doneAt).sort((a, b) => b.doneAt - a.doneAt).slice(0, 20);
      s += D.length ? '\n\nDone lately:\n' + D.map((x) => `- [${x.id}] ${x.text} - ${x.doneBy === 'manager' ? 'ticked by the manager' : 'finished by ' + x.doneBy} ${day(x.doneAt)}`).join('\n') : '\n\nNothing done yet.';
    }
    return s;
  }
  return { add, update, finish, reopen, untold, markTold, open, byId, listText, snapshot: () => open().map((x) => ({ ...x })), file: FILE };
}

module.exports = { createTodos, TEXT_MAX };
