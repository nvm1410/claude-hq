// Auto-resume after a restart HQ itself started (since 0.12.1).
// Whoever is about to restart HQ (an install script run by a session, or a relaunch) first calls the hq tool
// announce_restart: HQ writes a one-time marker, restart-pending.json in its data folder, and keeps the list of busy
// workers in it current until it stops. At the next start HQ takes the marker (it is deleted before anything is done
// with it) and, if it is fresh and the version now running is the one it named, types ONE fixed note into the Team
// Lead: which workers were busy, resume them. Never into workers: the lead decides.
// A crash or a manual start has no marker (or a stale one, or one naming another version), so nothing is typed.
// The note is HQ's own fixed wording: nothing from the marker file is typed except tab names HQ wrote itself, cleaned
// of control characters and cut short, so a planted marker can at worst cause one needless "resume" note.
const fs = require('fs');
const path = require('path');
const { cleanCtl } = require('./safe-text');

const FILE = 'restart-pending.json';
const MAX_AGE = { install: 10 * 60_000, relaunch: 3 * 60_000 };
const VERSION_RX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,20})?$/;
// give up this long after the lead is up (or after starting it, if it never comes up); 2 minutes was too short in
// real use (0.12.1): the manager is often busy elsewhere, and the lead can be mid-turn for a long time
const WAIT_MS = 30 * 60_000;
// The note must not mix with the manager's typing in the lead's box: no key from them into the lead's terminal for
// this long while the lead tab is the one they look at. Typing in other apps or other tabs does not count (0.12.1
// used the PC's idle time, which almost never held: the manager uses this PC all the time).
const TYPED_MS = 5_000;
const QUIET_MS = 10_000;     // "working" with no output and no hook this long = idle in fact (after an Esc)

function markerPath(dir) { return path.join(dir, FILE); }

// workers that were busy: working, starting or at a prompt, or idle while their card says they wait on something
function busyNames(tabs) {
  return tabs.filter((t) => t.role !== 'lead' &&
    (['working', 'starting', 'needs_approval'].includes(t.live) || ['working', 'blocked'].includes(t.boardStatus)))
    .map((t) => t.name);
}

function makeMarker({ reason, version, current, by, busy, pid, now = Date.now() }) {
  if (!['install', 'relaunch'].includes(reason)) throw new Error('reason must be "install" or "relaunch".');
  if (reason === 'install') {
    if (!VERSION_RX.test(String(version || ''))) throw new Error('version is needed for an install, e.g. "0.12.1" (the version being installed).');
  } else version = current; // a relaunch keeps the version
  return { v: 1, reason, version: String(version), by: String(by || ''), at: now, pid, busy: busy || [] };
}

function writeMarker(dir, m) {
  const f = markerPath(dir), tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2));
  fs.renameSync(tmp, f);
}

// Read and delete the marker at start. Returns { fire: bool, why, marker }.
function takeMarker(dir, { version, pid, now = Date.now() }) {
  const f = markerPath(dir);
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); } catch { return { fire: false, why: 'no marker (not a restart HQ started)' }; }
  try { fs.unlinkSync(f); } catch {}
  let m;
  try { m = JSON.parse(raw); } catch { return { fire: false, why: 'marker unreadable' }; }
  if (!m || typeof m !== 'object' || !MAX_AGE[m.reason]) return { fire: false, why: 'marker has no known reason' };
  const age = now - Number(m.at);
  if (!(age >= 0 && age <= MAX_AGE[m.reason])) return { fire: false, why: `marker too old (${Math.round(age / 1000)} s)`, marker: m };
  if (m.version !== version) return { fire: false, why: `marker names version ${m.version}, running ${version} (install failed or a manual start)`, marker: m };
  if (m.pid === pid) return { fire: false, why: 'marker written by this same process', marker: m };
  return { fire: true, why: 'ok', marker: m };
}

function cleanName(n) { return cleanCtl(String(n || '')).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60); }
function noteText(m) {
  const reason = m.reason === 'install' ? `installing ${m.version}` : 'a relaunch';
  const names = (Array.isArray(m.busy) ? m.busy : []).map(cleanName).filter(Boolean).slice(0, 20);
  return `[Claude HQ, automatic] HQ restarted after ${reason}. These workers were busy: ${names.length ? names.join(', ') : 'none'}. ` +
    'Resume them (tell each to check its state first).';
}

// Can the note be typed into the lead now? r = the lead's runtime record. Returns 'ok' or why not.
// screenEmpty / leadFocused are read by the caller (the screen shows an empty input box; HQ's window has the focus
// with the lead's tab active). r.lastManagerInput = when the manager last typed into the lead's terminal.
function leadGate(r, { screenEmpty, leadFocused, now = Date.now() }) {
  if (!r || !r.proc) return 'the lead is not running';
  if (!r.ready) return 'the lead is starting';
  if (r.live === 'needs_approval') return 'a prompt is open in the lead';
  if (r.rcTyping) return 'Remote Control is typing';
  if (r.queue.length || r.enterOwed || r.leftToManager || r.flushing) return 'other typing is pending';
  const quiet = r.live === 'working' && !r.approvalAnswered &&
    now - (r.lastOut || 0) >= QUIET_MS && now - (r.lastHookAt || 0) >= QUIET_MS;
  if (r.live !== 'waiting' && !quiet) return 'the lead is busy';
  if (!screenEmpty) return 'the lead\'s input box is not empty (a draft, or a question on screen)';
  if (leadFocused && now - (r.lastManagerInput || 0) < TYPED_MS) return 'the manager is typing in the Team Lead tab';
  return 'ok';
}

module.exports = { FILE, MAX_AGE, WAIT_MS, TYPED_MS, markerPath, busyNames, makeMarker, writeMarker, takeMarker, noteText, leadGate };
