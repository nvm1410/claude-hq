// Did a session HQ started really come up? (since 0.23.1)
//
// On 23 Dec 2026 three of five workers woken after a start of HQ never came up, and nobody noticed: Claude Code was
// updating itself. Its npm update leaves a small text file at claude.exe for some seconds until the new program is put
// there (3 to 6 s measured, with a moment in which there is no file at all). Windows refuses to run that file (error 216, an
// event 1109 in the Application log): no process, no output, only an exit code. So:
// - before a start HQ looks whether claude.exe is a program (startable, src/claude-bin.js) and waits until it is
//   (WAIT_MS at most);
// - a start that ends before Claude reported (its SessionStart hook or first hq call), or does not report within UP_MS,
//   is made once more. Only one with an EMPTY screen is ended for that: whatever stands there may be a
//   question (first run, a damaged settings file, a login), in words HQ does not know. It is left alone and counts as
//   waiting for the manager. One that ended at such a question, or after the manager's keys, is not started again;
// - when that fails too, the Team Lead gets one note. What the session was to get stays in its queue: nothing is typed
//   before a session is up, so nothing is lost or typed twice.
// - the Team Lead is always tried twice. It keeps its conversation; only the manager starts a new one.
// Any other session without a message or a task waiting (the manager opened its tab) is started again only when no process
// began at all; the rest they see on the tab.
const DEV_S = process.env.HQ_DEV === '1' && /^\d+$/.test(process.env.HQ_DEV_CLAUDE_WAIT || '') ? Number(process.env.HQ_DEV_CLAUDE_WAIT) : null;
const WAIT_MS = DEV_S === null ? 120_000 : DEV_S * 1000; // for claude.exe to be a program again
const LOOK_MS = 500;
const UPDATING = 'Claude Code is being updated';
const UP_MS = 20_000;     // no report after this long...
const SLOW_MS = 60_000;   // ...or this long while it still prints
const PRINTS_MS = 5000;
const AGAIN_MS = 3000;    // before the second start: what stopped the first may pass
const TICK_MS = 1000;

// what an exit code of a start that made no process means, as far as it helps
const CODES = { 2: 'the program was not found', 5: 'Windows refused access', 32: 'the program file was in use', 193: 'the file is not a program', 216: 'the file is not a program', 1455: 'Windows has too little memory left' };
const endWhy = (code, began) => (began ? `Claude ended right after its start (exit code ${code})` : `Windows could not start Claude Code (error ${code}${CODES[code] ? ': ' + CODES[code] : ''})`);

