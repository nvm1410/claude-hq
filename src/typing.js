// Typing HQ's own messages into a session (worker reports to the Team Lead, the manager's Ask, Send to…, the lead's
// send_to_session). Each message is a bracketed paste followed by Enter, and that Enter must never land on a
// permission or trust prompt, where it would pick the default answer. So:
// - HQ types only while the session is idle at its prompt (live "waiting"), never while it works: a permission
//   prompt can come up at any moment during a turn, and its hook reaches HQ a little later.
// - Right before the Enter it checks again: still idle, still the same process, and no permission prompt since the
//   paste. If not, the Enter is held (enterOwed) and sent once the session is idle again, unless the manager has
//   typed in that terminal meanwhile (then it is left to them).
// - Messages go one at a time, in order: a message leaves the queue only when it is pasted, so a held message keeps
//   its place.
// - Text is cleaned of control characters (ESC and the rest) before it is typed, so a message can never end the
//   bracketed paste early and type keys of its own.
// - A session that is "waiting" only because it went quiet (quietIdle below, r.quietIdle set by main) gets one more
//   check: its screen (src/screen.js) must show the empty input box before the paste, and the input box with the
//   paste in it (that very text; grey example text and suggestions do not count) before the Enter. Any question or dialog replaces the input box, and some of them send no hook.
// - When the manager typed into a session after HQ's paste, the Enter is left to them and nothing more is typed there
//   until their input box is empty again (main clears r.leftToManager), so the next message is not joined to theirs.
// r is the tab's runtime record: { proc, ready, live, rcTyping, queue[], typingUntil, permSeq, lastManagerInput,
// quietIdle, approvalAnswered, leftToManager }.
const { cleanCtl } = require('./safe-text');

const FIRST_MS = 600;   // before the first paste
const ENTER_MS = 250;   // paste -> Enter
const NEXT_MS = 1200;   // Enter -> next paste

// A session still marked "working" with a message waiting, that has printed nothing and sent no hook for QUIET_MS,
// is idle in fact: while Claude Code works its spinner and timer redraw all the time, and a permission prompt always
// sends a hook (which marks it "needs approval"). This is what happens after the manager presses Esc mid-turn: Claude
// Code stops without a Stop hook, and nothing else would say the session is idle again.
// Never after the manager answered an approval with a key (r.approvalAnswered, cleared by the next PostToolUse,
// UserPromptSubmit or Stop hook): a question with several steps, a multi-select or a "tell Claude what to do" field
// stays open after such a key and sends no hook. Main also checks the screen before it takes the session as idle.
const QUIET_MS = 10000;
function quietIdle(r, now = Date.now()) {
  return !!r.proc && !!r.ready && r.live === 'working' && !r.rcTyping && !r.approvalAnswered &&
    (r.queue.length > 0 || !!r.enterOwed) &&
    now - (r.lastOut || 0) >= QUIET_MS && now - (r.lastHookAt || 0) >= QUIET_MS;
}

function canType(r) { return !!r.proc && !!r.ready && r.live === 'waiting' && !r.rcTyping && !r.enterOwed && !r.leftToManager; }
function pasteOf(text) { return '\x1b[200~' + cleanCtl(String(text)) + '\x1b[201~'; }

