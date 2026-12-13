// A worker that stopped with its card still on "working" sends no other note (src/lead-report.js tells of done, needs
// input and blocked). On 13 Dec 2026 one sat idle for 40 minutes that way after Claude Code had refused an action. So
// the Team Lead is told once per stop when a worker it started has been idle for IDLE_MS, its card says working, nothing
// of its own runs in the background and no message waits for it. Not for the Assistant and not for a paused session.
//
// Background work: Claude Code's Stop hook lists what the session still has going (background_tasks: shells, agents,
// monitors; session_crons: wake-ups it scheduled). One that ends starts a new turn, with a new Stop, so the list holds as
// long as the session is idle. There is none after an Esc (no Stop hook) or a resume: the note then says HQ can't tell.
const { reports } = require('./lead-report');

const DEV_S = process.env.HQ_DEV === '1' && /^\d+$/.test(process.env.HQ_DEV_IDLE_NOTE || '') ? Number(process.env.HQ_DEV_IDLE_NOTE) : 0;
const IDLE_MS = DEV_S ? DEV_S * 1000 : 10 * 60_000;

// every hook of the session. r.background: what the last Stop listed; null = not known
function hook(tab, r, ev) {
  if (ev.agent_id) return; // a background agent's step is not the session's
  const e = ev.hook_event_name;
  if (e === 'UserPromptSubmit' || e === 'PostToolUse') { r.background = null; delete tab.idleTold; } // a turn: the next stop is a new one
  if (e === 'Stop') r.background = Array.isArray(ev.background_tasks) && Array.isArray(ev.session_crons) ? [...ev.background_tasks, ...ev.session_crons].length : null;
}
// Claude was started (again): what ran before is gone or unknown
function started(r) { r.background = null; }

// looked at every 2 s. o: { card, pending: messages on their way to it, prompt: it waits at a Claude Code prompt, quiet:
// "working", but idle in fact (an Esc), run: what it runs on, now } -> the note, once per stop, or null
function look(tab, r, o) {
  const now = o.now ?? Date.now();
  const idle = !!r.proc && !!r.ready && !o.prompt && (r.live === 'waiting' || (r.live === 'working' && !!o.quiet));
  // the 10 minutes start at the last moment it was not idle, or a message was still on its way to it
  if (!idle || o.pending || !r.busyAt) r.busyAt = idle && !o.pending && r.restAt ? r.restAt : now;
  if (!idle || o.pending) return null;
  if (tab.idleTold || !reports(tab) || !o.card || o.card.status !== 'working' || r.background > 0 || now - Math.max(r.busyAt, r.restAt || 0) < IDLE_MS) return null;
  tab.idleTold = true; // kept in state.json: a restart of HQ does not tell the same stop again
  return `[Claude HQ, automatic] Worker "${tab.name}" (${o.run}) has been idle for 10 minutes, its card still says working: ${o.card.headline}. ` +
    (r.background === 0 ? 'Nothing of its own runs in the background. ' : 'HQ can\'t tell whether something of its own still runs in the background. ') +
    'It may have stopped without saying so (a refused action, a question in its last reply), or wait for something HQ can\'t see, such as a cloud job. Look with read_session. You are told this once per stop.';
}

module.exports = { hook, started, look, IDLE_MS };
