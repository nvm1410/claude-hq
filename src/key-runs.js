// What keys_run has running, and what its last commands printed (since 0.23.0).
//
// A session's call can be cut off while HQ goes on running the command: Claude Code gave up after 60 seconds (its limit
// for an HTTP server without a `timeout`, see writeSessionFiles), the manager pressed Esc, the session was restarted. The
// session then thought the command had failed and sent it again, which for a payment or a deploy means twice. So:
// - a command that is still running is never started a second time, whoever sends it;
// - a result that never reached the session that asked for it is handed over when that session sends the command again,
//   instead of running it again;
// - a command whose result nobody can have any more (HQ stopped meanwhile, or it was kept too long) is not started again
//   before the session that sends it was told so once: "it ran, check first". So is one of another session whose result
//   nobody has seen. Each session is told for itself, and it counts only once that answer has really gone out.
// - a run is settled when a session that knew of it saw the result of a later run of the same command, or when another session
//   read its result: then no further session is told of it, only the one that started it.
// "The same command" = the same text, in the same folder, with the same keys (the shell and the time limit don't count).
//
// Everything kept here is already redacted (src/keys.js). Results stay in memory. The file (key-runs.json) holds the
// commands that run now and those whose result was not seen: id, who, when, folder, key names, the redacted command, a hash
// and which sessions were told, never output.
const fs = require('fs');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');

const KEEP_MS = 12 * 3600_000; // a finished command's result
const KEEP_MAX = 60;
const LOST_MS = 7 * 24 * 3600_000; // that a command ran and nobody saw its result
const LOST_MAX = 300;
const ARRIVED_MS = 3000; // an answer that went out to a Claude that ends within this time may not have been written down by it
const ALIVE_MS = 15 * 60_000;  // no command may run longer than 10 minutes: after that, a process with its number is another

const aliveNow = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function sigOf({ command, cwd, names }) {
  return crypto.createHash('sha256').update(JSON.stringify([String(command).trim(), String(cwd).toLowerCase(), [...names].sort()])).digest('hex');
}

