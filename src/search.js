// Search in all conversations and notes: main's side. The work is done in a worker thread (src/search-worker.js), so
// the thread that routes the manager's keys and the terminals never reads a transcript for it. The worker starts with
// the first search and ends after half an hour without one, which frees its memory; the next search reads again.
//
// Which conversations: the open tabs, the closed sessions HQ can reopen, the closed Team Lead, the Team Lead's earlier
// conversations, and `pastChats` (state.json): the ones HQ used to forget (a tab closed with its X, a conversation
// before /clear, entries that fell off the end of those lists). A transcript Claude Code has deleted is just absent.
const path = require('path');
const { Worker } = require('worker_threads');

const IDLE_MS = 30 * 60e3;
const PAST_MAX = 400;

// every conversation HQ knows, newest list first, each session id once
function sourcesOf(state) {
  const out = [], seen = new Set();
  const add = (t, o) => {
    if (!t || !t.sessionId || seen.has(t.sessionId)) return;
    seen.add(t.sessionId);
    out.push({ key: t.sessionId, hint: t.transcriptPath || null, name: t.name || 'Session', ...o, lead: o.role === 'lead' });
  };
  for (const t of state.tabs || []) add(t, { kind: 'tab', tabId: t.id, role: t.role });
  if (state.closedLead) add(state.closedLead.tab, { kind: 'closed-lead', role: 'lead', at: state.closedLead.closedAt });
  for (const c of state.closedWorkers || []) add(c.tab, { kind: 'closed', tabId: c.tab && c.tab.id, role: 'worker', at: c.closedAt });
  for (const p of state.prevLeadSessions || []) add({ name: 'Team Lead', ...p }, { kind: 'past', role: 'lead', at: p.at });
  for (const p of state.pastChats || []) add(p, { kind: 'past', role: p.role, at: p.at });
  return out;
}

// remember a conversation that is about to leave HQ's lists, so it can still be found
function rememberPast(state, t, role = t && t.role) {
  if (!t || !t.sessionId) return;
  const rest = (state.pastChats || []).filter((p) => p.sessionId !== t.sessionId);
  state.pastChats = [{ sessionId: t.sessionId, ...(t.transcriptPath ? { transcriptPath: t.transcriptPath } : {}), name: t.name || 'Team Lead', role: role || 'worker', at: Date.now() }, ...rest].slice(0, PAST_MAX);
}

// deps: sources() -> sourcesOf(state); notes() -> [{ id, title, archived, file, text }]; keys() -> Promise of
// [{ name, value }]; keysVersion() -> changes when a key does; log
function createSearch({ sources, notes, keys, keysVersion, log = () => {}, idleMs = IDLE_MS }) {
  let w = null, seq = 0, idle = null, keysSent = null, notesSent = null;
  const waiting = new Map(); // id -> { resolve, reject }

  function drop(why) {
    const old = w; w = null; keysSent = notesSent = null;
    clearTimeout(idle);
    for (const p of waiting.values()) p.reject(new Error('The search stopped. Try again.'));
    waiting.clear();
    if (old) { old.removeAllListeners(); old.on('error', () => {}); old.terminate(); log('search: stopped,', why); }
  }
  function start() {
    const me = new Worker(path.join(__dirname, 'search-worker.js'), { resourceLimits: { maxYoungGenerationSizeMb: 16 } }); // collect the read lines early
    w = me;
    me.on('message', (m) => {
      if (m.log) return log(m.log);
      const p = waiting.get(m.id); if (!p) return;
      waiting.delete(m.id);
      if (!waiting.size) me.unref(); // an idle worker never keeps a process alive
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.r);
    });
    me.on('error', (e) => { log('search: worker failed:', e.message); if (w === me) drop('after an error'); });
    me.on('exit', () => { if (w === me) drop('it ended'); });
    log('search: started');
  }
  async function ask(msg) {
    // the keys are read before the worker is (re)used, so nothing is kept before it knows what to hide
    const v = keysVersion();
    const list = !w || keysSent !== v ? await keys() : null;
    if (!w) start();
    if (list) { keysSent = v; msg.keys = list; }
    const ns = notes();
    if (!notesSent || ns.length !== notesSent.length || ns.some((n, i) => { const o = notesSent[i]; return o.id !== n.id || o.text !== n.text || o.title !== n.title || o.archived !== n.archived; })) { notesSent = ns; msg.notes = ns; }
    clearTimeout(idle); idle = setTimeout(() => drop('not used for a while'), idleMs); if (idle.unref) idle.unref();
    msg.id = ++seq;
    return new Promise((resolve, reject) => { waiting.set(msg.id, { resolve, reject }); w.ref(); w.postMessage(msg); });
  }

  // { results, total, sessions, notes, reading: { done, total } | null }; each result has its conversation in `src`
  async function run(q, { filter = 'all', limit = 100 } = {}) {
    const list = sources();
    const r = await ask({ type: 'query', q: String(q || '').slice(0, 500), filter, limit: Math.max(1, Math.min(1000, limit | 0)), sources: list });
    const by = new Map(list.map((s) => [s.key, s]));
    for (const x of r.results) if (x.kind === 'session') x.src = publicSource(by.get(x.key));
    return r;
  }
  async function page(key, i, dir = 'at') {
    const list = sources(), s = list.find((x) => x.key === key);
    if (!s) return null;
    const r = await ask({ type: 'page', key, i, dir, sources: list });
    return r && { ...r, src: publicSource(s) };
  }
  // what the window needs to show and open it: no file path
  const publicSource = (s) => s && { key: s.key, name: s.name, kind: s.kind, tabId: s.tabId || null, role: s.role, at: s.at || null };
  return { run, page, stats: () => ask({ type: 'stats', sources: sources() }), stop: () => drop('asked to'), running: () => !!w };
}

module.exports = { createSearch, sourcesOf, rememberPast };
