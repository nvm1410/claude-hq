// Typing in a worker's tab is locked (since 0.22.0), so a request meant for the Team Lead never lands in a worker.
// Everything the manager's keyboard, clipboard and mouse drops send to a terminal comes through main's managerInput in
// one order; for a locked tab it comes here first. This is the only place that decides, never the page.
// - Locked: a session the Team Lead opened (role worker, assignedBy set; both are kept in state.json, also for a closed
//   one). A tab the manager opened, the Assistant and the Team Lead are not.
// - What is typed there is kept as text (src/held-text.js) and a bar shows (renderer/worker-lock.js). "Write to Team Lead"
//   brings it into the Team Lead's input box, "Type here anyway" into this one and unlocks the tab until the manager
//   leaves it. Neither presses Enter. Enter, Esc and Ctrl+C are locked too: they send, or stop the worker.
// - A question of Claude Code (permission, trust, choices, plan) takes keys at once, when HQ can read it on the screen.
//   HQ only passes on the manager's own keys, it adds none. A key counts as an answer unless
//   - it belongs to text being typed (the key before was held less than FLOW_MS ago), or
//   - the question has been on screen for less than SEEN_MS (it came up under the manager's fingers), or
//   - it is a letter the question did nothing with (Claude draws nothing then): that is text, and so is what follows,
//     or its Enter would press the default answer, or
//   - it is an Enter while the bar shows kept text (it is meant to send that), unless an answer was given or picked before.
//   An Enter right behind an answer never takes the next question ("1", Enter).
//   After each key the next one waits for Claude's redraw, so what follows an answer never lands behind the question.
// - Reading stays free: mouse reports (scroll, click), Page Up / Down and the terminal's own answers pass.
// - What HQ types itself never comes here. Held keys do not count as typing in that session (r.lastManagerInput), so HQ's
//   messages go in as if nobody was there.
const { createHeld, wrap } = require('./held-text');
const { inputText } = require('./inputbox');
const { readPrompt, answerRows } = require('./prompt-watch');

