// No key of HQ's may land in a permission prompt. HQ reads a copy of the screen that runs some milliseconds behind, so
// looking at it is not enough. Measured with Claude Code 2.1.351 on 17 Dec 2026 (how: CLAUDE.md, "Remote Control on the
// workers"):
// - A turn that starts by itself (a background command ended, a message from another session, also over Remote Control)
//   sends UserPromptSubmit about 2 s before a prompt can come.
// - A background agent of a session at rest starts no turn: PermissionRequest comes only about 14 ms before its prompt, and
//   Claude Code does not wait for HQ's answer to it.
// - PreToolUse comes before every tool's prompt, an agent's too, and Claude Code WAITS for the answer: answered 3 s late,
//   the prompt came 3 s late.
// So while HQ types into a session it answers PreToolUse only after its last key (wait), and it starts no typing while a
// step may still bring its prompt up (mayAsk). The answer is always empty: never a decision. Every hook also counts
// (r.hooks), so HQ stops before the next key when anything happened.
const ASK_MS = 2 * 60_000; // a step that began and has no result yet: its prompt may still come (auto mode thinks first)
const WAIT_MS = 3000;      // never hold a step longer (Claude Code gives a hook 5 s, then goes on without it)

// An ordinary message (src/typing.js) is typed into a session at rest while a helper agent of it goes on. The prompt of a
// helper's step comes soon after the step began, so the paste waits while one is that young, but not for ever: helpers can
// go from step to step for hours.
const HELPER_MS = 15_000, HELPER_MAX_MS = 60_000, HELPER_AGAIN_MS = 10_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// every hook of the session. r.steps: tool_use_id -> { at, agent } of the steps without a result
function hook(r, ev, now = Date.now()) {
  r.hooks = (r.hooks || 0) + 1;
  const steps = r.steps || (r.steps = new Map()), e = ev.hook_event_name, agent = ev.agent_id || '';
  if (e === 'PreToolUse') steps.set(ev.tool_use_id || '?' + r.hooks, { at: now, agent });
  else if (e === 'PostToolUse' || e === 'PostToolUseFailure') steps.delete(ev.tool_use_id);
  else if (e === 'Stop' || e === 'SubagentStop' || e === 'SessionStart') for (const [id, s] of steps) if (e === 'SessionStart' || s.agent === agent) steps.delete(id);
}
function started(r) { r.steps = null; } // a new Claude in the tab
function mayAsk(r, now = Date.now()) {
  if (r.limited && r.limited()) return true; // it waits for the plan's limit, and a key of HQ's could end that wait (src/plan-limit.js)
  for (const [id, s] of r.steps || []) { if (now - s.at < ASK_MS) return true; r.steps.delete(id); }
  return false;
}
function helperAsks(r, now = Date.now()) {
  if (![...(r.steps || new Map()).values()].some((s) => s.agent && now - s.at < HELPER_MS)) { r.helperWait = null; return false; }
  const w = r.helperWait && now - r.helperWait.seen < HELPER_AGAIN_MS ? r.helperWait : (r.helperWait = { since: now, seen: now });
  w.seen = now;
  return now - w.since < HELPER_MAX_MS;
}
// is HQ in the middle of typing there? Remote Control (src/remote.js), or a message between its paste and its Enter
const typingNow = (r) => !!r.rcTyping || r.inFlight != null;
async function wait(r) { for (const end = Date.now() + WAIT_MS; typingNow(r) && Date.now() < end;) await sleep(10); }

module.exports = { hook, started, mayAsk, helperAsks, wait, ASK_MS, WAIT_MS, HELPER_MS, HELPER_MAX_MS };
