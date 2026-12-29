// Safe writes and safe loads for Claude HQ's own data files (state.json, lessons.json, running.json, notes, keys.json).
// - atomicWrite: write a temp file, flush it to disk (fsync), then rename it over the real one. Without the fsync a
//   power cut right after the rename can leave an empty file.
// - loadJson: tells apart a file that is missing (fine: start fresh), one that cannot be read right now (locked by
//   antivirus / OneDrive: never start empty and save over it) and one that is damaged (kept aside as
//   <file>.bad-<time>, logged, and only then replaced).
const fs = require('fs');
const path = require('path');

function atomicWrite(file, data) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// keep a damaged file aside, once: returns the copy's path, or null if it could not be copied
function setAside(file, log = () => {}, why = '') {
  const bad = file + '.bad-' + new Date().toISOString().replace(/[:.]/g, '-');
  try { fs.copyFileSync(file, bad, fs.constants.COPYFILE_EXCL); }
  catch (e) { log(path.basename(file), 'is damaged and could not be kept aside:', e.code || e.message); return null; }
  log(path.basename(file), 'is damaged' + (why ? ' (' + why + ')' : '') + ', kept aside as', path.basename(bad));
  return bad;
}

// Read a JSON object from file. `isValid(o)` (optional) says whether the parsed value has the right shape.
// Returns { status, data, bad, error }:
//   'missing'    no file (data null)
//   'ok'         data is the parsed object
//   'unreadable' the file exists but could not be read (data null; the caller must not overwrite it)
//   'damaged'    not JSON or the wrong shape; the file was copied to `bad` (null if even that failed)
function loadJson(file, { log = () => {}, isValid = (o) => !!o && typeof o === 'object' && !Array.isArray(o) } = {}) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') return { status: 'missing', data: null };
    log(path.basename(file), 'could not be read:', e.code || e.message);
    return { status: 'unreadable', data: null, error: e.code || e.message };
  }
  let o, why = '';
  try { o = JSON.parse(raw.replace(/^﻿/, '')); } catch (e) { why = 'not valid JSON'; }
  if (!why && !isValid(o)) why = 'not the expected shape';
  if (!why) return { status: 'ok', data: o, raw };
  return { status: 'damaged', data: null, bad: setAside(file, log, why), error: why };
}

// A file { items: [...] } whose bad entries are left out, one by one: fix(entry) gives the entry, or null for a bad one.
// Before anything is left out the file is kept aside. -> { data (null: nothing readable), dropped, locked: never write it }
function loadItems(file, { log = () => {}, fix }) {
  const got = loadJson(file, { log, isValid: (o) => !!o && Array.isArray(o.items) });
  if (got.status !== 'ok') return { data: null, dropped: 0, locked: got.status === 'unreadable' || (got.status === 'damaged' && !got.bad) };
  const items = got.data.items.map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? fix(x) : null)).filter(Boolean), dropped = got.data.items.length - items.length;
  const bad = dropped ? setAside(file, log, dropped + ' bad entries left out') : null;
  return { data: { ...got.data, items }, dropped, locked: !!dropped && !bad };
}
const texts = (l) => (Array.isArray(l) ? l.filter((s) => typeof s === 'string' && s) : []);

module.exports = { atomicWrite, loadJson, loadItems, setAside, texts };
