// close_session with when_done: true (since 0.23.0): the Team Lead asks once, and HQ closes that worker when it has
// finished, so nobody has to look again and again. Kept on the tab (tab.closeWhenDone = { at, summary, keepCard,
// wasBusy }) and looked at every 2 s. It never stops work and never closes a session that waits for the manager:
// - its card must say done, written after the request if it was at work then (an older "done" is of an earlier task);
// - idle for REST_MS at an empty input box, no prompt or question, nothing typed there by the manager, no message on its
//   way, nothing of its own running in the background and no keys_run command of it still running;
// - not while its tab is the one in front, nor until REST_MS after the manager went to another: they may be reading;
// - a restart of HQ drops the request (dropAll), and the Team Lead is told: the manager opens a paused tab to read or go on;
// - a card that asks for something (needs input, blocked, or a "needs" text) keeps it open until that is settled.
// One that has finished and stays open only because the manager has it in front or may write in it (kept) can stay so for
// hours. The Team Lead is told once after KEPT_MS; list_sessions says it at once.
const KEPT_MS = 30 * 60_000;
const REST_MS = 15_000;       // the last lines of its answer, and a manager who wants to type right after it
const OLD_CARD_MS = 5 * 60_000; // idle this long with an older card: the Team Lead is told, once

function ask(tab, { summary, keepCard, busy }, now = Date.now()) { tab.closeWhenDone = { at: now, summary, keepCard: !!keepCard, wasBusy: !!busy }; }
function cancel(tab) { const had = !!tab.closeWhenDone; delete tab.closeWhenDone; return had; }

// what of the manager keeps a finished one open, in words; '' for nothing
const keptBy = (o) => (o.front ? 'its tab is the one in front in Claude HQ' : o.typing ? 'the manager unlocked it to type there, or text they typed waits in its bar' : !o.empty ? 'its input box is not empty' : '');

// o: { card, prompt, pending, empty: its input box is on screen and empty, typing: the manager unlocked it to type, or
// text they typed waits in the bar of the locked tab, front: its tab is the one in front, keysRunning, now } -> null | 'close' | { tell }
function look(tab, r, o) {
  const m = tab.closeWhenDone, now = o.now ?? Date.now();
  if (m && o.front) r.frontAt = now;
  const kept = m ? keptBy(o) : '', since = r.keptAt;
  r.keptAt = 0;
  if (!m || !r.proc || !r.ready || r.live !== 'waiting' || !r.restAt || now - r.restAt < REST_MS) return null;
  if (o.prompt || o.pending || o.keysRunning || r.background > 0) return null;
  const c = o.card || {};
  if (c.status !== 'done' || c.needs) return null;
  const old = m.wasBusy && !((c.updatedAt || 0) > m.at);
  if (kept && !old) {
    r.keptAt = since || now;
    if (m.keptTold || now - r.keptAt < KEPT_MS) return null;
    m.keptTold = true;
    return { tell: `[Claude HQ, automatic] "${tab.name}" was to be closed when finished. It has finished, but it is still open after ${KEPT_MS / 60_000} minutes: ${kept}. It is closed by itself about 15 seconds after that ends. You need not do anything, and you are told this once.` };
  }
  if (!kept && now - (r.frontAt || 0) < REST_MS) return null;
  if (old) {
    if (m.told || now - r.restAt < (kept ? KEPT_MS : OLD_CARD_MS)) return null;
    m.told = true;
    return { tell: `[Claude HQ, automatic] "${tab.name}" was to be closed when finished. It is idle, but its card still says what it said before you asked, so it stays open. Look with read_session, then close it yourself or ask it to update its card.` };
  }
  return 'close';
}

// at HQ's start -> the note for the Team Lead, '' when there was no request
function dropAll(tabs) {
  const l = tabs.filter((t) => cancel(t));
  return !l.length ? '' : `[Claude HQ, automatic] Claude HQ was restarted, so ${l.length > 1 ? 'these requests' : 'this request'} to close a worker when it is done ${l.length > 1 ? 'were' : 'was'} dropped: ${l.map((t) => `"${t.name}"`).join(', ')}. ${l.length > 1 ? 'They stay' : 'It stays'} open. Ask again with close_session if ${l.length > 1 ? 'they' : 'it'} should still be closed.`;
}

module.exports = { ask, cancel, dropAll, look, REST_MS, OLD_CARD_MS, KEPT_MS };
