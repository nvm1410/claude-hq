// Remote Control on the worker tabs (since 0.21.0): one switch for all of them, on until the manager turns it off, so
// a worker that waits at a permission prompt can be answered from the Claude app on the phone.
//
// It would be nicest to connect a worker only at that moment, but Claude Code can't: /remote-control is typed into the
// input box, a prompt replaces that box, and HQ never types into a prompt. The documented setting remoteControlAtStartup
// is read at the start only (tried on 17 Dec 2026 with Claude Code 2.1.351: changed under a session at a prompt, it was
// not connected after 40 s). So a worker is connected BEFORE a prompt can come up: while it has open work. Once its card
// says done and it rests, it is disconnected, so the list in the Claude app stays short. Closing a tab ends its Claude.
//
// - Claude starts with the launch flag when there is open work (src/remote.js, args).
// - New work for a worker that was done: HQ connects it first and types the message after that (holdsMessage), for
//   FIRST_MS at most. A message is never lost or held longer because of this.
// - What the manager types into a finished worker by hand starts a turn at once: it is connected at its next rest.
const GRACE_MS = 60_000;  // done and at rest this long: disconnect (a follow-up often comes right away)
const FIRST_MS = 25_000;  // how long a message waits for the connection
const DEV_S = process.env.HQ_DEV === '1' && /^\d+$/.test(process.env.HQ_DEV_RC_GRACE || '') ? Number(process.env.HQ_DEV_RC_GRACE) : null;
const graceMs = DEV_S === null ? GRACE_MS : DEV_S * 1000;

// Should this worker be connected now? r: its runtime record (r.rcWant: the last answer), card: its board card,
// pending: messages on their way to it. Only a card that says done ends it, and only at rest: in the middle of a turn
// the last answer stays (a worker often posts "done" and then goes on for a minute).
function wants(r, card, pending, now = Date.now()) {
  if (!card || card.status !== 'done' || pending) return (r.rcWant = true);
  const busy = !!r.proc && ['working', 'starting', 'needs_approval'].includes(r.live) && !r.quietRest;
  if (busy || now - Math.max(r.restAt || 0, card.updatedAt || 0) < graceMs) return !!r.rcWant;
  return (r.rcWant = false);
}

// Does a message wait until the worker is connected? status: of its controller; broken: Remote Control failed on some
// worker, so nothing waits for it
function holdsMessage(r, { on, status, broken, now = Date.now() }) {
  if (!r.queue.length || !on || broken || status === 'active' || !r.proc || !r.ready || r.live !== 'waiting') return false;
  // the wait starts with the first look; main looks every 2 s while something waits, so a gap means a new message
  const f = r.rcFirst && now - r.rcFirst.seen < 10_000 ? r.rcFirst : (r.rcFirst = { at: now, seen: now });
  f.seen = now;
  return now - f.at < FIRST_MS;
}

// the one switch, from all workers: [{ name, status, detail, running }] -> what the top row shows
function summary(on, list, since) {
  const up = list.filter((w) => w.running), of = (...s) => up.filter((w) => s.includes(w.status));
  const names = (ws) => ws.slice(0, 8).map((w) => w.name).join(', ') + (ws.length > 8 ? ` and ${ws.length - 8} more` : '');
  const why = (ws) => ws.slice(0, 5).map((w) => `${w.name}: ${w.detail || 'connecting'}`).join('\n') + (ws.length > 5 ? `\nand ${ws.length - 5} more` : '');
  const active = of('active'), waits = of('connecting'), failed = of('failed'), leaving = of('disconnecting');
  const status = !on ? (leaving.length ? 'disconnecting' : failed.length ? 'failed' : 'off') : failed.length ? 'failed' : waits.length ? 'connecting' : 'active';
  const detail = [active.length ? `Connected now: ${names(active)}` : on ? 'Connected now: none (no running worker has open work)' : '',
    waits.length && `Not connected yet:\n${why(waits)}`, failed.length && `Failed:\n${why(failed)}`, leaving.length && `Finished, turning off: ${names(leaving)}`].filter(Boolean).join('\n');
  return { on, status, detail, since, connected: active.length };
}

module.exports = { wants, holdsMessage, summary, GRACE_MS, FIRST_MS };
