// The search's worker thread (started and stopped by src/search.js): reads the conversations and the notes, keeps
// their messages in memory and answers queries. Nothing here is written to disk or leaves the PC.
//
// A transcript is read once from the start, in pieces; later only what was added to it since. Only the text of the
// messages is kept (about 1 MB for every 250 MB of transcripts: the rest is tool output).
// The manager's stored keys (names and values, in memory only) are handed over so that a value that slipped into a
// conversation or a note is replaced by [KEY:NAME] before it is kept.
const fs = require('fs');
const { parentPort } = require('worker_threads');
const transcripts = require('./transcripts');
const { messagesOf } = require('./search-read');
const { makeRedactor } = require('./keys');
const { fold, query, findAll, snippet } = require('./search-text');

const CHUNK = 1024 * 1024;
const chunk = Buffer.allocUnsafeSlow(CHUNK); // one for every read: refresh() reads one file at a time
const LINE_MAX = 64 * 1024 * 1024; // a longer line is skipped, not collected
const squash = (s) => s.replace(/\s+/g, ' ').trim();
const breathe = () => new Promise((r) => setImmediate(r));

let sources = [];           // the conversations to search, as main listed them last: [{ key, hint, ... }]
const files = new Map();    // session id -> { path, offset, rest, msgs: [{ who, text, at, f }] }
const sent = new Set();     // texts one session typed into another (the Team Lead's messages to its workers)
let notes = [];             // [{ id, title, archived, at, text, f }]
let redact = (s) => s;

// ------------------------------------------------------------ reading
function keep(m) { const text = redact(m.text); return { who: m.who, at: m.at, text, f: fold(text) }; }

function takeLine(x, buf) {
  let e; try { e = JSON.parse(buf.toString('utf8')); } catch { return; }
  const r = messagesOf(e);
  for (const m of r.msgs) x.msgs.push(keep(m));
  for (const s of r.sent) sent.add(squash(redact(s)));
}
// read what is new in one transcript
async function readFile(key, hint) {
  let x = files.get(key);
  let st = null;
  if (x) try { st = fs.statSync(x.path); } catch { x = null; }
  // a file that got shorter, or another file under the same name, is read again from the start
  if (!x || st.size < x.offset || (x.ino && st.ino !== x.ino)) {
    const path = transcripts.find(key, hint);
    if (!path) { files.delete(key); return; }
    try { st = fs.statSync(path); } catch { files.delete(key); return; }
    x = { path, ino: st.ino, offset: 0, rest: [], restLen: 0, skip: false, msgs: [] };
    files.set(key, x);
  }
  if (st.size <= x.offset) return;
  const fd = fs.openSync(x.path, 'r');
  try {
    while (x.offset < st.size) {
      const buf = chunk, n = fs.readSync(fd, buf, 0, Math.min(CHUNK, st.size - x.offset), x.offset);
      if (!n) break;
      x.offset += n;
      let i = 0;
      for (;;) {
        const j = buf.subarray(0, n).indexOf(10, i);
        if (j < 0) break;
        const line = x.rest.length ? Buffer.concat([...x.rest, buf.subarray(i, j)]) : buf.subarray(i, j);
        x.rest = []; x.restLen = 0;
        if (!x.skip) takeLine(x, line);
        x.skip = false;
        i = j + 1;
      }
      // the unfinished line at the end waits for its other half (a copy: the chunk is used again)
      if (i < n && !x.skip) {
        x.rest.push(Buffer.from(buf.subarray(i, n))); x.restLen += n - i;
        if (x.restLen > LINE_MAX) { x.rest = []; x.restLen = 0; x.skip = true; }
      }
      await breathe();
    }
  } finally { fs.closeSync(fd); }
}

const progress = { done: 0, total: 0 };
let reading = null;
function refresh() {
  if (reading) return reading;
  return (reading = (async () => {
    const t0 = Date.now();
    const list = sources.slice();
    for (const k of files.keys()) if (!list.some((s) => s.key === k)) files.delete(k);
    progress.done = 0; progress.total = list.length;
    for (const s of list) {
      try { await readFile(s.key, s.hint); } catch (e) { parentPort.postMessage({ log: `search: could not read ${s.key}: ${e.code || e.message}` }); }
      progress.done++;
    }
    return Date.now() - t0;
  })().finally(() => { reading = null; }));
}

// ------------------------------------------------------------ answering
const whoOf = (s, m) => (m.who === 'user' && !s.lead && sent.has(squash(m.text)) ? 'lead' : m.who);
const NOTE_LINES = 10; // matches shown from one note

