// A session stopped by the plan's usage limit (since 0.24.0). Tried with Claude Code 2.1.358 and a stand-in server:
// - Claude Code sends StopFailure with error "rate_limit" and no Stop; its conversation file then has the reset time
//   (quotaLimits.resetsAt). It waits for a 5-hour limit and goes on by itself up to about two minutes after the reset: the
//   screen says "continue automatically". For a reset more than 24 hours away it asks the manager first.
// - The wait is lost when Claude ends (a restart of HQ), or with Esc.
// HQ gets around nothing here: it shows who waits and until when, types nothing of its own into such a session before the
// reset, and never answers that question. Whoever has not gone on after the reset is named to the Team Lead, once.
// tab.limit = { until, at, auto: it goes on by itself, says its screen } is kept in state.json, so a restart loses nothing.
const { inputText } = require('./inputbox');

const GRACE_MS = 5 * 60_000; // after the reset: time to go on by itself
// only the live line under the input box: the same words stay in the conversation above it after the wait was cancelled
const AUTO_RX = /continu\w* automatically/i;
const under = (snap) => { let i = snap.rows.length; while (i > 0 && !/^─{10,}/.test(snap.rows[i - 1])) i--; return snap.rows.slice(i).join(' ').replace(/\s+/g, ' '); };

const isLimit = (ev) => ev.hook_event_name === 'StopFailure' && ev.error === 'rate_limit' && !ev.agent_id;
// the reset time from the last lines of a conversation file (text), or null: another error, no plan limit
function resetOf(text, now = Date.now()) {
  const lines = String(text || '').split('\n').filter(Boolean).slice(-12).reverse();
  for (const l of lines) {
    if (!l.includes('"quotaLimits"')) continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    const q = e.type === 'assistant' && !e.isSidechain && e.quotaLimits, t = q && q.status === 'rejected' ? Number(q.resetsAt) * 1000 : 0;
    return t > now - 60_000 && t < now + 40 * 86400_000 ? t : null;
  }
  return null;
}
function hit(tab, until, now = Date.now()) { tab.limit = { until, at: now, auto: false }; }
// a step of a turn: it goes on. true when that ended a wait
function goesOn(tab, ev) {
  if (!tab.limit || ev.agent_id || !['UserPromptSubmit', 'PostToolUse', 'Stop'].includes(ev.hook_event_name)) return false;
  delete tab.limit; return true;
}
// looked at every 2 s. snap: its screen, null when its Claude does not run -> { changed, rest: it sits at its input box, over }
function look(tab, snap, now = Date.now()) {
  const m = tab.limit; if (!m) return null;
  const box = !!snap && inputText(snap) !== null;
  // from the reset on the line is gone, some seconds before it goes on: what it said last counts, while its Claude runs
  const auto = now >= m.until ? m.auto && !!snap : box && AUTO_RX.test(under(snap));
  const changed = auto !== m.auto; m.auto = auto;
  return { changed, rest: box, over: now >= m.until + (auto ? GRACE_MS : 0) };
}
// no message of HQ's goes in now
const holds = (tab, now = Date.now()) => !!tab.limit && now < tab.limit.until + (tab.limit.auto ? GRACE_MS : 0);

const clock = (t) => new Date(Math.ceil(t / 60_000) * 60_000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
// the note to the Team Lead about those whose limit is over and who have not gone on
function note(tabs) {
  if (!tabs.length) return '';
  const own = tabs.some((t) => t.role === 'lead'), l = tabs.filter((t) => t.role !== 'lead'), at = clock(Math.max(...tabs.map((t) => t.limit.until)));
  return `[Claude HQ, automatic] The plan's usage limit was reset at ${at}. ` + (l.length ? `It had stopped ${l.map((t) => `"${t.name}"`).join(', ')}, and ${l.length > 1 ? 'they have' : 'it has'} not gone on by ${l.length > 1 ? 'themselves' : 'itself'}. Look with read_session, and send ${l.length > 1 ? 'each of them' : 'it'} a message to go on where the work is still wanted.` : '') +
    (own ? `${l.length ? ' ' : ''}It had stopped you too: go on with what you were doing.` : '');
}

module.exports = { isLimit, resetOf, hit, goesOn, look, holds, note, clock, GRACE_MS };
