// A message on its way to a session, and what the Team Lead and the manager are told meanwhile: the joint between
// src/typing.js (types it once the session is idle), src/step-delivery.js (hands it over between two steps) and
// src/note-hold.js (holds the card's ask back while it waits). main.js calls it from the hooks, the board and its 2 s tick.
const { pending } = require('./typing');
const steps = require('./step-delivery');
const hold = require('./note-hold');

// card(tab): its board card; report(tab, why a message still waits or ''): the note to the Team Lead;
// notify(tab, card): the manager's Windows notification; queueChanged(tab): saves what is pending; flush(tab): types
function createDelivery({ R, card, log = () => {}, flush, queueChanged, report, notify, changed, waitReason, alive = () => true, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  // a batch of tool calls is done: HQ's answer to that hook, with the messages that wait, or null
  function handOver(tab, ev) {
    if (ev.hook_event_name !== 'PostToolBatch' || ev.agent_id) return null; // a subagent's step: its context is not the session's
    settleHanded(tab, true);
    const r = R(tab.id), out = steps.hand(r, tab.transcriptPath, now());
    if (!out) return null;
    log('steps:', tab.name, '-', r.handed.items.length, 'handed over between two steps:', r.handed.items.map((m) => m.id).join(' '));
    queueChanged(tab);
    return out;
  }
  // did what was handed over get through? If not, it is back in the queue and typed like any other message.
  function settleHanded(tab, batch = false) {
    const r = R(tab.id); if (!r.handed) return;
    const ids = r.handed.items.map((m) => m.id).join(' ');
    const how = steps.settle(r, { batch, restAt: r.proc ? r.restAt : r.restAt || 1, now: now() });
    if (!how) return;
    log('steps:', tab.name, '-', ids, how === 'seen' ? 'is in the conversation and Claude went on after it' : 'did not get through (' + how + '): back in the queue');
    queueChanged(tab);
    if (r.live === 'waiting') flush(tab);
  }
  // the note to the Team Lead and the ask on the card, held while messages wait. event: 'card', 'stop' or 'tick'
  function ask(tab, event, quiet = false) {
    if (tab.role === 'lead') return; // it gets HQ's notes all the time, and they answer nothing it asks the manager
    const r = R(tab.id), c = card(tab), was = JSON.stringify([tab.held, tab.announced]), had = !!tab.held;
    const n = pending(r).length;
    const got = hold.step(tab, { card: c, pending: n, live: r.live, quiet, deliveredAt: r.deliveredAt || 0, event, now: now() });
    if (got.show && (c.status === 'needs_input' || c.status === 'blocked')) notify(tab, c);
    if (got.note) report(tab, got.waiting ? waitReason(tab) || 'the session has not taken it yet' : '');
    if (tab.held && !had) log('ask held:', tab.name, '-', n, 'on the way to it');
    if (JSON.stringify([tab.held, tab.announced]) !== was) changed();
  }
  // the end of a turn. What was handed over during it is settled first; the transcript is written a moment later.
  async function turnEnded(tab) {
    const r = R(tab.id);
    for (let i = 0; i < 8 && r.handed; i++) { settleHanded(tab); if (r.handed) await sleep(250); }
    if (alive(tab)) ask(tab, 'stop');
  }
  return { handOver, settleHanded, ask, turnEnded };
}

module.exports = { createDelivery };