function search(q, filter, limit) {
  const c = query(q);
  const out = []; let sessions = 0, inNotes = 0;
  if (!c) return { results: [], total: 0, sessions, notes: inNotes };
  if (filter !== 'notes') for (const s of sources) {
    const x = files.get(s.key); if (!x) continue;
    for (let i = 0; i < x.msgs.length; i++) {
      const m = x.msgs[i], hit = findAll(m.text, c, 100, m.f);
      if (hit.length) { sessions++; out.push({ kind: 'session', key: s.key, i, at: m.at, who: whoOf(s, m), n: hit.length, m, hit: hit[0] }); }
    }
  }
  if (filter !== 'sessions') for (const n of notes) {
    const hit = findAll(n.text, c, 1000, n.f);
    if (hit.length) {
      inNotes += hit.length;
      hit.slice(0, NOTE_LINES).forEach((h, i) => out.push({ kind: 'note', id: n.id, title: n.title, archived: n.archived, i, at: n.at, more: i === NOTE_LINES - 1 ? hit.length - NOTE_LINES : 0, m: n, hit: h }));
    } else if (findAll(n.title, c, 1).length) {
      inNotes++; out.push({ kind: 'note', id: n.id, title: n.title, archived: n.archived, i: -1, at: n.at, m: n, hit: [0, 0] });
    }
  }
  out.sort((a, b) => b.at - a.at || (a.kind === 'note' && b.kind === 'note' ? (a.id === b.id ? a.i - b.i : a.id < b.id ? -1 : 1) : b.i - a.i));
  const results = out.slice(0, limit).map(({ m, hit, ...r }) => ({ ...r, ...snippet(m.text, hit[0], hit[1]) }));
  return { results, total: out.length, sessions, notes: inNotes };
}

// part of a conversation, for the read-only view: the messages around `i`, or before / after it
const PAGE = 30, PAGE_CHARS = 150_000;
function page(key, i, dir) {
  const s = sources.find((y) => y.key === key) || { key }, x = files.get(key);
  if (!x || !x.msgs.length) return null;
  const n = x.msgs.length;
  i = Math.max(0, Math.min(n - 1, i | 0));
  let a = i, b = i, size = dir === 'at' ? x.msgs[i].text.length : 0; // [a, b)
  if (dir === 'at') b = i + 1;
  if (dir === 'after') { a = b = i + 1; }
  const take = (k) => { size += x.msgs[k].text.length; return size <= PAGE_CHARS; };
  if (dir !== 'after') for (let k = 0; k < PAGE && a > 0 && (take(a - 1) || a === b); k++) a--;
  if (dir === 'at') size = 0;
  if (dir !== 'before') for (let k = 0; k < PAGE && b < n && (take(b) || a === b); k++) b++;
  return { from: a, to: b, total: n, msgs: x.msgs.slice(a, b).map((m) => ({ who: whoOf(s, m), text: m.text, at: m.at })) };
}

function setKeys(list) {
  const r = list.length ? makeRedactor(list) : null;
  redact = r ? (s) => r.redact(s).text : (s) => s;
  // what is in memory already was kept before this key was known
  for (const x of files.values()) for (const m of x.msgs) { const t = redact(m.text); if (t !== m.text) { m.text = t; m.f = fold(t); } }
}
function setNotes(list) {
  notes = list.map((n) => {
    let at = 0; try { at = fs.statSync(n.file).mtimeMs; } catch {}
    const text = redact(n.text);
    return { id: n.id, title: n.title, archived: n.archived, at, text, f: fold(text) };
  });
}

parentPort.on('message', async (msg) => {
  try {
    if (msg.sources) sources = msg.sources;
    if (msg.keys) setKeys(msg.keys);
    if (msg.notes) setNotes(msg.notes);
    let r = null;
    if (msg.type === 'query') {
      // a first search answers with what is read so far (newest conversations first) and says so; the window asks again
      const run = refresh();
      await Promise.race([run, new Promise((res) => setTimeout(res, msg.wait || 150))]);
      const t0 = performance.now();
      r = search(msg.q, msg.filter, msg.limit || 100);
      r.ms = performance.now() - t0;
      r.reading = reading ? { ...progress } : null;
    } else if (msg.type === 'page') {
      if (!files.has(msg.key)) await refresh(); // a worker started again after a pause
      r = page(msg.key, msg.i, msg.dir);
    } else if (msg.type === 'stats') {
      await refresh();
      let n = 0, chars = 0; for (const x of files.values()) for (const m of x.msgs) { n++; chars += m.text.length; }
      r = { files: files.size, messages: n, chars, heapMB: Math.round(process.memoryUsage().heapUsed / 1e5) / 10 };
    }
    parentPort.postMessage({ id: msg.id, r });
  } catch (e) { parentPort.postMessage({ id: msg.id, error: String((e && e.message) || e) }); }
});