const FLOW_MS = 700, SEEN_MS = 700;
const REDRAW_MS = 500;    // Claude has drawn its answer to a key by then
const START_MS = 8000;   // a session that is not up by then: what is on its screen gets the keys again
const STRAY_MS = 1000;    // an Enter this soon after an answer belongs to it ("1", Enter)
const LATE_MS = 30000;    // a picture still being saved when the manager went to the Team Lead follows them
const LOOK_MS = 60;
const PICTURE_MS = 2500;  // Claude reads a picture's file before it shows it
const READING = /^(?:\x1b\[[56](?:;\d+)?~|\x1b\[1;5[HF])+$/; // Page Up / Down, Ctrl+Home / End: they scroll

const isWorker = (tab) => !!tab && tab.role === 'worker' && !!tab.assignedBy;

// the question on this screen: { asks, shown }, or null. asks: which one it is; shown: what a key can change in it
function questionOn(snap) {
  const p = snap && inputText(snap) === null ? readPrompt(snap.rows) : null;
  return p && { asks: p.text, shown: answerRows(snap.rows).join('\n') + '\n' + snap.cursorX + ',' + snap.cursorY };
}

// R(id): the runtime record { proc, ready, screen }; tabById, active(): the tab in front; send(tab, data): the way the
// manager's keys go today; start(tab); toLead(): brings the Team Lead's tab to the front and returns it;
// passes(data): not typing at all (a terminal's own reports); onView(id, view): what the bar shows now
function createTypeLock({ R, tabById, active, send, start, toLead, passes = () => false, onView = () => {}, onChange = () => {}, log = () => {},
  now = () => Date.now(), sleep = (ms) => new Promise((res) => setTimeout(res, ms)) }) {
  const tabs = new Map(); // what is held, by tab id: it outlives a closed tab
  let open = null;        // the tab unlocked with "Type here anyway"
  const L = (id) => { if (!tabs.has(id)) tabs.set(id, { id, held: createHeld(), bar: false, line: [], busy: false, flow: '', at: 0, qSince: 0, q: null, seen: false, typesInto: false, answeredAt: -Infinity, movedAt: -Infinity, view: '', going: null }); return tabs.get(id); };
  const locked = (tab) => isWorker(tab) && open !== tab.id;

  // ---- what the page shows
  function show(l) {
    const tab = tabById(l.id), g = l.going;
    const v = g && g.waits ? { kind: 'waiting', question: !!l.q } : tab && locked(tab) && l.bar ? { kind: 'locked', text: l.held.text().slice(-400), question: !!l.q } : null;
    const s = JSON.stringify(v);
    if (s !== l.view) { l.view = s; onView(l.id, v); }
  }
  const views = () => Object.fromEntries([...tabs.values()].map((l) => [l.id, JSON.parse(l.view || 'null')]).filter(([, v]) => v));

  // ---- the screen
  async function snapOf(id, opt) {
    const r = R(id), sc = r.proc && r.screen;
    if (!sc) return null;
    if (sc.busyParsing()) await sc.settle(); // only when something was printed since: a wait per key would lag behind
    return R(id).screen === sc ? sc.snap(opt) : null;
  }
  // since when a question is there. The first look at a tab that comes to the front: it was there before
  function noteQuestion(l, q) {
    if (q && (!l.q || l.q.asks !== q.asks)) { l.qSince = l.seen ? now() : 0; l.typesInto = false; }
    if (!q) { l.typesInto = false; if (l.flow === 'answer') l.flow = ''; }
    l.q = q; l.seen = true;
  }
  async function look(id) {
    const snap = await snapOf(id), l = L(id);
    noteQuestion(l, questionOn(snap));
    show(l);
    return snap;
  }
  const looking = new Set();
  function output(tab) { // the session printed something
    if (!isWorker(tab) || active() !== tab.id || looking.has(tab.id)) return;
    looking.add(tab.id);
    sleep(LOOK_MS).then(() => { looking.delete(tab.id); if (tabById(tab.id)) return look(tab.id); });
  }

  // ---- the manager's keys. true: taken, false: main sends them on as it always did
  function input(tab, data) {
    const l = L(tab.id), going = l.going;
    if (passes(data)) return false;
    if (going && !locked(tab) && going.takes(data)) return true;
    if (!l.busy && !l.line.length && !locked(tab)) return false;
    if (locked(tab)) {
      if (READING.test(data)) return false;
      if (!R(tab.id).proc && data === '\r' && l.held.empty()) return false; // "Press Enter to resume this session"
    }
    l.line.push({ data, at: now() });
    work(l);
    return true;
  }
  async function work(l) {
    if (l.busy) return;
    l.busy = true;
    try {
      while (l.line.length) { const x = l.line.shift(); try { await (x.press ? press(l, x.press) : key(l, x)); } catch (e) { log('type lock:', e.message); if (x.data) hold(l, x.data); } }
    } finally { l.busy = false; }
  }
  async function key(l, { data, at }) {
    let tab = tabById(l.id);
    if (!tab) return hold(l, data);
    if (!locked(tab)) { if (!(l.going && l.going.takes(data))) send(tab, data); return; }
    if (active() !== l.id && now() - l.movedAt < LATE_MS) return late(toLead(false), data);
    noteQuestion(l, questionOn(await snapOf(l.id)));
    tab = tabById(l.id);
    if (!tab) return hold(l, data);
    const text = l.flow === 'text' && at - l.at < FLOW_MS;
    const fresh = !!l.q && at - l.qSince < SEEN_MS;
    if (fresh && data === '\r' && l.flow === 'answer') return; // behind the answer to the question before this one
    if (!l.q || text || (l.flow !== 'answer' && (fresh || (data === '\r' && l.bar && !l.held.empty())))) {
      if (!l.q && data === '\r' && at - l.answeredAt < STRAY_MS && l.held.empty()) return;
      l.flow = 'text'; l.at = at;
      return hold(l, data);
    }
    // an answer. Letters into a text field of the question flow on; anything else waits for Claude's redraw
    const q = l.q.shown + l.q.asks, letters = /\p{L}/u.test(data.replace(/\x1b\[20[01]~/g, '')) && !/^\x1b(?!\[200~)/.test(data);
    const into = l.flow === 'answer' && l.typesInto;
    l.flow = 'answer'; l.at = at;
    if (!letters) { l.answeredAt = at; l.typesInto = l.typesInto && data !== '\r' && data !== '\x1b'; }
    send(tab, data);
    if (letters && into) return;
    const until = now() + (/[A-Za-z]:\\/.test(data) ? PICTURE_MS : REDRAW_MS); // a picture shows once its file is read
    while (now() < until) {
      await sleep(10);
      const n = questionOn(await snapOf(l.id));
      if (n && n.shown + n.asks === q) continue;
      await sleep(20);
      noteQuestion(l, questionOn(await snapOf(l.id)));
      if (letters) l.typesInto = true;
      return show(l);
    }
    if (letters) { l.flow = 'text'; hold(l, data); }
  }
  function hold(l, data) {
    if (data === '\x1b' && l.bar) l.bar = false; // Esc puts the bar away; the text stays kept
    else { l.held.feed(data); if (!l.bar) log('type lock: keys held in', (tabById(l.id) || {}).name || l.id); l.bar = true; }
    show(l);
  }

  // ---- the bar's buttons: 'lead', 'here', 'drop' (throw the kept text away)
  function pressed(id, which) {
    if (!tabById(id) || !['lead', 'here', 'drop'].includes(which)) return;
    const l = L(id);
    l.line.push({ press: which }); // behind the keys typed before it
    work(l);
  }
  function press(l, which) {
    const tab = tabById(l.id);
    if (!tab || !locked(tab)) return;
    l.bar = false; l.flow = '';
    const kept = l.held;
    l.held = createHeld();
    log('type lock:', { lead: 'to the Team Lead,', here: 'unlocked,', drop: 'thrown away,' }[which], kept.count(), 'characters kept in', tab.name);
    if (which === 'lead') { l.movedAt = now(); bring(toLead(true), kept); }
    if (which === 'here') { open = tab.id; bring(tab, kept); }
    show(l); onChange();
  }

  // ---- bringing text into an input box, behind what is in it, as soon as the box is there. No Enter ever goes with it:
  // one pressed meanwhile is dropped, or it would send text the manager has not seen there yet
  const back = (l, p) => l.held.feed(p.raw || wrap(p.text));
  function bring(tab, held) {
    if (!tab || held.empty()) return;
    const l = L(tab.id), g0 = l.going;
    if (g0) { for (const p of held.take()) if (g0.held) g0.held.feed(p.raw || wrap(p.text)); else g0.keys.push(p.raw || wrap(p.text)); return; }
    // held: until it is written, so that what comes late still edits it; then parts, and keys typed behind them
    const g = l.going = { held, parts: [], keys: [], waits: false, past: false };
    // is this key kept for later? Not in front of a question or another screen: those get the manager's keys as always
    g.takes = (d) => {
      if (!R(tab.id).proc || g.past || (g.held && /^[\r\x1b\x03]$/.test(d))) return false;
      if (d !== '\r') g.keys.push(d);
      return true;
    };
    deliver(l, g).catch((e) => log('type lock:', e.message)).finally(() => {
      l.going = null; show(l);
      const t = tabById(l.id);
      for (const p of g.held ? g.held.take() : g.parts) back(l, p); // not written: closed meanwhile, kept with the tab
      for (const d of g.keys) if (t) send(t, d); else l.held.feed(d);
    });
  }
  // keys still on their way out of the worker's terminal when the manager went to the Team Lead
  async function late(tab, data) {
    if (/^[\r\x1b\x03]$/.test(data)) return;
    const box = inputText(await snapOf(tab.id) || { rows: [] }) !== null, g = L(tab.id).going;
    if (g) g.keys.push(data);
    else if (box) send(tab, data);
    else { const h = createHeld(); h.feed(data); bring(tab, h); }
  }
  // the input box is there and takes text now: its screen, or null when the tab is gone
  async function boxOf(l, g) {
    for (const t0 = now(); ;) {
      const tab = tabById(l.id);
      if (!tab) return null;
      await look(l.id);
      const snap = await snapOf(l.id, { cells: true }), r = R(l.id), box = !!snap && inputText(snap) !== null;
      if (box && r.ready && !r.holding) { g.waits = g.past = false; show(l); return snap; }
      g.past = !!l.q || (r.ready ? !!snap && !box : now() - t0 > START_MS);
      if (!g.waits && now() - t0 > 400) { g.waits = true; log('type lock: text for', tab.name, 'waits for its input box'); }
      show(l);
      await sleep(100);
    }
  }
  // looked at before every part: a question can come up between two
  async function deliver(l, g) {
    if (!R(l.id).proc) start(tabById(l.id));
    let snap = await boxOf(l, g);
    if (!snap) return;
    const gap = gaps(snap);
    g.parts = g.held.take(); g.held = null;
    if (!g.parts.length) return;
    if (gap.before && !/^\s/.test(g.parts[0].text || '')) { if (g.parts[0].text) g.parts[0].text = ' ' + g.parts[0].text; else g.parts.unshift({ text: ' ' }); }
    const last = g.parts[g.parts.length - 1];
    if (gap.after && last.text) last.text += ' ';
    while (g.parts.length && snap) {
      const p = g.parts.shift(), was = inputText(snap);
      send(tabById(l.id), p.raw || wrap(p.text));
      // the next one only after Claude has drawn this one: a picture shows once its file is read
      for (const until = now() + (p.raw ? PICTURE_MS : REDRAW_MS); now() < until;) {
        await sleep(20);
        const s = await snapOf(l.id);
        if (!s || inputText(s) !== was) break;
      }
      await sleep(60);
      snap = g.parts.length || g.keys.length ? await boxOf(l, g) : null;
    }
    log('type lock: text brought into', (tabById(l.id) || {}).name || l.id, 'not sent');
  }

  // ---- called at every change of HQ's state: leaving the tab locks it again
  function refresh() {
    if (open && (active() !== open || !tabById(open))) { log('type lock: locked again', (tabById(open) || {}).name || open); open = null; }
    const id = active();
    for (const l of tabs.values()) {
      const tab = tabById(l.id);
      if (l.id !== id) l.seen = false;
      if (tab && !isWorker(tab) && !l.held.empty() && !l.going) { l.bar = false; const kept = l.held; l.held = createHeld(); bring(tab, kept); } // made the Assistant meanwhile
      show(l);
    }
    const tab = tabById(id);
    if (isWorker(tab) && !L(id).seen) look(id);
  }

  // is there anything the manager typed for this tab that is not in its input box yet?
  function holds(id) { const l = tabs.get(id); return !!l && (!l.held.empty() || !!l.going || l.busy || l.line.length > 0); }

  return { input, output, pressed, refresh, views, isWorker, locked, holds, bring };
}

// Text put at the cursor of a box that holds something already: does it need a space on either side?
function gaps(snap) {
  if (!inputText(snap)) return { before: false, after: false };
  const row = (snap.cells[snap.cursorY] || []).filter((c) => c.x >= 2 && !c.dim);
  const left = row.find((c) => c.x + c.w === snap.cursorX), right = row.find((c) => c.x === snap.cursorX);
  const first = snap.cursorX <= 2 && /^[❯>]/.test(snap.rows[snap.cursorY] || '');
  return { before: !first && !(left && !left.ch.trim()), after: !!right && !!right.ch.trim() };
}

module.exports = { createTypeLock, isWorker, questionOn, gaps, FLOW_MS, SEEN_MS, REDRAW_MS };
