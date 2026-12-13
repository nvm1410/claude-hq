// When a worker's "needs input / blocked / has finished" may be told (to the Team Lead) and shown (to the manager).
// A card can ask something that a message already on its way to the session answers (13 Dec 2026: the message had waited
// 22 minutes for a busy worker, and the note went out one second before it was typed). So while messages for a session
// wait, its ask is HELD: no note, and the card, the to-do list, the badges and the phone view do not say it needs the
// manager. The note goes out at the end of the turn that handled the messages, if the card still says so.
// Nothing is lost: a held ask is kept on the tab (tab.held, in state.json) until it was told, and it is told with a
// remark that a message still waits when the session rests for REST_MS without getting it (the manager's own draft in
// its input box, a prompt, a session that is not running after a restart). An ask that was told or shown to the manager
// at the end of a turn (tab.announced) is never hidden again by a later message.
// A session at a Claude Code prompt is not handled here: that shows at once (src/prompt-watch.js, live state).
const { asksManager, wasTold, STOPPED } = require('./lead-report');

const REST_MS = 2 * 60_000;   // at rest with the message still waiting: tell it anyway
const WORK_MS = 30 * 60_000;  // working all that time: the manager sees the ask again (one command may run this long)
const SETTLED_MS = 15_000;    // at rest with nothing waiting any more and no turn started: tell it

const NONE = Object.freeze({ note: false, show: false, waiting: false });

// what the card says that someone has to hear about; null = nothing
function askKey(card) {
  return card && (STOPPED[card.status] || asksManager(card)) ? card.status + '|' + card.updatedAt : null;
}

// o: { card, pending: messages not delivered yet, live, quiet: a "working" session that is idle in fact, deliveredAt:
// when the last message went in, event: 'card' (the card was just posted), 'stop' (a turn ended) or 'tick', now }
// -> { note: tell the Team Lead now, waiting: ...and say that a message still waits, show: the manager may be notified }
function step(tab, o) {
  const now = o.now ?? Date.now(), key = askKey(o.card);
  if (!key || tab.announced === key || tab.lastReported === key) { delete tab.held; return NONE; }
  const told = (r) => { delete tab.held; tab.announced = key; return { ...NONE, ...r, note: true }; };
  const early = !STOPPED[o.card.status]; // a working card with a wish: told as soon as it says so, not at the turn's end
  const old = wasTold(tab, o.card.needs); // the same wish as before: the manager has seen it, never hide it again
  if (early && old) { delete tab.held; return NONE; }
  const prompt = o.live === 'needs_approval';
  const rest = !prompt && (!['working', 'starting'].includes(o.live) || !!o.quiet);
  if (!tab.held) {
    if (!o.pending) return o.event === 'stop' || (early && o.event === 'card') ? told({ show: o.event === 'card' }) : { ...NONE, show: o.event === 'card' };
    tab.held = { at: now, ...(old ? { shown: true } : {}) };
  }
  const h = tab.held;
  const shown = () => { const first = !h.shown; h.shown = true; return first; };
  if (o.event === 'stop') h.stopped = true;
  if (o.pending) {
    delete h.emptyAt;
    if (rest || prompt) h.restAt = h.restAt || now; else delete h.restAt;
    if (h.restAt ? now - h.restAt < REST_MS : now - h.at < WORK_MS) return NONE;
    if (early || rest || h.stopped) return told({ waiting: true, show: shown() });
    return { ...NONE, show: shown() }; // in the middle of a turn: the note comes at its end
  }
  // the messages are in (or gone): the turn that handles them decides
  if (!h.emptyAt) { h.emptyAt = now; delete h.restAt; }
  if (rest) h.restAt = h.restAt || now; else delete h.restAt;
  if (o.event === 'stop' || (h.restAt && now - h.restAt >= SETTLED_MS)) return told({ show: shown() });
  if (o.deliveredAt && o.card.updatedAt > o.deliveredAt) return early ? told({ show: shown() }) : { ...NONE, show: shown() }; // it knows the message and still asks
  if (now - h.at >= WORK_MS) return { ...NONE, show: shown() };
  return NONE;
}

// after a restart the clocks start again: HQ was off, not the session at rest
function restarted(tab) { if (tab.held) { delete tab.held.restAt; delete tab.held.emptyAt; } }

const hidden = (tab) => !!(tab && tab.held && !tab.held.shown);
// the card as the manager sees it (board, to-do list, badges, phone view)
function view(tab, card, pending = 0) {
  if (!card || !hidden(tab)) return card;
  return { ...card, needs: '', status: card.status === 'needs_input' || card.status === 'blocked' ? 'working' : card.status, ...(pending ? { held: true } : {}) };
}

module.exports = { step, view, hidden, restarted, askKey, REST_MS, WORK_MS, SETTLED_MS };
