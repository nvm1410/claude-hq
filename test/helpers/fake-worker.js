// A worker session for tests of how messages reach it (src/delivery.js with the real src/typing.js,
// src/step-delivery.js, src/note-hold.js and src/lead-report.js): a clock that the test moves, a transcript file that
// is written as Claude Code 2.1.346 writes it, the hooks HQ gets, and what the Team Lead and the manager were told.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTyping, pending, pendingItems } = require('../../src/typing');
const { createDelivery } = require('../../src/delivery');
const steps = require('../../src/step-delivery');
const hold = require('../../src/note-hold');
const lead = require('../../src/lead-report');
const idle = require('../../src/idle-note');

const T0 = Date.UTC(2026, 11, 13, 7, 35, 8);

// steps: false = as without the handover (the hook gets no answer); holds: false = as without the held note
function fakeWorker(t, { handOver = true, saved = null, dir = null } = {}) {
  dir = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'hq-worker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = { now: T0, typed: [], typedRaw: [], leadNotes: [], idleNotes: [], managerNotes: [], context: [], terminal: [], state: {}, dir, box: '', answers: [], order: [] };
  // ---- the clock: Date.now is the test's too, because src/typing.js reads it
  const real = Date.now; Date.now = () => w.now; t.after(() => { Date.now = real; });
  let timers = [];
  const setT = (f, ms = 0) => { const x = { f, at: w.now + ms }; timers.push(x); return x; };
  const tab = w.tab = saved ? saved.tab : { id: 'a1', name: 'Deep', role: 'worker', assignedBy: 'lead1', transcriptPath: path.join(dir, 's.jsonl') };
  if (!fs.existsSync(tab.transcriptPath)) fs.writeFileSync(tab.transcriptPath, '');
  w.card = saved ? saved.card : { status: 'working', headline: 'Loading faster', needs: '', updatedAt: T0 - 1 };
  const r = w.r = { proc: null, ready: true, live: 'working', queue: [], restAt: 0 };
  w.start = () => { r.proc = { write(d) { const m = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(d); if (m) w.box += m[1]; else if (d === '\r') { const x = steps.fromLead(w.box) ?? w.box; w.typedRaw.push(w.box); w.typed.push(x); w.order.push(x); w.box = ''; w.prompted = true; } } }; };
  if (!saved) w.start();
  w.live = (l) => { if (r.live === l) return; r.live = l; r.restAt = ['working', 'starting', 'needs_approval'].includes(l) ? 0 : w.now; if (l === 'needs_approval') r.permSeq = (r.permSeq || 0) + 1; };
  const queueChanged = () => { const items = pendingItems(r); w.state = JSON.parse(JSON.stringify({ queue: pending(r), info: steps.toSave(r, items) })); };
  const typing = createTyping({
    timers: { setTimeout: setT, clearTimeout: () => {} }, onQueue: queueChanged,
    screenOk: (_r, phase) => (phase === 'paste' && w.box ? { why: 'there is unsent text in its input box' } : phase === 'enter' && !w.box ? { why: 'no paste', empty: true } : true),
  });
  const flush = () => typing.flush(r, tab.name);
  w.delivery = createDelivery({
    R: () => r, card: () => w.card, flush, queueChanged, changed: () => {}, now: () => w.now, log: () => {},
    sleep: (ms) => w.wait(ms, { ticks: false }), waitReason: () => r.waitWhy || (r.proc ? r.live : 'the session is not running'),
    notify: (_t, c) => w.managerNotes.push(c.needs || c.headline),
    report: (x, why) => { const n = lead.stopNote(x, w.card, 'opus') || lead.needsNote(x, w.card, 'opus'); if (n) w.leadNotes.push({ at: w.now, text: n, why }); },
  });
  if (saved) { hold.restarted(tab); steps.fromSaved(r, saved.state.queue || [], saved.state.info); r.live = 'paused'; w.delivery.settleHanded(tab); }

  const micro = async () => { for (let i = 0; i < 12; i++) await new Promise((res) => setImmediate(res)); };
  // let time pass, with main's look every 2 s
  let nextTick = T0 + 2000;
  w.wait = async (ms, { ticks = true } = {}) => {
    const end = w.now + ms;
    for (;;) {
      await micro();
      const next = timers.reduce((a, x) => Math.min(a, x.at), Infinity), tick = ticks ? Math.max(nextTick, w.now) : Infinity;
      const at = Math.min(next, tick);
      if (at > end) break;
      w.now = Math.max(w.now, at);
      if (next <= tick) { const x = timers.find((y) => y.at === next); timers = timers.filter((y) => y !== x); x.f(); } else { nextTick = w.now + 2000; w.tick(); }
    }
    w.now = end; await micro();
  };
  w.quiet = false; // an Esc ended the turn: nothing on the screen moves
  w.tick = () => {
    if (w.quiet && r.live === 'working' && (r.queue.length || r.enterOwed || r.handed)) w.live('waiting'); // main's quiet rule
    w.delivery.settleHanded(tab);
    if (tab.held || pending(r).length) w.delivery.ask(tab, 'tick', w.quiet && r.live === 'working');
    const note = idle.look(tab, r, { card: w.card, pending: pending(r).length, prompt: w.prompt, quiet: w.quiet && r.live === 'working', run: 'opus', now: w.now });
    if (note) w.idleNotes.push({ at: w.now, text: note });
    if (r.live === 'waiting' && r.queue.length && !r.flushing) flush();
  };
  w.hook = (name, o = {}) => idle.hook(tab, r, { hook_event_name: name, ...o });
  // ---- what the session does
  const line = (o) => fs.appendFileSync(tab.transcriptPath, JSON.stringify({ isSidechain: false, ...o }) + '\n');
  w.line = line;
  w.reply = (text = 'ok') => line({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } });
  // a batch of tool calls ends; lost: HQ's answer does not reach Claude Code; reply: Claude goes on after it
  w.step = ({ lost = false, reply = true, agent } = {}) => {
    const ev = { hook_event_name: 'PostToolBatch', tool_calls: [], ...(agent ? { agent_id: agent } : {}) };
    const out = handOver ? w.delivery.handOver(tab, ev) : null;
    if (out) w.answers.push(out);
    if (out && !lost) {
      const text = out.hookSpecificOutput.additionalContext;
      line({ type: 'attachment', attachment: { type: 'hook_success', hookEvent: 'PostToolBatch', content: '', stdout: JSON.stringify(out) } });
      line({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'PostToolBatch', content: [text] } });
      w.context.push(...steps.messagesIn(text)); w.order.push(...steps.messagesIn(text)); w.terminal.push(out.systemMessage);
    }
    if (reply && !agent) w.reply();
    return out;
  };
  w.board = (status, needs = '', headline = 'Loading faster') => { w.card = { status, needs, headline, updatedAt: w.now }; w.delivery.settleHanded(tab); w.delivery.ask(tab, 'card'); };
  // left: what Claude Code's Stop hook lists as still going; {} = a version that lists nothing
  w.turnEnds = async (left = { background_tasks: [], session_crons: [] }) => { w.hook('Stop', left); w.live('waiting'); const p = w.delivery.turnEnded(tab); if (r.queue.length || r.enterOwed) setT(flush, 1200); await micro(); await w.wait(1); return p; };
  // the manager (or HQ's typed message) starts a turn
  w.turnStarts = () => { w.hook('UserPromptSubmit'); w.live('working'); w.prompted = false; w.quiet = false; };
  w.send = (text, o = { lead: true }) => { r.queue.push(o.lead ? steps.leadItem(text, { idle: !!o.idle }) : text); queueChanged(); if (r.proc) flush(); };
  w.view = () => hold.view(tab, w.card, pending(r).length);
  w.needsManager = () => { const c = w.view(); return c.status === 'needs_input' || c.status === 'blocked' || !!c.needs; };
  w.pending = () => pending(r).map((x) => steps.fromLead(x) ?? x); // without the line that says who sent it (typedRaw has it)
  w.got = () => w.order; // everything the session was given, either way, in order
  // HQ stops and starts again with what is in state.json
  w.restart = () => { const s = { tab: JSON.parse(JSON.stringify(tab)), card: w.card, state: w.state }, now = w.now; const x = fakeWorker(t, { handOver, saved: s, dir }); x.now = now; Date.now = () => x.now; return x; };
  return w;
}

module.exports = { fakeWorker, T0 };
