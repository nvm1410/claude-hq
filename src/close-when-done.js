// close_session with when_done: true (since 0.23.0): the Team Lead asks once, and HQ closes that worker when it has
// finished, so nobody has to look again and again. Kept on the tab (tab.closeWhenDone = { at, summary, keepCard,
// wasBusy }) and looked at every 2 s. It never stops work and never closes a session that waits for the manager:
// - its card must say done, written after the request if it was at work then (an older "done" is of an earlier task);
// - idle for REST_MS at an empty input box, no prompt or question, nothing typed there by the manager, no message on its
//   way, nothing of its own running in the background and no keys_run command of it still running;
// - a card that asks for something (needs input, blocked, or a "needs" text) keeps it open until that is settled.
const REST_MS = 15_000;       // the last lines of its answer, and a manager who wants to type right after it
const OLD_CARD_MS = 5 * 60_000; // idle this long with an older card: the Team Lead is told, once

function ask(tab, { summary, keepCard, busy }, now = Date.now()) { tab.closeWhenDone = { at: now, summary, keepCard: !!keepCard, wasBusy: !!busy }; }
function cancel(tab) { const had = !!tab.closeWhenDone; delete tab.closeWhenDone; return had; }

// o: { card, prompt, pending, empty: its input box is on screen and empty, typing: the manager unlocked it to type,
// keysRunning, now } -> null | 'close' | { tell }
function look(tab, r, o) {
  const m = tab.closeWhenDone, now = o.now ?? Date.now();
  if (!m || !r.proc || !r.ready || r.live !== 'waiting' || !r.restAt || now - r.restAt < REST_MS) return null;
  if (o.prompt || o.pending || !o.empty || o.typing || o.keysRunning || r.background > 0) return null;
  const c = o.card || {};
  if (c.status !== 'done' || c.needs) return null;
  if (m.wasBusy && !((c.updatedAt || 0) > m.at)) {
    if (m.told || now - r.restAt < OLD_CARD_MS) return null;
    m.told = true;
    return { tell: `[Claude HQ, automatic] "${tab.name}" was to be closed when finished. It is idle, but its card still says what it said before you asked, so it stays open. Look with read_session, then close it yourself or ask it to update its card.` };
  }
  return 'close';
}

module.exports = { ask, cancel, look, REST_MS, OLD_CARD_MS };
