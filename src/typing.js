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
// - The manager's own draft is never touched (since 0.15.0). Before every paste the session's screen (src/screen.js)
//   must show an empty input box, and the manager must not have typed there for TYPED_MS; else the message keeps its
//   place and main tries again every 2 s. Any question or dialog replaces the input box, and some send no hook. Before
//   the Enter the box must hold HQ's paste. Grey example text and suggestions do not count as text.
// - What the manager types between that look at the screen and the Enter (about 0.4 s) is held and passed on right
//   after the Enter, so it can not get into HQ's message.
// - Nothing is lost: pending(r) is every message not sent yet, also one pasted without its Enter; main saves it at
//   every change (onQueue), and a session that stops before the Enter gets the message again.
// - When the manager typed into a session after HQ's paste, the Enter is left to them and nothing more is typed there
//   until their input box is empty again (main clears r.leftToManager), so the next message is not joined to theirs.
// r is the tab's runtime record: { proc, ready, live, rcTyping, queue[], typingUntil, permSeq, lastManagerInput,
// quietIdle, approvalAnswered, leftToManager, inFlight, holding, held, waitWhy, handed }.
// A queue item is a text, or { text, lead: true, id } for a message of the Team Lead, which a busy session may get
// between two steps instead (src/step-delivery.js). Until it is known whether that worked (r.handed) nothing is typed.
// A helper agent of a session at rest can bring up a prompt too: neither the paste nor a held Enter goes in while one of its
// steps has just begun (helperAsks, src/step-gate.js), a minute at most.
// r.limitHolds(): the plan's usage limit stopped it and it does not go on by itself (src/plan-limit.js): a message would be
// refused and lie there, so it waits for the reset. Into one that goes on by itself HQ types.
// r.connectFirst(): a worker gets its Remote Control back before new work is typed, for a moment at most
// (src/worker-remote.js).
const { cleanCtl } = require('./safe-text');
const { textOf } = require('./step-delivery');
const { helperAsks } = require('./step-gate');
const HELPER = 'a step of a helper agent there may still ask something';

const FIRST_MS = 600;   // before the first paste
const ENTER_MS = 250;   // paste -> Enter
const NEXT_MS = 1200;   // Enter -> next paste
const TYPED_MS = 5000;  // the manager typed in that tab less than this ago: wait
const AGAIN_MS = 250;   // the paste is not drawn yet: look again...
const AGAIN_MAX = 10;   // ...this many times before the Enter is held
const HOLD_MAX_MS = 5000; // never hold the manager's keys longer than this
const GIVE_MS = 80;     // Enter -> the held keys, so Claude does not read both as one paste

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
    (r.queue.length > 0 || !!r.enterOwed || !!r.handed) &&
    now - (r.lastOut || 0) >= QUIET_MS && now - (r.lastHookAt || 0) >= QUIET_MS;
}

function canType(r) { return !!r.proc && !!r.ready && r.live === 'waiting' && !r.rcTyping && !r.enterOwed && !r.leftToManager && !r.handed && !(r.limitHolds && r.limitHolds()) && !(r.connectFirst && r.connectFirst()); }
function pasteOf(text) { return '\x1b[200~' + cleanCtl(String(text)) + '\x1b[201~'; }

// every message not sent yet, in order: the ones handed over but not confirmed, or the one pasted without its Enter, first
function pendingItems(r) {
  const first = r.inFlight != null ? [r.inFlight] : r.enterOwed && r.enterOwed.text != null ? [r.enterOwed.item ?? r.enterOwed.text] : [];
  return [...(r.handed ? r.handed.items : []), ...first, ...r.queue];
}
const pending = (r) => pendingItems(r).map(textOf);