// screenOk(r, phase, message): for a session idle only by quietIdle, does its screen allow the 'paste' / the 'enter'
// (for the Enter: does the input box show this message, HQ's own paste)? May return a promise.
// onNotIdle(r, label): the screen says it is not idle after all.
function createTyping({ log = () => {}, timers = { setTimeout, clearTimeout }, screenOk = null, onNotIdle = () => {} } = {}) {
  // runs cb(true) when the session needs no screen check, else cb(the screen's answer)
  function screenCheck(r, phase, cb, message) {
    if (!r.quietIdle || !screenOk) return cb(true);
    Promise.resolve().then(() => screenOk(r, phase, message)).then((ok) => cb(!!ok), () => cb(false));
  }
  // start (or keep going): returns true if a typing run was started now
  function flush(r, label = '') {
    if (r.enterOwed) return settleEnter(r, label);
    if (r.flushing || !r.queue.length || !canType(r)) return false;
    r.flushing = true;
    r.typingUntil = Date.now() + FIRST_MS + ENTER_MS + 100;
    timers.setTimeout(() => step(r, label), FIRST_MS);
    return true;
  }
  function step(r, label) {
    if (!r.queue.length || !canType(r)) { r.flushing = false; r.typingUntil = 0; return; }
    screenCheck(r, 'paste', (ok) => {
      if (ok) return paste(r, label);
      r.flushing = false; r.typingUntil = 0;
      log('typing: not typed, the screen shows no empty input box (a question or dialog is open)', label);
      onNotIdle(r, label);
    });
  }
  function paste(r, label) {
    if (!r.queue.length || !canType(r)) { r.flushing = false; r.typingUntil = 0; return; }
    const proc = r.proc;
    const m = r.queue.shift();
    const perm = r.permSeq || 0;
    const at = Date.now();
    proc.write(pasteOf(m));
    r.typingUntil = at + ENTER_MS + 100;
    timers.setTimeout(() => screenCheck(r, 'enter', (screenOk) => {
      if (r.proc !== proc) { // the session stopped before the Enter: the message was never sent, keep it first in line
        r.queue.unshift(m); r.flushing = false; r.typingUntil = 0;
        log('typing: session stopped before Enter, message kept', label);
        return;
      }
      if (screenOk && canType(r) && (r.permSeq || 0) === perm) {
        proc.write('\r');
        if (r.queue.length) { r.typingUntil = Date.now() + NEXT_MS + ENTER_MS + 100; timers.setTimeout(() => step(r, label), NEXT_MS); }
        else { r.flushing = false; r.typingUntil = 0; }
        return;
      }
      // something came up between the paste and the Enter: never press Enter on it
      r.enterOwed = { at, proc, text: m };
      r.flushing = false; r.typingUntil = 0;
      log('typing: Enter held, the session is', r.live, (r.permSeq || 0) !== perm ? '(permission prompt since the paste)' : '', !screenOk ? '(no input box with the paste on screen)' : '', label);
      if (!screenOk) onNotIdle(r, label);
    }, m), ENTER_MS);
  }
  // an Enter held after a paste: sent once the session is idle again (same process, manager has not typed since)
  function settleEnter(r, label) {
    const o = r.enterOwed;
    if (!o || r.flushing) return false;
    if (r.proc !== o.proc) { r.enterOwed = null; log('typing: held Enter dropped (the session restarted)', label); return flush(r, label); }
    if ((r.lastManagerInput || 0) > o.at) {
      // their input box holds HQ's paste plus what they typed: wait until it is empty again before the next message
      r.enterOwed = null; r.leftToManager = true;
      log('typing: held Enter left to the manager (they typed in the session); next message waits for an empty input box', label);
      return false;
    }
    if (!(o.proc === r.proc && r.ready && r.live === 'waiting' && !r.rcTyping)) return false;
    r.flushing = true;
    timers.setTimeout(() => screenCheck(r, 'enter', (screenOk) => {
      r.flushing = false;
      if (!screenOk) { log('typing: held Enter kept, no input box with the paste on screen', label); onNotIdle(r, label); return; }
      const ok = r.enterOwed === o && r.proc === o.proc && r.ready && r.live === 'waiting' && !r.rcTyping && !((r.lastManagerInput || 0) > o.at);
      r.enterOwed = null;
      if (ok) { o.proc.write('\r'); log('typing: held Enter sent', label); }
      if (r.queue.length) timers.setTimeout(() => flush(r, label), NEXT_MS);
    }, o.text), FIRST_MS);
    return true;
  }
  return { flush, canType };
}

module.exports = { createTyping, canType, pasteOf, quietIdle, QUIET_MS };
