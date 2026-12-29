// A session stopped by the plan's usage limit (since 0.24.0). Tried with Claude Code 2.1.358 and a stand-in server:
// - Claude Code sends StopFailure with error "rate_limit" and no Stop; its conversation file then has the reset time
//   (quotaLimits.resetsAt). It waits for a 5-hour limit and goes on by itself up to about two minutes after the reset: the
//   screen says "continue automatically". For a reset more than 24 hours away it asks the manager first.
// - The wait is lost when Claude ends (a restart of HQ), or with Esc.
// - A message typed while it says that it goes on by itself is refused, but stays in the conversation. The wait goes on, also
//   one the manager chose at that question, and after the reset the message is read before the next step. When the limit
//   ended early, or in the minutes between the reset and the going on, the message starts the session at once.
// - Typed after Esc, or after "Stop and wait", a message is refused and starts no new wait: it is used up, and nothing goes on.
// So HQ types into a session that goes on by itself (a stop is read in time), and holds its messages for one that does not:
// that one takes no step before them, unless the manager lets it go on by hand.
// HQ gets around nothing here: it shows who waits and until when, and never answers that question. Whoever has not gone on
// after the reset is named to the Team Lead, once.
// tab.limit = { until, at, auto: it goes on by itself, says its screen, asks: a question or menu is open there } is kept in
// state.json, so a restart loses nothing. tab.limitTried: the reset time for which HQ took the limit as over early, once.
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
  if (ev.hook_event_name !== 'UserPromptSubmit') delete tab.limitTried; // a prompt can be refused again
  delete tab.limit; return true;
}
// looked at every 2 s. snap: its screen, null when its Claude does not run -> { changed, rest: it sits at its input box, over }
function look(tab, snap, now = Date.now()) {
  const m = tab.limit; if (!m) return null;
  const box = !!snap && inputText(snap) !== null;
  // from the reset on the line is gone, some seconds before it goes on: what it said last counts, while its Claude runs
  const auto = now >= m.until ? m.auto && !!snap : box && AUTO_RX.test(under(snap));
  const asks = !!snap && !box && now < m.until, changed = auto !== m.auto || asks !== !!m.asks; m.auto = auto; m.asks = asks;
  return { changed, rest: box, over: now >= m.until + (auto ? GRACE_MS : 0) };
}
// it waits: no Remote Control command goes in
const waits = (tab, now = Date.now()) => !!tab.limit && now < tab.limit.until + (tab.limit.auto ? GRACE_MS : 0);
// and no message either: it would be refused, and nothing would go on with it after the reset
const holds = (tab, now = Date.now()) => waits(tab, now) && !tab.limit.auto;
// The limit seems to be over before its time (more usage was bought, or given): every figure of the plan meter
// ({ at, data }, src/usage.js) read since then is below 100 %. Believed once for each reset time: were it wrong, the next
// message is refused and the session waits again.
function lifted(tab, usage) {
  const m = tab.limit, d = usage && usage.data;
  if (!m || m.auto || tab.limitTried === m.until || !d || !d.available || !d.limits.length || !(usage.at > m.at + 60_000) || d.limits.some((l) => l.percent >= 100)) return false;
  tab.limitTried = m.until; m.early = true; return true;
}

// "12:41", on another day "Sun, 3 Jan, 12:41"
function clock(t, now = Date.now()) {
  const d = new Date(Math.ceil(t / 60_000) * 60_000), tm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? tm : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + tm;
}
// for list_sessions and read_session
const line = (tab) => `waits for the plan's usage limit until ${clock(tab.limit.until)}; ${tab.limit.auto ? 'it goes on by itself after that' : 'it does not go on by itself' + (tab.limit.asks ? ', and its screen shows a question or menu for the manager' : '')}`;
// what send_to_session answers for such a session. before: how many messages wait there before this one
function answer(tab, before = 0) {
  const n = tab.name, until = clock(tab.limit.until), after = before ? `, after the ${before} before it` : '';
  if (tab.limit.auto) return `On its way to ${n}, which waits for the plan's usage limit until ${until}: Claude HQ types it in during the wait${after}. Claude Code refuses it for now but keeps it in the conversation, and ${n} reads it when it goes on by itself after the reset, before its next step. Only if somebody's unsent text stands in its input box does the message wait, and then ${n} may take a step first. No need to send it again.`;
  return `HELD, not read yet: the plan's usage limit stopped ${n} until ${until}, and it does not go on by itself${tab.limit.asks ? ' (its screen shows a question or menu for the manager)' : ''}. Claude HQ types the message in after the reset${after}, or as soon as ${n} is set to go on by itself. It takes no step before that, unless the manager lets it go on by hand: then it may take a step before it has read the message. No need to send it again.`;
}
// the note to the Team Lead about those whose limit is over and who have not gone on
// waiting(tab): how many messages HQ kept for it, which it types in now
function note(tabs, waiting = () => 0) {
  if (!tabs.length) return '';
  const own = tabs.some((t) => t.role === 'lead'), l = tabs.filter((t) => t.role !== 'lead'), at = clock(Math.max(...tabs.map((t) => t.limit.until)));
  const over = tabs.every((t) => t.limit.early) ? `The plan's usage limit seems to be over before its time (${at}): the usage figures are below 100 % again.` : `The plan's usage limit was reset at ${at}.`;
  const kept = l.filter((t) => waiting(t)).map((t) => `"${t.name}"`).join(', ');
  return `[Claude HQ, automatic] ${over} ` + (l.length ? `It had stopped ${l.map((t) => `"${t.name}"`).join(', ')}, and ${l.length > 1 ? 'they have' : 'it has'} not gone on by ${l.length > 1 ? 'themselves' : 'itself'}. Look with read_session, and send ${l.length > 1 ? 'each of them' : 'it'} a message to go on where the work is still wanted.${kept ? ` Claude HQ types the messages it kept for ${kept} in now: those need nothing from you.` : ''}` : '') +
    (own ? `${l.length ? ' ' : ''}It had stopped you too: go on with what you were doing.` : '');
}

module.exports = { isLimit, resetOf, hit, goesOn, look, waits, holds, lifted, note, clock, line, answer, GRACE_MS };