function createKeyRuns({ file = null, log = () => {}, now = Date.now, alive = aliveNow, arrivedMs = ARRIVED_MS } = {}) {
  let list = []; // oldest first: { id, sig, tabId, by, cwd, names, cmd, at, pid, endedAt, text, delivered, lost, told: [tabId], done }
  if (file) {
    const l = loadJson(file, { log, isValid: (o) => !!o && Array.isArray(o.runs) });
    if (l.status === 'ok') {
      list = l.data.runs.filter((r) => r && r.sig && r.id && now() - r.at < LOST_MS).map((r) => ({ ...r, told: Array.isArray(r.told) ? r.told : [], lost: true }));
      if (list.length) log('keys:', list.length, 'command(s) whose result was not seen before Claude HQ stopped,', list.filter((r) => !r.endedAt).length, 'of them still running then');
    }
  }
  const isRunning = (r) => !r.lost && !r.endedAt;
  const fresh = new Set(); // went out a moment ago (settle): a run, or its id + the session told; not in the file yet
  function save() {
    if (!file) return;
    const runs = list.filter((r) => (!r.delivered || fresh.has(r)) && (r.cmd || r.lost)).map(({ id, sig, tabId, by, cwd, names, cmd, at, pid, endedAt, told, settled }) =>
      ({ id, sig, tabId, by, cwd, names, cmd, at, pid, endedAt, told: told.filter((x) => !fresh.has(id + x)), ...(settled && !fresh.has(id + '=') ? { settled } : {}) }));
    try { if (runs.length || fs.existsSync(file)) atomicWrite(file, JSON.stringify({ runs }, null, 1)); } catch (e) { log('key-runs save', e.code || e.message); }
  }
  function prune() {
    const t = now();
    // a result nobody saw is not kept for ever, that the command ran is kept longer
    const forget = (r) => { r.text = ''; r.lost = true; };
    for (const r of list) if (!isRunning(r) && !r.lost && !r.delivered && t - r.endedAt >= KEEP_MS) forget(r);
    list = list.filter((r) => isRunning(r) || (r.lost ? t - r.at < LOST_MS : t - r.endedAt < KEEP_MS));
    const results = () => list.filter((r) => !isRunning(r) && !r.lost), lost = () => list.filter((r) => r.lost);
    for (let l = results(); l.length > KEEP_MAX; l = results()) {
      const seen = l.find((r) => r.delivered); // what a session has not seen yet goes last
      if (seen) list.splice(list.indexOf(seen), 1); else forget(l[0]);
    }
    for (let l = lost(); l.length > LOST_MAX; l = lost()) list.splice(list.indexOf(l[0]), 1);
  }
  // May this command start? { run } when it may (it is registered from this moment, so a second call that comes in
  // before the first has really started is caught too), else { why, run }: 'running'; 'kept': its own result, not seen yet;
  // 'lost': it ran, or was running, and its result is gone (still: its process is there); 'unseen': another session's result,
  // which nobody has seen. Whoever passes 'lost' (not still) or 'unseen' on calls told() once that has gone out.
  function begin(o) {
    prune();
    const sig = sigOf(o), same = list.filter((r) => r.sig === sig).reverse();
    const running = same.find(isRunning);
    if (running) return { why: 'running', run: running };
    const there = same.find((r) => r.lost && !r.endedAt && now() - r.at < ALIVE_MS && alive(r.pid));
    if (there) return { why: 'lost', run: there, still: true };
    const kept = same.find((r) => !r.lost && !r.delivered && r.tabId === o.tabId);
    if (kept) return { why: 'kept', run: kept };
    const news = same.find((r) => !r.delivered && !r.told.includes(o.tabId) && !(r.settled && r.tabId !== o.tabId));
    if (news) return { why: news.lost ? 'lost' : 'unseen', run: news, still: false };
    const run = { id: 'R' + crypto.randomBytes(3).toString('hex'), sig, tabId: o.tabId, by: o.by, cwd: o.cwd, names: o.names, cmd: '', at: now(), pid: 0, endedAt: 0, text: '', delivered: false, told: [] };
    run.done = new Promise((r) => { run.finished = r; });
    list.push(run);
    return { run };
  }
  function started(run, { cmd, pid }) { run.cmd = cmd; run.pid = pid || 0; save(); }
  function end(run, text) { run.endedAt = now(); run.text = text; save(); run.finished(); }
  // An answer has gone out (src/keys.js). alive(): the session's Claude it went to still runs. One that ended right after may
  // not have written it down, so it counts for good, and leaves the file, only when that Claude is still there a moment later.
  function settle(keys, set, unset, here) {
    set(); keys.forEach((k) => fresh.add(k));
    const t = setTimeout(() => { keys.forEach((k) => fresh.delete(k)); if (!here()) unset(); save(); }, arrivedMs);
    if (t.unref) t.unref();
  }
  const delivered = (run, here = () => true) => {
    settle([run], () => { run.delivered = true; }, () => { run.delivered = false; }, here);
    settled(list.filter((r) => r !== run && r.sig === run.sig && r.at <= run.at && !r.delivered), here); // it was told of all of them, or it could not have started this one
  };
  function settled(l, here) {
    l = l.filter((r) => !r.settled);
    if (l.length) settle(l.map((r) => r.id + '='), () => l.forEach((r) => { r.settled = true; }), () => l.forEach((r) => { r.settled = false; }), here);
  }
  // the session was told about this run, and so about every earlier one of the same command; read: it got its result
  function told(run, tabId, here = () => true, read = false) {
    if (read) settled([run], here);
    const l = list.filter((r) => r.sig === run.sig && r.at <= run.at && !isRunning(r) && !r.told.includes(tabId));
    settle(l.map((r) => r.id + tabId), () => l.forEach((r) => r.told.push(tabId)), () => l.forEach((r) => { r.told = r.told.filter((x) => x !== tabId); }), here);
  }
  // it never ran (refused, a key could not be read): nothing to remember
  function drop(run) { list = list.filter((r) => r !== run); save(); run.finished(); }

  const byId = (id) => list.find((r) => r.id.toLowerCase() === String(id || '').trim().toLowerCase()) || null;
  const running = (tabId) => list.filter((r) => isRunning(r) && (!tabId || r.tabId === tabId));
  function all() { prune(); return list.slice().reverse(); }
  return { begin, started, end, drop, delivered, told, byId, running, all, save };
}

module.exports = { createKeyRuns, sigOf, KEEP_MS, KEEP_MAX, LOST_MS, LOST_MAX, ARRIVED_MS };