// o: R(id) -> runtime record; alive(tab): still open and HQ is not quitting; notStartable(): why claude.exe can't be started now, or ''; lookAgain(cb): the same in the background
// start(tab, cols, rows), end(tab): ends its terminal; owes(tab): how many messages (and its task) wait for it; asking(r): a question is on its screen; shows(r): anything is; mayAsk(tab): it counts as waiting for the manager from
// now on (false: it does not ask, its input box is there)
// waiting(tab, why), failed(tab, why, tell), cameUp(tab, told): what the tab and the Team Lead are told
function createStartWatch({ log, R, alive, notStartable, lookAgain, start, end, owes, asking, shows, mayAsk, waiting, failed, cameUp, timers = globalThis, now = Date.now }) {
  const held = new Set(); // the waits going on: a second session needs no look of its own
  const drop = (r, w) => { held.delete(w); if (r.startWait === w) r.startWait = null; };
  // true: claude.exe can't be started now; the start is made as soon as it can
  function hold(tab, cols, rows) {
    const r = R(tab.id);
    if (r.startWait) return true;
    if (r.startGo) return (r.startGo = false); // its own wait is over, also when another session still looks
    const [other] = held, why = other ? other.why : notStartable();
    if (!why && !other) return false;
    const w = r.startWait = { why: why || UPDATING, at: now() };
    held.add(w);
    log('start:', tab.name, 'waits:', w.why);
    waiting(tab, w.why);
    let good = 0;
    const look = () => lookAgain((no) => {
      if (!alive(tab) || R(tab.id) !== r || r.proc) return drop(r, w);
      if (no) w.why = no;
      good = no ? 0 : good + 1;
      if (good === 2) { // twice in a row: the file is not still being written
        drop(r, w); r.startGo = true;
        log('start:', tab.name, 'goes on after', now() - w.at, 'ms');
        return start(tab, cols, rows);
      }
      if (no && now() - w.at >= WAIT_MS) { drop(r, w); return giveUp(tab, r, no); }
      timers.setTimeout(look, LOOK_MS);
    });
    timers.setTimeout(look, LOOK_MS);
    return true;
  }
  // told once for each message: again only when another one waits since
  function giveUp(tab, r, why) {
    const n = owes(tab), tell = n > (r.startNoted || 0);
    r.startTries = 0; r.startFailed = why;
    if (tell) r.startNoted = n;
    log('start:', tab.name, 'did not come up:', why + '; given up');
    failed(tab, why, tell);
  }
  function spawned(tab) { const r = R(tab.id); r.startTries = (r.startTries || 0) + 1; r.startUp = r.startTold = r.startAsked = false; r.startAge = 0; r.startSeen = now(); }
  function again(tab, r, why) {
    if (r.startTries >= 2) { giveUp(tab, r, why); return false; }
    log('start:', tab.name, 'did not come up:', why + '; starting it once more');
    return true;
  }
  const typed = (r) => (r.lastManagerInput || 0) > (r.startedAt || 0);
  // its process ended. true: it is started again, so the tab does not say "exited"
  function exited(tab, code, began) {
    const r = R(tab.id);
    if (r.startUp) return false;
    const why = endWhy(code, began);
    if (began && (r.startAsked || typed(r))) {
      if (owes(tab)) giveUp(tab, r, `it was ended at what it asked or showed at its start (exit code ${code})`); else r.startTries = 0;
      return false;
    }
    if (r.ready || r.startTold || (began && !owes(tab) && tab.role !== 'lead')) { r.startTries = 0; log('start:', tab.name + ':', why); return false; }
    if (!again(tab, r, why)) return false;
    timers.setTimeout(() => { if (alive(tab) && R(tab.id) === r && !r.proc) start(tab); }, AGAIN_MS);
    return true;
  }
  // every second for each tab
  function tick(tab) {
    const r = R(tab.id), t = now(), gap = t - (r.startSeen || t);
    r.startSeen = t;
    if (!r.proc || r.ready || r.startUp || r.startTold) return;
    if (!r.startAsked && asking(r)) r.startAsked = true;
    r.startAge = (r.startAge || 0) + Math.min(gap, 2 * TICK_MS); // a PC that slept did not give it time to start
    if (r.startAge < UP_MS || !owes(tab) || asking(r)) return;
    const prints = t - (r.lastOut || 0) < PRINTS_MS;
    if (prints && r.startAge < SLOW_MS) return;
    const why = `Claude has not reported ${Math.round(r.startAge / 1000)} seconds after its start`;
    if (shows(r)) { // maybe a question: never ended
      r.startTold = r.startAsked = true;
      log('start:', tab.name + ':', why, 'and shows something: left alone');
      if (!mayAsk(tab)) giveUp(tab, r, why);
      return;
    }
    if (prints || r.startAsked || typed(r)) giveUp(tab, r, why); // at work, or somebody was at work in it: never ended
    else if (again(tab, r, why)) { end(tab); start(tab); return; }
    r.startTold = true; // left running: it may still come up
  }
  // A key that may answer something (Enter, Esc, a number, y, n) while it is not up yet. An answered question: the 20 seconds
  // begin again. Anything else on its screen stays what it was: it still waits for the manager. True: answered
  function answered(r) {
    if (!asking(r) || r.startTold) return false;
    r.startAsked = true; r.startOut = ''; r.startAge = 0;
    return true;
  }
  // Claude reported: it is up
  function up(tab) {
    const r = R(tab.id);
    if (r.startUp) return;
    const told = !!r.startNoted;
    r.startUp = true; r.startTries = r.startNoted = 0; r.startFailed = '';
    cameUp(tab, told);
  }
  return { hold, spawned, exited, tick, answered, up };
}

module.exports = { createStartWatch, endWhy, WAIT_MS, LOOK_MS, UP_MS, SLOW_MS, AGAIN_MS, TICK_MS };
