// Notes: plain .md files in <userData>/notes (archived ones in notes/archive), plus notes/index.json
// for the tab order, titles, the active note and cursor positions. Main owns the text and writes it
// (debounced, atomic); the renderer sends every edit. Sessions can only read notes (notes_list / notes_read).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

function createNotes(dataDir, log = () => {}) {
  const DIR = path.join(dataDir, 'notes');
  const ARCH = path.join(DIR, 'archive');
  const INDEX = path.join(DIR, 'index.json');
  fs.mkdirSync(ARCH, { recursive: true });

  let idx = { order: [], notes: {}, active: null, cursors: {} };
  const text = new Map();   // id -> current text
  const dirty = new Set();
  // notes whose file exists but could not be read at start (locked by OneDrive or antivirus, a folder named x.md):
  // shown read-only with a message and never written, so the real file is not overwritten. id -> reason
  const unreadable = new Map();
  let timer = null, idxTimer = null, retryTimer = null;

  const atomic = atomicWrite; // temp file, fsync, rename
  function fileOf(n) { return path.join(n.archived ? ARCH : DIR, n.file); }
  function safeName(title) {
    let s = String(title).replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '').replace(/^[. ]+/, '').slice(0, 80);
    if (!s) s = 'Note';
    if (RESERVED.test(s)) s += '_';
    return s;
  }
  function uniqueFile(title, archived, exceptId) {
    const base = safeName(title);
    const dir = archived ? ARCH : DIR;
    const me = exceptId && idx.notes[exceptId];
    const own = me && !!me.archived === !!archived ? me.file.toLowerCase() : null;
    const taken = new Set(Object.entries(idx.notes).filter(([id, n]) => id !== exceptId && !!n.archived === !!archived).map(([, n]) => n.file.toLowerCase()));
    let f = base + '.md', i = 2;
    while (taken.has(f.toLowerCase()) || (f.toLowerCase() !== own && fs.existsSync(path.join(dir, f)))) f = `${base} (${i++}).md`;
    return f;
  }
  function uniqueTitle(title, exceptId) {
    const t = String(title || '').trim() || 'Untitled';
    const live = Object.entries(idx.notes).filter(([id, n]) => id !== exceptId && !n.archived).map(([, n]) => n.title.toLowerCase());
    let s = t, i = 2;
    while (live.includes(s.toLowerCase())) s = `${t} ${i++}`;
    return s;
  }

  function load() {
    // a damaged index.json is kept aside (index.json.bad-<time>); the notes come back from the .md files below
    const li = loadJson(INDEX, { log });
    if (li.status === 'ok') idx = Object.assign(idx, li.data);
    if (!idx.notes || typeof idx.notes !== 'object' || Array.isArray(idx.notes)) idx.notes = {};
    if (!Array.isArray(idx.order)) idx.order = [];
    if (!idx.cursors || typeof idx.cursors !== 'object') idx.cursors = {};
    for (const [id, n] of Object.entries(idx.notes)) {
      if (!n || typeof n !== 'object' || typeof n.file !== 'string' || !n.file) { log('notes: skipped a bad index entry', id); delete idx.notes[id]; continue; }
      if (typeof n.title !== 'string' || !n.title.trim()) n.title = n.file.replace(/\.md$/i, '') || 'Untitled';
    }
    idx.order = idx.order.filter(id => idx.notes[id]);
    for (const [id, n] of Object.entries(idx.notes)) {
      try { text.set(id, fs.readFileSync(fileOf(n), 'utf8')); }
      catch (e) {
        text.set(id, '');
        // a missing file is simply an empty note; anything else must not be written over
        if (e.code !== 'ENOENT') { unreadable.set(id, e.code || e.message); log('notes: could not read', n.file, e.code || e.message, '- read-only until the next start'); }
      }
      if (!n.archived && !idx.order.includes(id)) idx.order.push(id);
    }
    // .md files dropped into the folder by hand become notes too; anything that is not a readable file is skipped
    for (const [dir, archived] of [[DIR, false], [ARCH, true]]) {
      let files = [];
      try { files = fs.readdirSync(dir, { withFileTypes: true }).filter(f => /\.md$/i.test(f.name)); } catch (e) { log('notes: could not list', dir, e.code || e.message); }
      for (const ent of files) {
        const f = ent.name;
        if (Object.values(idx.notes).some(n => !!n.archived === archived && n.file.toLowerCase() === f.toLowerCase())) continue;
        if (!ent.isFile()) { log('notes: skipped', f, '(not a file)'); continue; }
        let body;
        try { body = fs.readFileSync(path.join(dir, f), 'utf8'); } catch (e) { log('notes: skipped', f, e.code || e.message); continue; }
        const id = crypto.randomBytes(4).toString('hex');
        idx.notes[id] = { title: uniqueTitle(f.replace(/\.md$/i, ''), id), file: f, archived, createdAt: Date.now(), archivedAt: archived ? Date.now() : undefined };
        text.set(id, body);
        if (!archived) idx.order.push(id);
      }
    }
    if (!idx.order.length) create('Notes', '');
    if (!idx.active || !idx.order.includes(idx.active)) idx.active = idx.order[0];
    writeIndex();
  }

  function writeIndex() { clearTimeout(idxTimer); try { atomic(INDEX, JSON.stringify(idx, null, 2)); } catch (e) { log('notes index', e.message); } }
  function saveIndex() { clearTimeout(idxTimer); idxTimer = setTimeout(writeIndex, 400); }
  // a note counts as saved only once its write succeeded; a failed one stays dirty and is tried again in 5 s
  function flush() {
    clearTimeout(timer);
    let failed = 0;
    for (const id of [...dirty]) {
      const n = idx.notes[id];
      if (!n || unreadable.has(id)) { dirty.delete(id); continue; }
      try { atomic(fileOf(n), text.get(id) || ''); dirty.delete(id); }
      catch (e) { failed++; log('notes write', n.file, e.code || e.message, '- will try again'); }
    }
    writeIndex();
    clearTimeout(retryTimer);
    if (failed) { retryTimer = setTimeout(flush, 5000); if (retryTimer.unref) retryTimer.unref(); }
  }

  function create(title, body = '') {
    const id = crypto.randomBytes(4).toString('hex');
    const t = uniqueTitle(title || 'Untitled');
    idx.notes[id] = { title: t, file: uniqueFile(t, false), archived: false, createdAt: Date.now() };
    idx.order.push(id);
    text.set(id, body);
    atomic(fileOf(idx.notes[id]), body);
    saveIndex();
    return id;
  }
  function setText(id, t) {
    if (!idx.notes[id] || typeof t !== 'string' || unreadable.has(id)) return false;
    if (text.get(id) === t) return true;
    text.set(id, t); dirty.add(id);
    clearTimeout(timer); timer = setTimeout(flush, 500);
    return true;
  }
  function rename(id, title) {
    const n = idx.notes[id]; if (!n || !String(title).trim()) return;
    flush();
    n.title = uniqueTitle(title, id);
    const f = uniqueFile(n.title, n.archived, id);
    if (f !== n.file) {
      try { fs.renameSync(fileOf(n), path.join(n.archived ? ARCH : DIR, f)); n.file = f; } catch (e) { log('notes rename', e.message); }
    }
    writeIndex();
  }
  function move(id, to) {
    const i = idx.order.indexOf(id); if (i < 0) return;
    idx.order.splice(i, 1); idx.order.splice(Math.max(0, Math.min(to, idx.order.length)), 0, id);
    saveIndex();
  }
  // closing a note tab archives it (moves the file to notes/archive); only the Archived menu can delete for good
  function archive(id) {
    const n = idx.notes[id]; if (!n || n.archived) return;
    flush();
    const from = fileOf(n);
    const f = uniqueFile(n.title, true, id);
    try { fs.renameSync(from, path.join(ARCH, f)); } catch (e) { log('notes archive', e.message); return; }
    n.file = f; n.archived = true; n.archivedAt = Date.now();
    idx.order = idx.order.filter(x => x !== id);
    if (!idx.order.length) create('Notes', '');
    if (idx.active === id) idx.active = idx.order[0];
    writeIndex();
  }
  function restore(id) {
    const n = idx.notes[id]; if (!n || !n.archived) return;
    flush();
    const from = fileOf(n);
    const title = uniqueTitle(n.title, id);
    const f = uniqueFile(title, false, id);
    try { fs.renameSync(from, path.join(DIR, f)); } catch (e) { log('notes restore', e.message); return; }
    n.title = title; n.file = f; n.archived = false; delete n.archivedAt;
    idx.order.push(id); idx.active = id;
    writeIndex();
  }
  // Deleting is only for archived notes (from the Archived menu, after the manager confirms): the file in
  // notes/archive is removed for good. Open notes are never deleted. The index entry goes only once the file is
  // gone, or load() would bring the note back on the next start.
  function removeOne(id) {
    const n = idx.notes[id]; if (!n || !n.archived) return false;
    try { fs.unlinkSync(fileOf(n)); } catch (e) { if (e.code !== 'ENOENT') { log('notes delete', n.file, e.message); return false; } }
    delete idx.notes[id]; delete idx.cursors[id];
    text.delete(id); dirty.delete(id);
    return true;
  }
  function remove(id) { const ok = removeOne(id); if (ok) writeIndex(); return ok; }
  function clearArchived() {
    let deleted = 0, failed = 0;
    for (const [id, n] of Object.entries(idx.notes)) if (n.archived) { if (removeOne(id)) deleted++; else failed++; }
    writeIndex();
    return { deleted, failed };
  }
  function setActive(id) { if (idx.notes[id] && !idx.notes[id].archived) { idx.active = id; saveIndex(); } }
  function setCursor(id, pos) { if (idx.notes[id]) { idx.cursors[id] = pos; saveIndex(); } }

  function snapshot() {
    return {
      dir: DIR,
      order: idx.order, active: idx.active, cursors: idx.cursors,
      notes: Object.entries(idx.notes).map(([id, n]) => unreadable.has(id)
        ? { id, title: n.title, archived: !!n.archived, archivedAt: n.archivedAt, createdAt: n.createdAt, readOnly: true,
          text: `(Claude HQ could not read this note's file when it started: ${unreadable.get(id)}. It is read-only until the next start, so the file is not written over. The file is ${fileOf(n)}.)` }
        : { id, title: n.title, archived: !!n.archived, archivedAt: n.archivedAt, createdAt: n.createdAt, text: text.get(id) || '' }),
    };
  }

  // for the search (src/search.js): a note that could not be read has nothing to search
  function searchable() {
    return Object.entries(idx.notes).filter(([id]) => !unreadable.has(id)).map(([id, n]) => ({ id, title: n.title, archived: !!n.archived, file: fileOf(n), text: text.get(id) || '' }));
  }

  function find(name) {
    const r = String(name || '').trim().toLowerCase().replace(/\.md$/, '');
    const all = Object.entries(idx.notes);
    const live = all.filter(([, n]) => !n.archived);
    const hit = live.find(([, n]) => n.title.toLowerCase() === r) || all.find(([, n]) => n.title.toLowerCase() === r) ||
      all.find(([id]) => id === r) || live.find(([, n]) => n.title.toLowerCase().includes(r)) || all.find(([, n]) => n.title.toLowerCase().includes(r));
    return hit ? hit[0] : null;
  }
  function listText() {
    const line = (id) => { const n = idx.notes[id]; const t = text.get(id) || ''; const first = (t.split(/\r?\n/).find(l => l.trim()) || '').trim().slice(0, 100); return `- ${n.title} (${t.length} chars)${first ? ' — ' + first : ''}`; };
    const live = idx.order.map(line);
    const arch = Object.entries(idx.notes).filter(([, n]) => n.archived).map(([id]) => line(id) + ' [archived]');
    return [...live, ...arch].join('\n') || 'No notes.';
  }
  function read(name) {
    const id = find(name);
    if (!id) return null;
    const n = idx.notes[id];
    return { title: n.title, archived: !!n.archived, text: text.get(id) || '' };
  }

  // The only automatic change ever made to a note: when a session's board card turns done, tick the
  // task lines that were sent to it before that moment. Lines carry their own marker: [→ Name](hq:tab/<id>/<sentAt>)
  function tick(tabId, at) {
    const changed = [];
    for (const [id] of Object.entries(idx.notes)) {
      const t = text.get(id); if (!t || !t.includes('hq:tab/' + tabId + '/')) continue;
      const out = tickText(t, tabId, at);
      if (out !== t) { setText(id, out); changed.push(id); }
    }
    return changed;
  }

  function inboxAppend(line) {
    let id = Object.entries(idx.notes).find(([, n]) => !n.archived && n.title.toLowerCase() === 'inbox')?.[0];
    if (!id) {
      const arch = Object.entries(idx.notes).find(([, n]) => n.archived && n.title.toLowerCase() === 'inbox');
      if (arch) { restore(arch[0]); id = arch[0]; }
      else id = create('Inbox', '');
    }
    if (unreadable.has(id)) id = create('Inbox', ''); // never append to (and so write over) a note that could not be read
    const t = text.get(id) || '';
    setText(id, t + (t && !t.endsWith('\n') ? '\n' : '') + line + '\n');
    return id;
  }

  load();
  return { snapshot, searchable, setText, create, rename, move, archive, restore, remove, clearArchived, setActive, setCursor, flush, listText, read, tick, inboxAppend, dir: DIR };
}

const TASK_OPEN = /^(\s*[-*+] )\[ \]( .*)$/;
function tickText(t, tabId, at) {
  const re = new RegExp('\\(hq:tab/' + tabId.replace(/[^0-9a-f]/gi, '') + '/(\\d+)\\)');
  return t.split('\n').map(l => {
    const m = l.match(re);
    if (!m || +m[1] > at) return l;
    return l.replace(TASK_OPEN, '$1[x]$2');
  }).join('\n');
}

module.exports = { createNotes, tickText };
