// Which tabs have Claude Code's Remote Control (src/remote.js): the Team Lead and the Assistant, each with its own
// controller, saved state and switch. Every other tab has none. A tab that stops being the Assistant while its Remote
// Control was on (or still being turned off) is disconnected by a controller of its own, at its next idle moment: a
// Claude that was connected reconnects by itself on resume, so that debt is kept on the tab (tab.rcOwed) until Claude
// confirms it, also across a restart of HQ and a close and reopen of the tab.
const { createRemote } = require('./remote');

// getState(): HQ's state (tabs, remoteControl = the lead's { on, owed }, remoteAssistant = the Assistant's)
function createRemotes({ log, getState, R, save, changed, push, startPty, flush, dev }) {
  const byRole = (role) => getState().tabs.find((t) => t.role === role) || null;
  const common = { log, R, dev, flush: (t) => { if (t) flush(t); }, onChange: () => push() };
  const forRole = (role, key, o) => createRemote({ ...common, ...o,
    getTab: () => byRole(role), isMine: (t) => t.role === role,
    getPersist: () => getState()[key], setPersist: (v) => { getState()[key] = v; save(); },
    startTab: () => { const t = byRole(role); if (t) startPty(t); } });
  const lead = forRole('lead', 'remoteControl', { who: 'the Team Lead', label: (t) => t.name });
  // on from the start: the manager asked for it (0.14.0)
  const assistant = forRole('assistant', 'remoteAssistant', { who: 'the Assistant', label: () => 'Assistant', defaults: { on: true }, logName: 'remote control (Assistant)' });

  const former = new Map(); // tab id -> the controller that disconnects it
  let running = false;
  const owing = (t) => !!t && !!t.rcOwed && t.role === 'worker';
  function sync() {
    const tabs = getState().tabs;
    for (const [id, c] of former) if (!owing(tabs.find((t) => t.id === id)) && !c.isBusy()) { c.stop(); former.delete(id); }
    for (const t of tabs) {
      if (!owing(t) || former.has(t.id)) continue;
      const id = t.id, get = () => getState().tabs.find((x) => x.id === id) || null;
      const c = createRemote({ ...common, who: `"${t.name}"`, label: () => '', logName: `remote control (no longer the Assistant, ${id})`,
        getTab: get, isMine: (x) => x.id === id, startTab: () => {},
        getPersist: () => ({ on: false, owed: owing(get()) }),
        setPersist: (v) => { const x = get(); if (x && !v.owed) { delete x.rcOwed; changed(); } } });
      former.set(id, c);
      c.rebind();
      if (running) c.start();
    }
  }
  const all = () => [lead, assistant, ...former.values()];

  // call after the Assistant role changed hands; before: the tab that had it (or null)
  function assistantMoved(before) {
    const p = assistant.snapshot(), now = byRole('assistant');
    if (before && before !== now && (p.on || p.owed)) before.rcOwed = true;
    if (now) delete now.rcOwed;
    if (p.owed) getState().remoteAssistant = { on: false, owed: false }; // that debt belongs to the old tab
    changed();
    assistant.rebind();
    sync();
  }

  return {
    lead, assistant, assistantMoved, sync,
    args: (tab) => all().flatMap((c) => c.args(tab)),
    spawned: (tab) => { sync(); all().forEach((c) => c.spawned(tab)); },
    exited: (tab) => all().forEach((c) => c.exited(tab)),
    hold: (tabId, d) => all().some((c) => c.hold(tabId, d)),
    kick: () => { lead.kick(); assistant.kick(); },
    start: () => { running = true; sync(); all().forEach((c) => c.start()); },
    stop: () => { running = false; all().forEach((c) => c.stop()); },
    formerCount: () => former.size,
  };
}

module.exports = { createRemotes };
