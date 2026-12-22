// What keys_run has running, and what its last commands printed (since 0.23.0).
//
// A session's call can be cut off while HQ goes on running the command: Claude Code gave up after 60 seconds (its limit
// for an HTTP server without a `timeout`, see writeSessionFiles), the manager pressed Esc, the session was restarted. The
// session then thought the command had failed and sent it again, which for a payment or a deploy means twice. So:
// - a command that is still running is never started a second time, whoever sends it;
// - a result that never reached the session that asked for it is handed over when that session sends the command again,
//   instead of running it again;
// - a command that was running when HQ itself stopped is not started again before the session was told so once.
// "The same command" = the same text, in the same folder, with the same keys (the shell and the time limit don't count).
//
// Everything kept here is already redacted (src/keys.js). Results stay in memory. The file (key-runs.json) holds only the
// commands running right now: id, who, when, folder, key names, the redacted command and a hash, never output.
const fs = require('fs');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');

const KEEP_MS = 12 * 3600_000; // a finished command's result
const KEEP_MAX = 60;
const LOST_MS = 24 * 3600_000; // a command HQ lost sight of
const ALIVE_MS = 15 * 60_000;  // no command may run longer than 10 minutes: after that, a process with its number is another

const aliveNow = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function sigOf({ command, cwd, names }) {
  return crypto.createHash('sha256').update(JSON.stringify([String(command).trim(), String(cwd).toLowerCase(), [...names].sort()])).digest('hex');
}

function createKeyRuns({ file = null, log = () => {}, now = Date.now, alive = aliveNow } = {}) {
  let list = []; // oldest first: { id, sig, tabId, by, cwd, names, cmd, at, pid, endedAt, text, delivered, lost, told, done }
  if (file) {
    const l = loadJson(file, { log, isValid: (o) => !!o && Array.isArray(o.running) });
    if (l.status === 'ok') {
      list = l.data.running.filter((r) => r && r.sig && r.id && now() - r.at < LOST_MS).map((r) => ({ ...r, lost: true }));
      if (list.length) log('keys:', list.length, 'command(s) were running when Claude HQ stopped');
    }
  }
  const isRunning = (r) => !r.lost && !r.endedAt;
  function save() {
    if (!file) return;
    const running = list.filter((r) => isRunning(r) || (r.lost && !r.told)).map(({ id, sig, tabId, by, cwd, names, cmd, at, pid }) => ({ id, sig, tabId, by, cwd, names, cmd, at, pid }));
    try { if (running.length || fs.existsSync(file)) atomicWrite(file, JSON.stringify({ running }, null, 1)); } catch (e) { log('key-runs save', e.code || e.message); }
  }
  function prune() {
    const t = now();
    list = list.filter((r) => isRunning(r) || (r.lost ? t - r.at < LOST_MS : t - r.endedAt < KEEP_MS));
    // what a session has not seen yet goes last
    for (const pick of [(r) => r.endedAt && r.delivered, (r) => r.endedAt]) {
      while (list.length > KEEP_MAX) { const i = list.findIndex(pick); if (i < 0) break; list.splice(i, 1); }
    }
  }
  // May this command start? { run } when it may (it is registered from this moment, so a second call that comes in
  // before the first has really started is caught too), else { why: 'running' | 'kept' | 'lost', run }.
  function begin(o) {
    prune();
    const sig = sigOf(o), same = list.filter((r) => r.sig === sig).reverse();
    const running = same.find(isRunning);
    if (running) return { why: 'running', run: running };
    const lost = same.find((r) => r.lost && !r.told);
    if (lost) {
      const still = now() - lost.at < ALIVE_MS && alive(lost.pid);
      if (!still) { lost.told = true; save(); }
      return { why: 'lost', run: lost, still };
    }
    const kept = same.find((r) => r.endedAt && !r.delivered && r.tabId === o.tabId);
    if (kept) return { why: 'kept', run: kept };
    const run = { id: 'R' + crypto.randomBytes(3).toString('hex'), sig, tabId: o.tabId, by: o.by, cwd: o.cwd, names: o.names, cmd: '', at: now(), pid: 0, endedAt: 0, text: '', delivered: false };
    run.done = new Promise((r) => { run.finished = r; });
    list.push(run);
    return { run };
  }
  function started(run, { cmd, pid }) { run.cmd = cmd; run.pid = pid || 0; save(); }
  function end(run, text) { run.endedAt = now(); run.text = text; save(); run.finished(); }
  // it never ran (refused, a key could not be read): nothing to remember
  function drop(run) { list = list.filter((r) => r !== run); save(); run.finished(); }

  const byId = (id) => list.find((r) => r.id.toLowerCase() === String(id || '').trim().toLowerCase()) || null;
  const running = (tabId) => list.filter((r) => isRunning(r) && (!tabId || r.tabId === tabId));
  function all() { prune(); return list.slice().reverse(); }
  return { begin, started, end, drop, byId, running, all, save };
}

module.exports = { createKeyRuns, sigOf, KEEP_MS, KEEP_MAX };
