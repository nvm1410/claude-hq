// Presses on the top bar's Remote switch, decided here in main so nothing can skip the confirmation.
//
// ON is one press. OFF needs a second press 0.5-4 s after the first ("Click again to turn off" shows on the switch
// meanwhile): one stray input (a phantom touch or pen tap when the PC wakes, a key on a focused button, one UI
// Automation Toggle) can never turn Remote Control off. A second press sooner than 0.5 s is one burst (a double
// click, a double tap, a bouncing pen), a held key's auto-repeat never counts, and any power event drops a pending
// confirmation. Presses in the first 3 s after the PC resumes, unlocks or the process thaws from a freeze are
// ignored.
//
// Every press goes to hq.log with where it came from (pointer type, event.detail, isTrusted, keyboard or not, the
// last power event and how long ago, the system idle time just before and at the press, whether the session was
// locked), so the next odd flip shows its source. A UI Automation Toggle reaches the page as an ordinary trusted
// mouse click at the switch's centre (pointerdown too). Real input resets the system idle time and UI Automation
// should not, so a press while the PC is still idle is marked (only useful when nobody uses the PC; not yet tested). Windows has no powerMonitor event for the display waking up from off or standby, so
// main also feeds the system idle time here every second: a return from 5+ minutes without input is logged, and a
// timer that fires far too late (the process was frozen by sleep or modern standby) counts as a wake.
const CONFIRM_MS = 4000;     // the second press must come within this...
const MIN_GAP_MS = 500;      // ...but not sooner: one burst of input is not a confirmation
const WAKE_GUARD_MS = 3000;  // presses this soon after a wake are ignored
const GAP_MS = 15_000;       // a 1 s sampler that fires this late: the process was frozen (sleep, modern standby)
const IDLE_LOG_S = 300;      // a return from this long without any input is logged (log only, never a guard)
const WAKE_EVENTS = new Set(['resume', 'unlock-screen', 'clock-gap', 'user-did-become-active']);

const s1 = (ms) => (ms / 1000).toFixed(1);
const clip = (v, n = 16) => String(v == null ? '' : v).replace(/[^\w .:+-]/g, '').slice(0, n);

// name: how this switch is called in hq.log; main: false for a second switch, so power events are logged once
function createSwitch({ log, getOn, setOn, onChange, name: logName = 'remote switch', main = true, now = Date.now, lockedNow = () => false, idleNow = () => null, timer = setTimeout }) {
  let armed = null;          // { at, until } after a first press while on
  let lastPower = null;      // { name, at }
  let lastTick = 0;          // the sampler's last run
  let idle = { s: 0, at: 0 }; // the last system idle sample (seconds without input)
  let locked = false;

  function power(name, extra = '') {
    lastPower = { name, at: now() };
    if (name === 'lock-screen') locked = true;
    if (name === 'unlock-screen') locked = false;
    if (main) log('power:', name + (extra ? ' ' + extra : ''));
    if (armed) { armed = null; log(logName + ': confirmation dropped by', name); onChange(); }
  }
  function checkGap(t) {
    if (lastTick && t - lastTick > GAP_MS) power('clock-gap', `(no tick for ${Math.round((t - lastTick) / 1000)} s: the PC slept or HQ was frozen)`);
    lastTick = t;
  }
  // every second from main: the system idle time (powerMonitor.getSystemIdleTime)
  function sample(idleS) {
    const t = now();
    checkGap(t);
    if (main && idle.s >= IDLE_LOG_S && idleS < idle.s) log('power: input again after', idle.s, 's without input');
    idle = { s: idleS, at: t };
  }

  const isArmed = () => !!armed && now() <= armed.until;

  function source(i) {
    const parts = [clip(i.how) || 'unknown', 'pointerType=' + (clip(i.pointerType) || '-'), 'detail=' + clip(i.detail), 'trusted=' + clip(i.isTrusted)];
    if (i.key) parts.push('key=' + clip(i.key) + (i.repeat ? ' (repeat)' : ''));
    if (i.down) parts.push('down=' + clip(i.down, 24)); // pointerdown:<type>, mousedown (no pointerdown) or none
    if (i.x != null) parts.push(`at screen ${clip(i.x)},${clip(i.y)} page ${clip(i.px)},${clip(i.py)}`);
    parts.push('windowFocus=' + clip(i.hasFocus), 'page=' + clip(i.visible));
    return parts.join(' ');
  }

  // a press from the renderer: { how: 'pointer'|'keyboard'|'programmatic', pointerType, detail, isTrusted, key,
  // repeat, x, y, hasFocus, visible }. Returns what it did.
  function press(i = {}) {
    const t = now();
    checkGap(t);
    const on = !!getOn();
    const pw = lastPower ? `${s1(t - lastPower.at)} s after ${lastPower.name}` : 'no power event since start';
    // real input (mouse, touch, pen, keys) resets Windows' idle timer; UI Automation and scripts do not, and they
    // also come in as an ordinary mouse click: still idle at the press means a program pressed the switch
    let at = null; try { at = idleNow(); } catch {}
    const atPress = at == null ? '' : `, ${at} s at the press${at >= 2 ? ' (no real input just now: a program pressed it?)' : ''}`;
    const ctx = `${source(i)}; ${pw}; idle before ${idle.s} s (sampled ${s1(t - idle.at)} s earlier)${atPress}; session ${locked || lockedNow() ? 'locked' : 'unlocked'}; switch ${on ? 'on' : 'off'}`;
    let act = null, res;
    if (lastPower && WAKE_EVENTS.has(lastPower.name) && t - lastPower.at < WAKE_GUARD_MS) res = `ignored (within ${WAKE_GUARD_MS / 1000} s of ${lastPower.name})`;
    else if (i.repeat) res = 'ignored (a held key repeating)';
    else if (!on) { armed = null; act = true; res = 'turn on'; }
    else if (isArmed() && t - armed.at < MIN_GAP_MS) res = `ignored (${t - armed.at} ms after the first press: one burst, not a confirmation)`;
    else if (isArmed()) { armed = null; act = false; res = 'turn off (confirmed)'; }
    else {
      armed = { at: t, until: t + CONFIRM_MS };
      res = `asks to confirm (click again within ${CONFIRM_MS / 1000} s to turn off)`;
      const mine = armed;
      timer(() => { if (armed === mine) { armed = null; log(logName + ': not confirmed, stays on'); onChange(); } }, CONFIRM_MS + 50);
    }
    log(logName + ': press', ctx, '->', res);
    if (act !== null) setOn(act);
    onChange();
    return res;
  }

  return { press, power, sample, isArmed };
}

module.exports = { createSwitch, CONFIRM_MS, MIN_GAP_MS, WAKE_GUARD_MS, GAP_MS };
