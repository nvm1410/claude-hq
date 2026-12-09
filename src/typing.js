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
// r is the tab's runtime record: { proc, ready, live, rcTyping, queue[], typingUntil, permSeq, lastManagerInput }.
const { cleanCtl } = require('./safe-text');

const FIRST_MS = 600;   // before the first paste
const ENTER_MS = 250;   // paste -> Enter
const NEXT_MS = 1200;   // Enter -> next paste

// A session still marked "working" with a message waiting, that has printed nothing and sent no hook for QUIET_MS,
// is idle in fact: while Claude Code works its spinner and timer redraw all the time, and a permission prompt always
// sends a hook (which marks it "needs approval"). This is what happens after the manager presses Esc mid-turn: Claude
// Code stops without a Stop hook, and nothing else would say the session is idle again.
const QUIET_MS = 10000;
function quietIdle(r, now = Date.now()) {
  return !!r.proc && !!r.ready && r.live === 'working' && !r.rcTyping && (r.queue.length > 0 || !!r.enterOwed) &&
    now - (r.lastOut || 0) >= QUIET_MS && now - (r.lastHookAt || 0) >= QUIET_MS;
}

function canType(r) { return !!r.proc && !!r.ready && r.live === 'waiting' && !r.rcTyping && !r.enterOwed; }
function pasteOf(text) { return '\x1b[200~' + cleanCtl(String(text)) + '\x1b[201~'; }

function createTyping({ log = () => {}, timers = { setTimeout, clearTimeout } } = {}) {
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
    const proc = r.proc;
    const m = r.queue.shift();
    const perm = r.permSeq || 0;
    const at = Date.now();
    proc.write(pasteOf(m));
    r.typingUntil = at + ENTER_MS + 100;
    timers.setTimeout(() => {
      if (r.proc !== proc) { // the session stopped before the Enter: the message was never sent, keep it first in line
        r.queue.unshift(m); r.flushing = false; r.typingUntil = 0;
        log('typing: session stopped before Enter, message kept', label);
        return;
      }
      if (canType(r) && (r.permSeq || 0) === perm) {
        proc.write('\r');
        if (r.queue.length) { r.typingUntil = Date.now() + NEXT_MS + ENTER_MS + 100; timers.setTimeout(() => step(r, label), NEXT_MS); }
        else { r.flushing = false; r.typingUntil = 0; }
        return;
      }
      // something came up between the paste and the Enter: never press Enter on it
      r.enterOwed = { at, proc };
      r.flushing = false; r.typingUntil = 0;
      log('typing: Enter held, the session is', r.live, (r.permSeq || 0) !== perm ? '(permission prompt since the paste)' : '', label);
    }, ENTER_MS);
  }
  // an Enter held after a paste: sent once the session is idle again (same process, manager has not typed since)
  function settleEnter(r, label) {
    const o = r.enterOwed;
    if (!o || r.flushing) return false;
    if (r.proc !== o.proc) { r.enterOwed = null; log('typing: held Enter dropped (the session restarted)', label); return flush(r, label); }
    if ((r.lastManagerInput || 0) > o.at) { r.enterOwed = null; log('typing: held Enter left to the manager (they typed in the session)', label); return flush(r, label); }
    if (!(o.proc === r.proc && r.ready && r.live === 'waiting' && !r.rcTyping)) return false;
    r.flushing = true;
    timers.setTimeout(() => {
      r.flushing = false;
      const ok = r.enterOwed === o && r.proc === o.proc && r.ready && r.live === 'waiting' && !r.rcTyping && !((r.lastManagerInput || 0) > o.at);
      r.enterOwed = null;
      if (ok) { o.proc.write('\r'); log('typing: held Enter sent', label); }
      if (r.queue.length) timers.setTimeout(() => flush(r, label), NEXT_MS);
    }, FIRST_MS);
    return true;
  }
  return { flush, canType };
}

module.exports = { createTyping, canType, pasteOf, quietIdle, QUIET_MS };