// screenOk(r, phase, message): does its screen allow the 'paste' / the 'enter' (for the Enter: does the input box show
// this message, HQ's own paste)? true, or { why, notIdle: it is at a question or at work, empty: the box is there but
// empty }. May return a promise.
// onNotIdle(r, label): a session idle only by quietIdle is not idle after all, says its screen.
// onQueue(r, label): pending(r) changed.
function createTyping({ log = () => {}, timers = { setTimeout, clearTimeout }, screenOk = null, onNotIdle = () => {}, onQueue = () => {} } = {}) {
  function screenCheck(r, phase, cb, message) {
    if (!screenOk) return cb(true, {});
    const no = (a) => (a && typeof a === 'object' ? a : { why: 'the screen shows no input box to type into', notIdle: true });
    Promise.resolve().then(() => screenOk(r, phase, message)).then((a) => cb(a === true, a === true ? {} : no(a)), () => cb(false, no()));
  }
  // not now: the message keeps its place, main tries again
  function wait(r, label, why) {
    r.flushing = false; r.typingUntil = 0;
    if (r.waitWhy !== why) { r.waitWhy = why; log('typing:', label, '-', r.queue.length, 'waiting:', why); }
  }
  // ---- the manager's keys, held from the look at the screen to the Enter
  function hold(r, d) {
    if (!r.holding) return false;
    if (Date.now() - r.holding > HOLD_MAX_MS) { giveBack(r); return false; }
    r.held = (r.held || '') + d;
    return true;
  }
  function giveBack(r) {
    const d = r.held; r.held = ''; r.holding = 0;
    if (d && r.proc) r.proc.write(d);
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
    if (Date.now() - (r.lastManagerInput || 0) < TYPED_MS) return wait(r, label, 'you are typing there');
    if (helperAsks(r)) return wait(r, label, HELPER);
    r.holding = Date.now(); r.held = '';
    screenCheck(r, 'paste', (ok, no) => {
      if (ok) return paste(r, label);
      giveBack(r);
      wait(r, label, no.why);
      if (no.notIdle && r.quietIdle) onNotIdle(r, label);
    });
  }
  function paste(r, label) {
    if (!r.queue.length || !canType(r)) { giveBack(r); r.flushing = false; r.typingUntil = 0; return; }
    if (helperAsks(r)) { giveBack(r); return wait(r, label, HELPER); } // it began while the screen was read
    const proc = r.proc;
    const m = r.queue.shift();
    const perm = r.permSeq || 0;
    const at = Date.now();
    r.inFlight = m;
    if (r.waitWhy) { log('typing:', label, '- typed now, it waited because', r.waitWhy); r.waitWhy = ''; }
    proc.write(pasteOf(textOf(m)));
    r.typingUntil = at + ENTER_MS + 100;
    let looks = 0;
    const look = () => screenCheck(r, 'enter', (screenOk, no) => {
      if (r.proc !== proc) { // the session stopped before the Enter: the message was never sent, keep it first in line
        r.inFlight = null; r.holding = 0; r.held = '';
        r.queue.unshift(m); r.flushing = false; r.typingUntil = 0;
        log('typing: session stopped before Enter, message kept', label);
        return;
      }
      const same = canType(r) && (r.permSeq || 0) === perm;
      if (!screenOk && no.empty && same && ++looks <= AGAIN_MAX) { r.typingUntil = Date.now() + AGAIN_MS + 100; timers.setTimeout(look, AGAIN_MS); return; }
      r.inFlight = null;
      if (screenOk && same) {
        proc.write('\r'); r.deliveredAt = Date.now();
        if (r.held) timers.setTimeout(() => giveBack(r), GIVE_MS); else r.holding = 0;
        onQueue(r, label);
        if (r.queue.length) { r.typingUntil = Date.now() + NEXT_MS + ENTER_MS + 100; timers.setTimeout(() => step(r, label), NEXT_MS); }
        else { r.flushing = false; r.typingUntil = 0; }
        return;
      }
      // something came up between the paste and the Enter: never press Enter on it
      r.enterOwed = { at, proc, text: textOf(m), item: m };
      r.flushing = false; r.typingUntil = 0;
      if (r.held) r.lastManagerInput = Date.now() + 1; // their keys go in behind the paste: that Enter is theirs now
      giveBack(r);
      log('typing: Enter held, the session is', r.live, (r.permSeq || 0) !== perm ? '(permission prompt since the paste)' : '', !screenOk ? '(' + no.why + ')' : '', label);
      if (!screenOk && no.notIdle && r.quietIdle) onNotIdle(r, label);
    }, textOf(m));
    timers.setTimeout(look, ENTER_MS);
  }
  // an Enter held after a paste: sent once the session is idle again (same process, manager has not typed since)
  function settleEnter(r, label) {
    const o = r.enterOwed;
    if (!o || r.flushing) return false;
    if (r.proc !== o.proc) { // the session restarted, its input box is gone: type the message again
      r.enterOwed = null;
      if (o.text != null) r.queue.unshift(o.item ?? o.text);
      log('typing: held Enter dropped (the session restarted), message typed again', label);
      return flush(r, label);
    }
    if ((r.lastManagerInput || 0) > o.at) {
      // their input box holds HQ's paste plus what they typed: wait until it is empty again before the next message
      r.enterOwed = null; r.leftToManager = true; onQueue(r, label);
      log('typing: held Enter left to the manager (they typed in the session); next message waits for an empty input box', label);
      return false;
    }
    if (!(o.proc === r.proc && r.ready && r.live === 'waiting' && !r.rcTyping)) return false;
    r.flushing = true;
    timers.setTimeout(() => screenCheck(r, 'enter', (screenOk, no) => {
      r.flushing = false;
      if (!screenOk && no.empty && r.enterOwed === o && r.proc === o.proc && o.text != null && !((r.lastManagerInput || 0) > o.at)) {
        r.enterOwed = null; r.queue.unshift(o.item ?? o.text); // the paste is gone and nobody sent it
        log('typing: the paste is no longer in the input box, message typed again', label);
        return;
      }
      if (!screenOk) {
        if (r.waitWhy !== no.why) { r.waitWhy = no.why; log('typing: held Enter kept:', no.why, label); }
        if (no.notIdle && r.quietIdle) onNotIdle(r, label);
        return;
      }
      const ok = r.enterOwed === o && r.proc === o.proc && !(r.limitHolds && r.limitHolds()) && r.ready && r.live === 'waiting' && !r.rcTyping && !((r.lastManagerInput || 0) > o.at) && !helperAsks(r);
      if (ok) { r.enterOwed = null; r.waitWhy = ''; o.proc.write('\r'); r.deliveredAt = Date.now(); log('typing: held Enter sent', label); onQueue(r, label); }
      else return; // looked at again at the next try
      if (r.queue.length) timers.setTimeout(() => flush(r, label), NEXT_MS);
    }, o.text), FIRST_MS);
    return true;
  }
  return { flush, canType, hold };
}

module.exports = { createTyping, canType, pasteOf, quietIdle, pending, pendingItems, QUIET_MS, TYPED_MS };
