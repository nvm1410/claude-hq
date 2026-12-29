// Remote Control for the Team Lead: the "Remote" switch in the top row.
//
// ON: the lead's claude is started with Claude Code's own launch flag `--remote-control <name>`, so every start,
// restart, resume and new conversation of the lead connects by itself (worker tabs never get the flag). Claude Code
// prints "/remote-control is active · Continue here, on your phone, or at <link>" when it is connected.
// When that does not show up (or the switch is turned on while the lead is already running), HQ types
// `/remote-control` into the lead, but only when the lead is idle, and checks every step on a headless copy of the
// lead's screen first: Claude Code redraws only the characters that changed, so its raw output can't be matched.
// OFF: the lead is started without the flag. A lead that was connected when it stopped reconnects by itself on
// resume, so turning the switch off also disconnects it ("/remote-control" > "Disconnect this session"), at the
// lead's next idle moment if it is busy; that debt is saved and survives a restart of HQ.
//
// Safety: keys go into the lead only when it is idle (live 'waiting', started, no message waiting to be typed,
// the manager has not typed into it for a few seconds). Enter is pressed only after the screen shows exactly what
// is expected: the typed command alone in the input box with Claude's hint for it, or the Remote Control panel with
// "Disconnect this session" selected. Nothing is typed while the box holds a draft of the manager's. Else HQ's text is erased
// or the panel is closed with Esc. The manager's own keystrokes to the lead are held during those few seconds.
//
// The copy of the screen runs some milliseconds behind Claude, so a prompt could come up between HQ's look and its key.
// Therefore (src/step-gate.js): Claude Code gets its go-ahead for a tool only after HQ's last key, HQ starts only when no
// step may still ask, and before every key it stops if any hook came since it began. What it typed is taken back at
// once if no prompt can be there, else later, when the input box is surely back (r.rcLeft, cleanUp). The manager's keys
// held meanwhile are dropped when a prompt came up: they were not meant for it.
//
// Since 0.14.0 the Assistant (src/roles.js) has its own: the same code, one controller per role (createRemote is called
// once for each), each with its own saved state and its own switch. A tab that stops being the Assistant while its
// switch was on is a worker from then on, and the workers' switch decides.
// The screen HQ reads is the tab's headless copy (src/screen.js), with a longer scrollback for these tabs.
//
// Since 0.21.0 every worker tab has one too, under one switch for all of them: src/worker-remote.js says when a worker
// is wanted connected, src/remotes.js has the controllers.

const gate = require('./step-gate');
const { inputText: typedText } = require('./screen'); // all rows of the box, without Claude's grey example text

const CMD = '/remote-control';
const FLAG_WAIT_MS = 45_000;      // after a start with the flag: how long "is active" gets before HQ checks itself
const TYPED_WAIT_MS = 20_000;     // after a typed /remote-control: how long "is active" gets
const RETRY_MS = [30_000, 90_000, 240_000]; // wait before the next try after a failed one
const MAX_TRIES = 3;              // typed tries per start of the lead (or per click on the switch)
const HOOK_MS = 1500;             // a hook came less than this ago: something is going on, wait
const QUIET_MS = 8_000;           // the manager typed into the lead less than this ago: wait

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SEP = /^─{10,}/; // the rules around the input box; HQ's sessions have a name, drawn into the rule ("─── Team Lead ─")

const SCROLLBACK = 3000;

