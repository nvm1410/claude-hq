// Which tabs have Claude Code's Remote Control (src/remote.js): the Team Lead and the Assistant, each with its own
// controller, saved state and switch, and the workers, with one switch for all of them and a controller per tab
// (src/worker-remote.js says when a worker is wanted connected).
// A Claude that was connected connects again by itself on resume. So each worker tab remembers that its Claude is, or
// may be, connected (tab.rcUp, in state.json) until Claude confirms the disconnect: that holds across a restart of HQ, a
// close and reopen of the tab, and the Assistant's role moving on (that tab is a worker from then on).
const { createRemote } = require('./remote');
const { wants, holdsMessage, summary } = require('./worker-remote');

// getState(): HQ's state (tabs, remoteControl = the lead's { on, owed }, remoteAssistant = the Assistant's,
// remoteWorkers = { on }); card(tab): its board card; pending(tab): messages on their way to it
function createRemotes({ log, getState, R, save, changed, push, startPty, flush, dev, card = () => null, pending = () => 0 }) {
  const byRole = (role) => getState().tabs.find((t) => t.role === role) || null;
  const byId = (id) => getState().tabs.find((t) => t.id === id) || null;
  const common = { log, R, flush: (t) => { if (t) flush(t); }, onChange: () => push() };
  const app = dev ? 'Claude HQ Dev' : 'Claude HQ';
  const forRole = (role, key, o) => createRemote({ ...common, ...o,
    getTab: () => byRole(role), isMine: (t) => t.role === role,
    getPersist: () => getState()[key], setPersist: (v) => { getState()[key] = v; save(); },
    startTab: () => { const t = byRole(role); if (t) startPty(t); } });
  const lead = forRole('lead', 'remoteControl', { who: 'the Team Lead', label: (t) => `${app} - ${t.name}` });
  // on from the start: the manager asked for it (0.14.0)
  const assistant = forRole('assistant', 'remoteAssistant', { who: 'the Assistant', label: () => `${app} - Assistant`, defaults: { on: true }, logName: 'remote control (Assistant)' });

  // ------------------------------------------------------------ the workers
  const isWorker = (t) => !!t && t.role !== 'lead' && t.role !== 'assistant';
  const workersOn = () => (getState().remoteWorkers || { on: true }).on !== false; // on until the manager turns it off
  let workersSince = Date.now();
  const workers = new Map(); // tab id -> its controller
  let running = false;
  const wanted = (t) => isWorker(t) && workersOn() && wants(R(t.id), card(t), pending(t));
  const setUp = (t, v) => { if (!isWorker(t) || !!t.rcUp === v) return; if (v) t.rcUp = true; else delete t.rcUp; save(); };
  function sync() {
    const tabs = getState().tabs;
    for (const [id, w] of workers) if (!isWorker(tabs.find((t) => t.id === id)) && !w.c.isBusy()) { w.c.stop(); workers.delete(id); }
    for (const t of tabs) {
      if (t.rcOwed) { delete t.rcOwed; if (isWorker(t)) t.rcUp = true; } // what up to 0.20.x called it
      if (!isWorker(t) || workers.has(t.id)) continue;
      const id = t.id, get = () => { const x = byId(id); return isWorker(x) ? x : null; };
      const w = { want: null };
      w.c = createRemote({ ...common, who: `"${t.name}"`, connectFirst: true, logName: `remote control (worker ${id})`,
        label: (x) => `${dev ? 'HQ Dev' : 'HQ'} - ${x.name}`, // short, so the phone's list still shows the worker's own name
        getTab: get, isMine: (x) => x.id === id && isWorker(x), startTab: () => {},
        getPersist: () => {
          const x = get(), on = wanted(x);
          if (w.want !== null && w.want !== on) { w.want = on; w.c.again(); }
          w.want = on;
          return { on, owed: !on && !!(x && x.rcUp) };
        },
        setPersist: (v) => { if (!v.owed) setUp(get(), false); },
        mayBeUp: (x) => setUp(x, true) });
      workers.set(id, w);
      if (running) w.c.start();
    }
  }
  const all = () => [lead, assistant, ...[...workers.values()].map((w) => w.c)];
  const workerList = () => [...workers].map(([id, w]) => { const t = byId(id), s = w.c.snapshot(); return t && { id, name: t.name, running: !!R(id).proc, status: s.status, detail: s.detail }; }).filter(Boolean);
  const broken = () => [...workers.values()].some((w) => w.c.snapshot().status === 'failed');
  const workersSwitch = {
    set(on) {
      if (!!on === workersOn()) return;
      getState().remoteWorkers = { on: !!on }; save();
      workersSince = Date.now();
      log('remote control (workers): switch', on ? 'on' : 'off');
      sync();
      for (const w of workers.values()) { w.c.again(); w.c.tick(); }
      push();
    },
    snapshot: () => summary(workersOn(), workerList(), workersSince),
  };
  // a message for a worker waits until it is connected (src/typing.js, canType)
  function connectFirst(tabId) {
    const w = workers.get(tabId);
    return !!w && holdsMessage(R(tabId), { on: workersOn(), status: w.c.snapshot().status, broken: broken() });
  }

  // call after the Assistant role changed hands; before: the tab that had it (or null)
  function assistantMoved(before) {
    const p = assistant.snapshot(), now = byRole('assistant');
    if (before && before !== now && (p.on || p.owed)) before.rcUp = true; // a worker now: the workers' switch decides
    const wasUp = !!(now && now.rcUp);
    if (now) { delete now.rcUp; delete now.rcOwed; }
    if (!p.on) getState().remoteAssistant = { on: false, owed: wasUp }; // an old debt belongs to the old tab
    changed();
    assistant.rebind();
    sync();
  }

  return {
    lead, assistant, workers: workersSwitch, assistantMoved, sync, connectFirst,
    args: (tab) => { sync(); return all().flatMap((c) => c.args(tab)); },
    spawned: (tab) => { sync(); all().forEach((c) => c.spawned(tab)); },
    exited: (tab) => all().forEach((c) => c.exited(tab)),
    hold: (tabId, d) => all().some((c) => c.hold(tabId, d)),
    isActive: (tab) => (tab.role === 'lead' ? lead : tab.role === 'assistant' ? assistant : (workers.get(tab.id) || {}).c || { snapshot: () => ({}) }).snapshot().status === 'active',
    worker: (tabId) => (workers.get(tabId) || {}).c || null, // for the dev control file
    kick: () => { lead.kick(); assistant.kick(); }, // never a worker: a paused one stays paused
    start: () => { running = true; sync(); all().forEach((c) => c.start()); },
    stop: () => { running = false; all().forEach((c) => c.stop()); },
  };
}

module.exports = { createRemotes };
