// Running register: everything that keeps running on its own outside a chat (cloud routines, scheduled functions,
// cron, Windows tasks, VPS, bots, services, funded wallets), with its current status and a short history.
// Stored in <userData>/running.json. Sessions keep it current with running_list / running_upsert / running_remove;
// the manager edits it by hand in the Running tab. On the very first start (no running.json yet) the bundled
// running-seed.json is imported, so the register is useful on day one.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');
const { cleanCtl } = require('./safe-text');

const KINDS = ['cloud routine', 'Netlify scheduled function', 'cron', 'Windows task', 'VPS', 'bot', 'process', 'service', 'wallet', 'other'];
const STATUSES = ['running', 'paused', 'stopped', 'cancelled', 'unknown'];
// short: the few words shown on the piece's folded row in the Running tab (optional; derived from the schedule if empty)
const FIELDS = ['name', 'kind', 'project', 'where', 'schedule', 'short', 'cost', 'check', 'stop', 'notes'];
const MAX = { short: 40 };
const HISTORY_CAP = 40;

const clean = (v, max = 2000) => cleanCtl(String(v == null ? '' : v)).trim().slice(0, max);
const low = (s) => String(s || '').trim().toLowerCase();

function createRunning(dataDir, log = () => {}, seedFile = null) {
  const FILE = path.join(dataDir, 'running.json');
  let data = { pieces: [], seededAt: null };
  // a damaged file is kept aside once (running.json.bad-<time>) and replaced at once by an empty register (no re-seed);
  // a file that cannot be read right now is never written over (saving is refused until the next start)
  const loaded = loadJson(FILE, { log, isValid: (o) => !!o && typeof o === 'object' && !Array.isArray(o) && (o.pieces === undefined || Array.isArray(o.pieces)) });
  const locked = loaded.status === 'unreadable' || (loaded.status === 'damaged' && !loaded.bad);
  if (loaded.status === 'ok') { data = Object.assign(data, loaded.data); if (!Array.isArray(data.pieces)) data.pieces = []; }
  else if (loaded.status === 'damaged' && !locked) { data.seededAt = Date.now(); save(); }
  if (loaded.status === 'missing' && seedFile) {
    try {
      const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
      for (const p of seed.pieces || []) data.pieces.push(normalize(p));
      data.seededAt = Date.now();
      log('running: imported', data.pieces.length, 'seed pieces');
      save();
    } catch (e) { log('running seed', e.message); }
  }

  function normalize(p) {
    const now = Date.now();
    const o = { id: p.id || 'R' + crypto.randomBytes(3).toString('hex') };
    for (const f of FIELDS) o[f] = clean(p[f], MAX[f]);
    if (!KINDS.includes(o.kind)) o.kind = 'other';
    o.status = STATUSES.includes(p.status) ? p.status : 'unknown';
    o.createdBy = clean(p.createdBy, 120) || 'manager';
    o.createdAt = p.createdAt || now; o.updatedAt = p.updatedAt || now;
    o.updatedBy = clean(p.updatedBy, 120) || o.createdBy;
    o.history = Array.isArray(p.history) ? p.history.slice(-HISTORY_CAP) : [];
    return o;
  }
  function save() {
    if (locked) { log('running save refused: running.json could not be read at start, so it is not written over'); throw new Error('The Running register file could not be read when Claude HQ started, so nothing is saved to it. Restart Claude HQ.'); }
    try { atomicWrite(FILE, JSON.stringify(data, null, 2)); } catch (e) { log('running save', e.message); }
  }
  const byId = (id) => data.pieces.find(p => p.id === id);
  // Find the existing piece an upsert without an id is about. Pieces that ended (stopped, cancelled) are only found
  // when the call gives a status (a re-created bot sent without one is a new piece, not the cancelled one).
  // 1. the same name; 2. the same place (`where`, 8+ characters), but only when the name is the same or not given.
  // The same place under another name is refused: the caller must pass the id (to update it) or make `where` name
  // what tells the two apart. Throws when the call is ambiguous.
  const ENDED = ['stopped', 'cancelled'];
  const ref = (x) => `[${x.id}] "${x.name}" (${x.status})`;
  // a file that could not be read at start is never written: every change is refused before it is made
  function writable() { if (locked) throw new Error('The Running register file (running.json) could not be read when Claude HQ started, so changes are not saved. Restart Claude HQ once the file can be read again.'); }
  function match(p) {
    if (p.id) return byId(String(p.id).trim()) || null;
    const n = low(p.name), w = low(p.where);
    const live = data.pieces.filter(x => p.status != null || !ENDED.includes(x.status));
    if (n) {
      const same = live.filter(x => low(x.name) === n);
      if (same.length > 1) throw new Error(`${same.length} pieces are called "${p.name}": ${same.map(ref).join(', ')}. Pass the id of the one you mean.`);
      if (same.length) return same[0];
    }
    if (w && w.length >= 8) {
      const here = live.filter(x => low(x.where) === w);
      if (!here.length) return null;
      if (n) throw new Error(`Another piece already runs at this place: ${here.map(ref).join(', ')}. To update it, pass its id. If "${p.name}" is a separate piece at the same place, make where say what tells them apart (e.g. the service, task or bot name) and call again.`);
      if (here.length > 1) throw new Error(`${here.length} pieces run at this place: ${here.map(ref).join(', ')}. Pass the id of the one you mean.`);
      return here[0];
    }
    return null;
  }

  // add or update a piece. Only the fields given change (an omitted field never blanks one). A status change
  // is recorded in the history with who, when and why.
  function upsert(p, by, opts = {}) {
    writable();
    if (!p || typeof p !== 'object') throw new Error('Nothing to save.');
    if (p.status != null && !STATUSES.includes(p.status)) throw new Error('status must be one of ' + STATUSES.join(', '));
    if (p.kind != null && p.kind !== '' && !KINDS.includes(p.kind)) throw new Error('kind must be one of ' + KINDS.join(', '));
    const why = clean(p.reason, 600);
    const at = Date.now();
    let x = opts.create ? null : match(p);
    if (p.id && !x) throw new Error('No running piece has id ' + p.id + '. Use running_list, or leave id out to add a new piece.');
    if (!x) {
      if (!clean(p.name)) throw new Error('A new piece needs a name.');
      if (opts.requireReason && !why) throw new Error('Give a reason: what you set up and why.');
      x = normalize({ ...p, project: p.project || opts.defaultProject || '', status: p.status || 'running', createdBy: by, updatedBy: by, createdAt: at, updatedAt: at });
      x.history.push({ at, by, from: null, to: x.status, why: why || 'Added.' });
      data.pieces.push(x);
      save();
      return { piece: x, created: true };
    }
    const changedStatus = p.status != null && p.status !== x.status;
    if (changedStatus && opts.requireReason && !why) throw new Error('Give a reason for the status change (e.g. "paused by the manager\'s request: costs too much").');
    for (const f of FIELDS) if (p[f] != null && !(f === 'name' && !clean(p[f]))) x[f] = clean(p[f], MAX[f]);
    if (changedStatus) { x.history.push({ at, by, from: x.status, to: p.status, why }); x.status = p.status; }
    else if (why) x.history.push({ at, by, from: x.status, to: x.status, why });
    if (x.history.length > HISTORY_CAP) x.history = x.history.slice(-HISTORY_CAP);
    x.updatedAt = at; x.updatedBy = by;
    save();
    return { piece: x, created: false, changedStatus };
  }
  function remove(id, by, why) {
    writable();
    const x = byId(id); if (!x) return null;
    data.pieces = data.pieces.filter(p => p.id !== id);
    save();
    log('running removed', id, x.name, 'by', by, why || '');
    return x;
  }

  const ORDER = { running: 0, paused: 1, unknown: 2, stopped: 3, cancelled: 4 };
  function sorted(list) { return list.slice().sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name)); }
  function day(t) { return t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '?'; }
  function text(x, full) {
    const L = [`- [${x.id}] ${x.name} — ${x.status.toUpperCase()} (${x.kind || 'other'})`];
    const add = (k, v) => { if (v) L.push(`  ${k}: ${v.replace(/\n/g, '\n    ')}`); };
    add('project', x.project); add('where', x.where); add('schedule', x.schedule); add('cost', x.cost);
    if (full) { add('check', x.check); add('stop', x.stop); add('notes', x.notes); }
    L.push(`  updated ${day(x.updatedAt)} by ${x.updatedBy}`);
    if (full && x.history.length) {
      const h = x.history[x.history.length - 1];
      L.push(`  last change: ${day(h.at)} by ${h.by}: ${h.from ? h.from + ' → ' : ''}${h.to}${h.why ? ' — ' + h.why : ''}`);
    }
    return L.join('\n');
  }
  // one line per piece: what the Team Lead and workers need to find one (details with id or detail: true)
  function brief(x) {
    const when = x.short || x.schedule || '';
    return `- [${x.id}] ${x.name} — ${x.status}${when ? ' — ' + oneLine(when, 40) : ''}${x.project ? ' (' + path.basename(String(x.project).replace(/[\\/]+$/, '')) + ')' : ''}`;
  }
  function oneLine(v, n) { const t = String(v).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function listText(a = {}) {
    if (a.id) {
      const x = byId(String(a.id).trim());
      return x ? text(x, true) : 'No running piece has id ' + a.id + '. Use running_list.';
    }
    let list = data.pieces;
    if (a.status) list = list.filter(x => x.status === a.status);
    if (a.project) { const f = low(a.project); list = list.filter(x => low(x.project).includes(f)); }
    if (a.query) { const q = low(a.query); list = list.filter(x => [x.name, x.where, x.notes, x.kind, x.project].some(v => low(v).includes(q))); }
    if (!list.length) return data.pieces.length ? 'No running piece matches.' : 'The Running register is empty.';
    const counts = STATUSES.map(s => [s, data.pieces.filter(x => x.status === s).length]).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(', ');
    const head = `Running register (${data.pieces.length} pieces: ${counts}). Ids in [brackets]; pass id to running_upsert to update one.`;
    if (a.detail === true) return head + '\n\n' + sorted(list).map(x => text(x, true)).join('\n\n');
    return head + ' One line each (status — when — project); running_list with id (or detail: true) has where, cost, check and stop.\n' + sorted(list).map(brief).join('\n');
  }

  function snapshot() { return data.pieces; }
  return { upsert, remove, listText, snapshot, byId, text, KINDS, STATUSES, file: FILE };
}

module.exports = { createRunning, KINDS, STATUSES };