// getTab(): the tab this controller is for, or null; isMine(tab): is it that one; who: how texts name it ("the Team
// Lead"); label(tab): its whole name in the Claude app; defaults: the switch before anyone pressed it; mayBeUp(tab): its
// Claude is connected from now on, or may be; connectFirst: connect also while a message waits to be typed (that
// message waits for the connection, src/worker-remote.js)
function createRemote({ log, getTab, isMine, who, label, defaults, R, getPersist, setPersist, onChange, startTab, flush, mayBeUp = () => {}, connectFirst = false, logName = 'remote control' }) {
  let runTab = null;        // the tab a typed sequence is running in (the role can move to another tab meanwhile)
  const screenTerm = () => { const t = runTab || getTab(); const s = t && R(t.id).screen; return s ? s.term : null; };
  let status = 'off', detail = '', since = Date.now();
  let tries = 0, nextAt = 0, failNote = '', discBase = 0;
  let pending = null;       // { kind: 'enable'|'disable', until, base } after a typed Enter, while confirming
  let busy = false;         // a typed sequence is running
  let timer = null;

  const P = () => Object.assign({ on: false, owed: false }, defaults, getPersist() || {});

  function setStatus(s, d = '') {
    if (s === status && d === detail) return;
    const changedStatus = s !== status;
    status = s; detail = d;
    if (s === 'active') mayBeUp(getTab());
    if (changedStatus) { since = Date.now(); log(logName + ':', s + (d ? ' - ' + d : '')); }
    onChange();
  }

  // ------------------------------------------------------------ screen
  function screenRows() {
    const term = screenTerm(); if (!term) return [];
    const b = term.buffer.active, out = [];
    for (let y = b.baseY; y < b.baseY + term.rows; y++) { const l = b.getLine(y); out.push(l ? l.translateToString(true) : ''); }
    return out;
  }
  // the whole buffer (scrollback too), wrapped rows joined
  function allLines() {
    const term = screenTerm(); if (!term) return [];
    const b = term.buffer.active, out = [];
    for (let y = 0; y < b.length; y++) {
      const l = b.getLine(y); if (!l) continue;
      const s = l.translateToString(true);
      if (l.isWrapped && out.length) out[out.length - 1] += s; else out.push(s);
    }
    return out;
  }
  const count = (re) => allLines().filter((l) => re.test(l)).length;
  // Claude's last word on it: connected, and not disconnected again since (an old "is active" line stays in the
  // scrollback after the switch went off and on)
  const saysActive = () => { const ls = allLines(); return ls.findLastIndex((l) => ACTIVE_RE.test(l)) > ls.findLastIndex((l) => DISC_RE.test(l)); };
  const ACTIVE_RE = /^\s*\/remote-control is active · Continue here/; // Claude's own line, not a quote in the chat
  const DISC_RE = /⎿\s+Remote Control disconnected\./;
  // the header line ends with "· /rc" while connected ("· /rc connecting…" before); only while it is on screen
  const headerActive = () => screenRows().some((l) => /\s·\s\/rc\s*$/.test(l));
  // the input box: a "❯ …" row between two full-width rules (the prompt is drawn as ">" in some terminals)
  function inputText() {
    const rs = screenRows();
    for (let i = rs.length - 2; i > 0; i--) {
      if (SEP.test(rs[i - 1]) && SEP.test(rs[i + 1]) && /^[❯>]/.test(rs[i])) return rs[i].replace(/^[❯>]\s?/, '').trimEnd();
    }
    return null;
  }
  // what is really typed in the box: '' when it is empty, null when there is no box
  const boxText = () => { const t = runTab || getTab(), s = t && R(t.id).screen; return s ? typedText(s.snap()) : null; };
  const emptyBox = () => boxText() === '' && inputText() !== null; // empty lines in it count as text
  // Claude's hint for the typed command: "❯ /remote-control      Disconnect Remote Control" (connected) or
  // "… Control this session from your phone or claude.ai/code" (not connected)
  function hint() {
    for (const l of screenRows()) { const m = l.match(/^\s*[❯>]\s\/remote-control\s{2,}(\S.*?)\s*$/); if (m) return m[1]; }
    return null;
  }
  function panel() {
    const rs = screenRows();
    // "Enter to select" up to Claude Code 2.1.3x, "enter to select" in 2.1.346
    if (!rs.some((l) => /Disconnect this session/i.test(l)) || !rs.some((l) => /enter to select/i.test(l))) return null;
    return { onDisconnect: rs.some((l) => /[❯>]\s*Disconnect this session/i.test(l)) };
  }
  async function waitFor(fn, ms, stop = () => false) { // stop: give up at once
    const end = Date.now() + ms;
    for (;;) { await settle(); const v = fn(); if (v || Date.now() > end || stop()) return v; await sleep(100); }
  }
  // (a screen thrown away meanwhile never answers: go on after 1 s)
  const settle = () => new Promise((r) => { const term = screenTerm(); if (!term) return r(); term.write('', r); setTimeout(r, 1000); });
  function longScrollback(tab) { const s = R(tab.id).screen; if (s && s.term.options.scrollback < SCROLLBACK) s.term.options.scrollback = SCROLLBACK; }

  // ------------------------------------------------------------ hooks from main
  function args(tab) {
    if (!tab || !isMine(tab) || !P().on) return [];
    return ['--remote-control', label(tab)];
  }
  function spawned(tab) { // its claude was just started, with a new screen (r.screen)
    if (!tab || !isMine(tab)) return;
    longScrollback(tab);
    pending = null; tries = 0; failNote = '';
    const p = P();
    if (p.on) { mayBeUp(tab); nextAt = Date.now() + FLAG_WAIT_MS; setStatus('connecting', `Starting ${who} with Remote Control on`); }
    else if (p.owed) { nextAt = Date.now(); setStatus('disconnecting', `Turning off at ${who}'s next idle moment`); }
  }
  function exited(tab) {
    if (!tab || !isMine(tab)) return;
    pending = null;
  }
  // the role moved to another tab (or to none): start over with the tab it is on now
  function rebind() {
    pending = null; tries = 0; failNote = ''; nextAt = Date.now();
    const tab = getTab(), p = P();
    if (tab) longScrollback(tab);
    if (p.on) {
      setStatus('connecting', tab ? `Connecting at ${who}'s next idle moment` : `There is no ${who.replace(/^the /, '')} tab`);
      if (tab && !R(tab.id).proc) startTab();
    } else if (!p.owed) setStatus('off');
  }
  // whether it is wanted connected changed (a worker's work, src/worker-remote.js): start over with the tries
  function again() { pending = null; tries = 0; failNote = ''; nextAt = Date.now(); }
  // the manager typed into the tab: held while HQ is in the middle of typing there
  function hold(tabId, d) {
    if (!isBusy(tabId)) return false;
    const r = R(tabId);
    r.rcHeld = (r.rcHeld || '') + d;
    return true;
  }
  const isBusy = (tabId) => busy && !!runTab && (tabId === undefined || runTab.id === tabId);

  function set(on) {
    const p = P();
    on = !!on;
    if (on === p.on) return;
    // turning off: a disconnect is owed until Claude confirms it (or its hint says it is not connected). Also when the
    // lead is not running now: a lead that was connected when it stopped reconnects by itself on resume.
    const lead = getTab(); const r = lead && R(lead.id);
    setPersist({ on, owed: !on });
    log(logName + ': switch', on ? 'on' : 'off');
    tries = 0; failNote = ''; pending = null; nextAt = Date.now();
    if (on) {
      if (!lead || !r || !r.proc) { setStatus('connecting', `Starting ${who}`); startTab(); }
      else if (status !== 'active') setStatus('connecting', `Connecting at ${who}'s next idle moment`);
    } else if (P().owed) setStatus('disconnecting', `Turning off at ${who}'s next idle moment`);
    else setStatus('off');
    tick();
  }
  // once, at HQ start (after the renderer reported a terminal size): the tab must run to be reachable or to be
  // disconnected, even when another tab is shown
  let kicked = false;
  function kick() {
    if (kicked) return;
    kicked = true;
    const p = P();
    if (!p.on && !p.owed) return;
    const lead = getTab();
    if (!lead || !R(lead.id).proc) startTab();
  }

  // ------------------------------------------------------------ the loop
  // Idle on screen: the input box shows (an approval or any other dialog replaces it) and the footer has no
  // "esc to interrupt" (shown while Claude works). Used when HQ's live state is stale, e.g. after a prompt answered
  // "No" (Claude sends no Stop hook then), and only once it has held for STEADY_MS.
  // the spinner row while Claude works: "✽ Burrowing… (17s · ↓ 102 tokens)"
  const SPINNER = /…\s*\((?:\d+[hms]\s*)+·/;
  let screenIdleSince = 0;
  const STEADY_MS = 10_000;
  function screenIdle() {
    const ok = inputText() !== null && !screenRows().some((l) => /esc to interrupt/i.test(l) || SPINNER.test(l));
    if (!ok) screenIdleSince = 0; else if (!screenIdleSince) screenIdleSince = Date.now();
    return ok && Date.now() - screenIdleSince >= STEADY_MS;
  }
  function idleProblem(r) {
    if (!r.proc || !r.ready) return `${who} is starting`;
    if (r.rcTyping) return 'HQ is typing there';
    if (r.limited && r.limited()) return `${who} waits for the plan's usage limit`;
    if (Date.now() - (r.lastHookAt || 0) < HOOK_MS || gate.mayAsk(r)) return `a step is running in ${who}'s session`;
    const steady = screenIdle();
    if (r.live !== 'waiting' && !(steady && (r.live === 'working' || r.live === 'needs_approval'))) return r.live === 'needs_approval' ? `${who} is waiting for an approval` : `${who} is busy`;
    if ((r.queue && r.queue.length && !(connectFirst && P().on)) || Date.now() < (r.typingUntil || 0)) return `a message is waiting to be typed into ${who}`;
    if (Date.now() - (r.lastManagerInput || 0) < QUIET_MS) return `you are typing in ${who}'s tab`;
    if (boxText()) return `there is unsent text in ${who}'s input box`;
    if (!emptyBox()) return `${who}'s input box is not showing (a menu or prompt is open)`;
    return '';
  }
  function tryFailed(why) {
    tries++; failNote = why;
    log(logName + ': try', tries, 'failed -', why);
    if (tries >= MAX_TRIES) {
      nextAt = Infinity;
      setStatus('failed', `${why} (after ${tries} tries). Turn the switch off and on to try again.`);
    } else {
      nextAt = Date.now() + RETRY_MS[Math.min(tries - 1, RETRY_MS.length - 1)];
      setStatus(status === 'disconnecting' ? 'disconnecting' : 'connecting', `${why}; trying again in ${Math.round((nextAt - Date.now()) / 1000)} s`);
    }
  }

  function tick() {
    if (busy) return;
    const p = P();
    const lead = getTab();
    if (lead && R(lead.id).rcLeft) { cleanUp(lead, R(lead.id)); if (busy || R(lead.id).rcLeft) return; }
    if (!p.on && !p.owed) { pending = null; if (status !== 'off') setStatus('off'); return; }
    if (!lead) { setStatus(p.on ? 'connecting' : 'disconnecting', p.on ? `There is no ${who.replace(/^the /, '')} tab` : `Turning off when ${who} is reopened`); return; }
    const r = R(lead.id);
    if (pending && pending.kind !== (p.on ? 'enable' : 'disable')) pending = null; // the switch flipped meanwhile
    if (!r.proc || !r.screen) {
      if (p.on) setStatus('connecting', `Waiting for ${who} to start (press Enter in its tab if it exited)`);
      else setStatus('disconnecting', `Turning off when ${who} next starts`);
      return;
    }
    if (p.on) {
      if (status !== 'active' && (pending ? count(ACTIVE_RE) > pending.base || headerActive() : saysActive() || headerActive())) {
        pending = null; tries = 0; discBase = count(DISC_RE); setStatus('active'); return;
      }
      if (status === 'active') {
        // disconnected by hand in the Team Lead tab: the switch is still on, so connect again at the next idle moment
        const dc = count(DISC_RE);
        if (dc < discBase) discBase = dc; // scrollback trimmed or cleared
        if (dc > discBase) { tries = 0; nextAt = Date.now() + 5000; setStatus('connecting', `Remote Control was disconnected in ${who}'s tab; reconnecting when it is idle`); }
        return;
      }
      if (pending) { if (Date.now() < pending.until) return; pending = null; tryFailed('Claude did not confirm the connection'); return; }
    } else if (pending) {
      if (count(DISC_RE) > pending.base) { pending = null; setPersist({ on: false, owed: false }); setStatus('off'); return; }
      if (Date.now() < pending.until) return;
      pending = null; tryFailed('Claude did not confirm the disconnect'); return;
    }
    if (Date.now() < nextAt) return;
    const why = idleProblem(r);
    if (why) { setStatus(p.on ? 'connecting' : 'disconnecting', (p.on ? 'Waiting: ' : 'Turning off when idle: ') + why); return; }
    run(lead, r, p.on ? 'enable' : 'disable');
  }

  // What HQ had to leave behind because a prompt came up (or may have): the typed command, or the Remote Control panel.
  // Taken back once the input box (the panel) shows on two looks in a row and no prompt can come up meanwhile, so nobody
  // sends it by accident and later tries find an empty box. Text that was changed since belongs to the manager.
  async function cleanUp(tab, r) {
    const left = r.rcLeft, proc = r.proc;
    const gone = (why) => { r.rcLeft = null; log(logName + ':', why); };
    if (left.proc !== proc || !r.screen) { r.rcLeft = null; return; }
    const steady = screenIdle();
    if (!r.ready || (r.live === 'needs_approval' && !steady) || Date.now() - (r.lastHookAt || 0) < HOOK_MS || gate.mayAsk(r) || Date.now() - (r.lastManagerInput || 0) < QUIET_MS) { left.seen = false; return; }
    const there = () => (left.what === 'panel' ? !!panel() : boxText() === CMD);
    if (!there()) {
      left.seen = false;
      if (boxText() !== null && Date.now() - left.at > 30_000) gone('what HQ had typed is not in the input box any more');
      return;
    }
    if (!left.seen) { left.seen = true; return; }
    busy = true; runTab = tab; r.rcTyping = true;
    const hooks0 = r.hooks || 0, live0 = r.live;
    try {
      await settle();
      if (r.proc === proc && r.live === live0 && (r.hooks || 0) === hooks0 && there()) { proc.write(left.what === 'panel' ? '\x1b' : '\x7f'.repeat(CMD.length)); gone('took back what it had typed'); }
      await sleep(100);
    } finally {
      busy = false; runTab = null; r.rcTyping = false;
      if (r.rcHeld) { const d = r.rcHeld; r.rcHeld = ''; if (r.proc === proc && r.live !== 'needs_approval') proc.write(d); }
      setTimeout(() => flush(tab), 500);
    }
  }

  async function run(lead, r, kind) {
    busy = true; runTab = lead; r.rcTyping = true; // main's canType() holds HQ's own typed messages meanwhile
    const proc = r.proc, live0 = r.live, hooks0 = r.hooks || 0, perm0 = r.permSeq || 0;
    const moved = () => r.proc !== proc || r.live !== live0 || (r.hooks || 0) !== hooks0;
    const prompted = () => r.live === 'needs_approval' && live0 !== 'needs_approval' || (r.permSeq || 0) !== perm0;
    const MOVED = { wait: 'it started to work' };
    const write = (s) => { if (r.proc === proc) proc.write(s); };
    // one key: only when the screen, read again right before it, still shows what it is meant for and no hook came
    const key = async (k, ok) => { await settle(); if (moved() || !ok()) return false; write(k); return true; };
    // take back what HQ typed. Not when a prompt came up or the box is not there: cleanUp does it later
    const takeBack = async (what = 'cmd') => {
      r.rcLeft = { what, proc, at: Date.now() };
      // it may not be drawn yet
      await waitFor(() => (what === 'panel' ? panel() : (inputText() || '').endsWith(CMD)), 600, () => prompted() || r.proc !== proc);
      if (prompted() || r.proc !== proc) return;
      if (what === 'panel' ? !!panel() : (inputText() || '').endsWith(CMD)) { write(what === 'panel' ? '\x1b' : '\x7f'.repeat(CMD.length)); r.rcLeft = null; }
    };
    let outcome = null; // null = nothing typed is left behind
    try {
      if (!await key(CMD, emptyBox)) { outcome = MOVED; return; }
      const noCmd = () => screenRows().some((l) => /No commands match "\/remote-control"/.test(l));
      const h = await waitFor(() => (inputText() === CMD ? hint() || (noCmd() && 'none') : null), 2500, moved);
      const typed = inputText();
      if (moved()) { await takeBack(); outcome = MOVED; return; }
      if (!h || h === 'none' || typed !== CMD) {
        await takeBack(); // exactly what HQ typed: the box was empty, and the manager's keys are held
        outcome = typed && typed !== CMD && typed.endsWith(CMD) ? { wait: `${who}'s input box has unsent text` }
          : h === 'none' && kind === 'disable' ? { off: true } // no Remote Control here: nothing to disconnect
          : h === 'none' ? { fail: `Remote Control is not available in ${who}'s Claude Code (it needs a claude.ai subscription login, and no setting or variable that turns it off)` }
          : { fail: 'could not read Claude\'s hint for /remote-control' };
        return;
      }
      const connected = /^Disconnect/i.test(h);
      const notConnected = /^Control this session/i.test(h);
      if (!connected && !notConnected) { await takeBack(); outcome = { fail: 'unknown hint for /remote-control: ' + h.slice(0, 60) }; return; }
      const asTyped = () => inputText() === CMD && hint() === h;
      if (kind === 'enable') {
        if (connected) { await takeBack(); outcome = { active: true }; return; }
        const base = count(ACTIVE_RE);
        mayBeUp(lead);
        if (!await key('\r', asTyped)) { await takeBack(); outcome = MOVED; return; }
        pending = { kind, base, until: Date.now() + TYPED_WAIT_MS };
        outcome = { typed: 'enable' };
        return;
      }
      // disable
      if (notConnected) { await takeBack(); outcome = { off: true }; return; }
      const base = count(DISC_RE);
      if (!await key('\r', asTyped)) { await takeBack(); outcome = MOVED; return; }
      let pn = await waitFor(panel, 3000, moved);
      if (!pn && !moved()) {
        // a panel worded in a new way: close it, so the tab is not left at a menu
        await key('\x1b', () => inputText() === null && screenRows().some((l) => /Disconnect this session/i.test(l)));
        outcome = { fail: 'the Remote Control panel did not open, or looks different now' }; return;
      }
      for (let i = 0; i < 4 && pn && !pn.onDisconnect; i++) { if (!await key('\x1b[A', () => !!panel())) break; await sleep(250); pn = await waitFor(panel, 1000, moved); }
      if (!moved() && pn && pn.onDisconnect && await key('\r', () => !!(panel() || {}).onDisconnect)) {
        pending = { kind, base, until: Date.now() + 8000 };
        outcome = { typed: 'disable' };
        return;
      }
      outcome = moved() ? MOVED : { fail: 'could not select "Disconnect this session"' };
      await takeBack('panel');
    } catch (e) {
      outcome = { fail: 'error: ' + (e && e.message) };
    } finally {
      busy = false; runTab = null; r.rcTyping = false;
      if (r.rcLeft && r.proc === proc) log(logName + ': stopped typing,', r.live === 'needs_approval' ? 'a prompt came up;' : 'something came up;', r.rcLeft.what === 'panel' ? 'the panel' : CMD, 'is taken back when the input box is back');
      // give back what the manager typed meanwhile, then any held messages
      if (r.rcHeld) { const d = r.rcHeld; r.rcHeld = ''; if (prompted()) log(logName + ': keys typed just before a prompt came up were dropped'); else if (r.proc === proc) proc.write(d); }
      const now = getTab();
      if (!now || now.id !== lead.id) pending = null; // the role moved meanwhile: this says nothing about the tab it is on now
      else if (outcome) {
        if (outcome.active) { tries = 0; discBase = count(DISC_RE); setStatus('active', ''); }
        else if (outcome.off) { setPersist({ on: P().on, owed: false }); setStatus(P().on ? status : 'off'); }
        else if (outcome.wait) { nextAt = Date.now() + 15_000; setStatus(kind === 'enable' ? 'connecting' : 'disconnecting', 'Waiting: ' + outcome.wait); }
        else if (outcome.typed) { log(logName + ': typed /remote-control', outcome.typed === 'enable' ? '(connect)' : '(disconnect)'); setStatus(kind === 'enable' ? 'connecting' : 'disconnecting', kind === 'enable' ? 'Connecting…' : 'Disconnecting…'); }
        else if (outcome.fail) tryFailed(outcome.fail);
      }
      setTimeout(() => flush(lead), 500);
    }
  }

  function start() { if (!timer) { timer = setInterval(tick, 1000); if (timer.unref) timer.unref(); } }
  function stop() { clearInterval(timer); timer = null; }
  function snapshot() { const p = P(); return { on: p.on, owed: p.owed, status, detail, since }; }

  // for the dev control file: what HQ reads on the lead's screen
  const debugScreen = () => ({ rows: screenRows(), input: inputText(), hint: hint(), panel: panel(), header: headerActive(), active: count(ACTIVE_RE), disc: count(DISC_RE) });

  return { args, spawned, rebind, again, exited, hold, isBusy, set, kick, start, stop, snapshot, tick, debugScreen };
}

module.exports = { createRemote };
