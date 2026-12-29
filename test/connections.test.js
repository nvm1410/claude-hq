// The lines in main.js and the page that connect the tested modules, run as they stand in the files (helpers/part-of.js):
// without them every module test still passes, and the feature is gone. Found missing by the audit of 0.23.0.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
// where src/tree-end.js looks for Claude's save, read when it is loaded
const CONFIG = process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-config-'));
const { partOf } = require('./helpers/part-of');
const { MAX_SECONDS } = require('../src/keys');
const hqCall = require('../src/hq-call');
const closeWhenDone = require('../src/close-when-done');
const { endTrees } = require('../src/tree-end');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a session\'s mcp.json tells Claude Code to wait longer for hq than the longest keys_run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-mcp-'));
  const write = partOf('main.js', 'function writeSessionFiles(', { fs, path, SESS_DIR: dir, port: 4711, SECRET: 's', tabToken: () => 'tok', advisorSetting: () => ({}), atomicWrite: (f, s) => fs.writeFileSync(f, s), ...hqCall });
  const hq = JSON.parse(fs.readFileSync(write({ id: 'aaaa0001' }).mcpPath, 'utf8')).mcpServers.hq;
  assert.strictEqual(hq.url, 'http://127.0.0.1:4711/mcp/aaaa0001');
  assert.strictEqual(hq.headers.Authorization, 'Bearer tok');
  assert.ok(hq.timeout >= (MAX_SECONDS + 30) * 1000, String(hq.timeout));
});

// a real HTTP call of keys_run through HQ's own handler and tool code
for (const tool of ['keys_run', 'keys_result']) test(`an answer counts as arrived only when it went out to a Claude that still runs, also for ${tool}`, async (t) => {
  const tab = { id: 'aaaa0001', name: 'One', cwd: 'D:\\x' }, rec = { proc: {} }, runs = [];
  const run = async (_t, a, call) => { const x = { cmd: a.command }; runs.push(x); if (call) call.onSent((here) => { x.arrived = true; x.here = here; }); await sleep(a.ms); return 'ok ' + a.command; };
  const stubs = { log: () => {}, R: () => rec, rt: new Map([[tab.id, rec]]), tabById: () => tab, authOk: () => true, SECRET: 's', push: () => {}, keys: tool === 'keys_run' ? { run } : { result: run }, isLead: () => false, prompts: {}, ...hqCall,
    readBody: (q) => new Promise((ok) => { let s = ''; q.on('data', (d) => { s += d; }); q.on('end', () => ok(s)); }) };
  stubs.callTool = partOf('main.js', 'async function callTool(', stubs);
  stubs.handleRpc = partOf('main.js', 'async function handleRpc(', stubs);
  const handler = partOf('main.js', 'const server = http.createServer(', stubs, { end: '\n})', wrap: (s) => s.slice(s.indexOf('async (req'), -1) });
  const srv = http.createServer(handler);
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const send = (command, ms, giveUp) => new Promise((ok) => {
    const q = http.request({ port: srv.address().port, host: '127.0.0.1', path: '/mcp/' + tab.id, method: 'POST' }, (r) => { let s = ''; r.on('data', (d) => { s += d; }); r.on('end', () => ok(s)); });
    q.on('error', () => ok('cut off'));
    q.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: { command, ms } } }));
    if (giveUp) setTimeout(() => q.destroy(), giveUp);
  });
  assert.match(await send('seen', 1), /ok seen/); await sleep(50);
  assert.strictEqual(runs[0].arrived, true, 'it went out: it counts');
  assert.strictEqual(runs[0].here(), true);
  assert.strictEqual(await send('esc', 250, 80), 'cut off'); await sleep(400);
  assert.strictEqual(runs[1].arrived, undefined, 'the call was cut off before the answer');
  const end = send('ended', 150); await sleep(50); rec.proc = null; await end; await sleep(50);
  assert.strictEqual(runs[2].arrived, undefined, 'its Claude had ended before the answer');
  assert.strictEqual(runs[0].here(), false);
});

test('the page is told when a command with keys starts and when it ends, and for which tab', async () => {
  const seen = [], on = [], stubs = { isLead: () => false, prompts: {}, log: () => {}, push: () => seen.push(on.length), keys: { run: async () => { on.push(1); await sleep(5); on.pop(); throw new Error('x'); } } };
  await assert.rejects(partOf('main.js', 'async function callTool(', stubs)({ id: 'a' }, 'keys_run', {}, {})); assert.deepStrictEqual(seen, [0, 0], 'the first is sent 30 ms later, once it runs');
  const no = () => ({}), none = new Proxy({}, { get: () => no }), sw = { isArmed: no }, snap = { snapshot: no };
  const st = partOf('main.js', 'function publicState(', { state: { tabs: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], board: {}, activeTabId: 'a' }, keys: { running: (id) => (id === 'b' ? [{}, {}] : []), meta: no, flagged: no }, R: no, typeLock: { isWorker: () => false }, runTag: () => '', cardView: no, CATEGORIES: [], COMPACT_EVERY: 0, promoteFile: no,
    projectList: () => [], reminders: none, remindPush: none, remindShift: 0, lessons: none, running: none, todos: none, prompting: new Map(), devPrompts: new Map(), remotes: { lead: snap, assistant: snap, workers: snap }, rcSwitch: sw, rcSwitchA: sw, rcSwitchW: sw, phoneActions: snap, phone: { link: no }, devUsage: null, usageState: null, resumeMissed: false })();
  assert.deepStrictEqual(st.tabs.map((t) => t.keysRunning), [undefined, 2]);
});

// Node sends no "finish" today for an answer whose connection was closed before; the rule must not rest on that
test('an answer whose connection was closed first does not count, even if it is reported as finished later', () => {
  const { EventEmitter } = require('node:events');
  const go = (...events) => { const res = Object.assign(new EventEmitter(), { writableFinished: false }); let n = 0; hqCall.callOf(res).onSent(() => { n++; }); for (const e of events) { if (e === 'finish') res.writableFinished = true; res.emit(e); } return n; };
  assert.deepStrictEqual([go('close', 'finish'), go('close'), go('finish', 'close')], [0, 0, 1]);
});

// "close when done" as main.js asks for it: what it sees of the tab
async function closing(o = {}) {
  const now = Date.now(), closed = [], r = { proc: {}, ready: true, live: 'waiting', restAt: now - 60_000, background: 0, screen: { settle: async () => {}, snap: () => ({}) } };
  const t = { id: 'aaaa0001', name: 'W', role: 'worker', assignedBy: 'l' };
  closeWhenDone.ask(t, { summary: 's', busy: false }, now - 60_000);
  const did = await partOf('main.js', 'async function closeIfDone(', { closeWhenDone, rt: new Map([[t.id, r]]), state: { tabs: [t], board: { [t.id]: { status: 'done', updatedAt: now } }, activeTabId: 'other', ...o.state },
    prompting: new Map(), devPrompts: new Map(), pending: () => [], atEmptyPrompt: () => true, typeLock: { isWorker: () => true, locked: () => true, holds: () => false, ...o.lock }, keys: { running: () => [], ...o.keys },
    updateContext: () => {}, closeWorker: (x) => closed.push(x.id), log: () => {}, save: () => {}, toItsLead: () => {}, ...o.main })(t, r);
  assert.strictEqual(did, closed.length > 0);
  return closed.length > 0;
}
test('"close when done" sees a prompt, the manager\'s typing, text waiting in the bar, the tab in front and a command with keys', async () => {
  assert.strictEqual(await closing(), true, 'nothing in the way: it closes');
  assert.strictEqual(await closing({ main: { prompting: new Map([['aaaa0001', {}]]) } }), false, 'at a prompt');
  assert.strictEqual(await closing({ main: { atEmptyPrompt: () => false } }), false, 'a draft in its box');
  assert.strictEqual(await closing({ main: { pending: () => ['x'] } }), false, 'a message on its way');
  assert.strictEqual(await closing({ lock: { locked: () => false } }), false, 'unlocked to type');
  assert.strictEqual(await closing({ lock: { holds: () => true } }), false, 'text kept in the bar');
  assert.strictEqual(await closing({ state: { activeTabId: 'aaaa0001' } }), false, 'in front');
  assert.strictEqual(await closing({ keys: { running: () => [{}] } }), false, 'a command with keys runs');
});

test('list_sessions says which worker closes by itself, and that its tab in front keeps it open', async () => {
  const list = (activeTabId, closeWhenDone) => partOf('main.js', 'async function callTool(', { ready: require('../src/ready'), isLead: () => true, state: { tabs: [{ id: 'a', name: 'W', cwd: 'D:\\x', closeWhenDone }], board: {}, activeTabId }, runTag: () => '', ctxLabel: () => '', liveLabel: String, liveNow: () => 'idle', skippedMark: () => '', waitingLine: () => '', recentlyClosed: () => '', prompts: {}, log: () => {} })({ id: 'l', role: 'lead' }, 'list_sessions', {});
  assert.doesNotMatch(await list('a'), /closes by itself/);
  assert.match(await list('b', { at: 1 }), /closes by itself when it has finished \(close_session\)$/);
  assert.match(await list('a', { at: 1 }), /closes by itself .*its tab is the one in front, as now$/);
});

test('Restart Claude and Close ask when that would stop work, or a command with keys still runs', async () => {
  const cutShort = partOf('renderer/app.js', 'function cutShort(', {});
  for (const [start, name] of [['async function restartTab(', 'restart'], ['async function closeTab(', 'close']]) {
    for (const [tab, asks, says] of [[{ live: 'working' }, 1, /stops that work/], [{ live: 'needs_approval' }, 1, /stops that work/], [{ live: 'starting' }, 1, /stops/], [{ live: 'waiting' }, 0],
      [{ live: 'paused' }, 0], [{ live: 'waiting', keysRunning: 1 }, 1, /^A command with keys that it started is still running\. It goes on/], [{ live: 'waiting', keysRunning: 2 }, 1, /^2 commands .* are/]]) {
      for (const answer of [1, 0]) {
        const did = [], said = [], t = { id: 'a', name: 'W', ...tab };
        await partOf('renderer/app.js', start, { S: { tabs: [t] }, cutShort, modal: async (a, b) => { said.push(b); return answer; }, hq: { restart: (id) => did.push(id), closeTab: (id) => did.push(id) }, closedTerms: new Set(), terms: new Map(), lastActive: '' })(start.includes('restart') ? t : 'a');
        assert.strictEqual(said.length, asks, name + JSON.stringify(tab));
        if (says) assert.match(said[0], says);
        assert.strictEqual(did.length, asks && answer ? 0 : 1, name + ' after answer ' + answer + JSON.stringify(tab));
      }
    }
  }
});

test('a quit waits for a save that is still going on, but not without end', { skip: process.platform !== 'win32' }, async () => {
  // a process that is still there after goneMs, while its half-written file is there for saveMs (default check: savingNow)
  const { spawn } = require('child_process');
  const go = async (saveMs, own) => {
    const p = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { stdio: 'ignore', windowsHide: true });
    const f = path.join(CONFIG, '.claude.json.tmp.' + p.pid);
    let t0 = 0; const { dead, all } = endTrees([{ pid: () => p.pid, kill: () => { t0 = Date.now(); if (saveMs && !own) { fs.writeFileSync(f, ''); setTimeout(() => fs.unlinkSync(f), saveMs); } } }], { goneMs: 100, ...own });
    await dead; const ms = Date.now() - t0; await all; p.kill();
    return ms;
  };
  const short = await go(0), some = await go(700), endless = await go(0, { saving: () => true });
  assert.ok(short < 500, 'no save: ' + short);
  assert.ok(some >= 700 && some < 1500, 'waited for the save: ' + some);
  assert.ok(endless < 4500, 'not for ever: ' + endless);
});

test('a restart of HQ drops the requests to close a worker, and the Team Lead is told behind what it was sent before', () => {
  const lead = { id: 'l', name: 'Lead' }, a = { id: 'a', name: 'Shop' }, b = { id: 'b', name: 'Map' }, c = { id: 'c', name: 'Other' };
  const go = (tabs) => { const q = ['before'], did = []; partOf('main.js', 'function dropCloseRequests(', { closeWhenDone, state: { tabs }, leadTab: () => lead, log: () => {}, R: () => ({ queue: q }), cleanCtl: (s) => s, queueChanged: (t) => did.push(t.id) })(); return { q, did }; };
  closeWhenDone.ask(a, { summary: 's' }); closeWhenDone.ask(b, { summary: 's' });
  const r = go([lead, a, b, c]);
  assert.ok(!a.closeWhenDone && !b.closeWhenDone);
  assert.deepStrictEqual([r.q[0], r.q.length, r.did], ['before', 2, ['l']]);
  assert.match(r.q[1], /restarted.*dropped: "Shop", "Map"\. They stay open/);
  assert.deepStrictEqual(go([lead, a, b, c]), { q: ['before'], did: [] }, 'nothing asked, nothing said');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.match(main, /loadQueue\(t\); \}[^\n]*\n\s*pruneQueues\(\);\s*dropCloseRequests\(\);/, 'called at the start, after the kept messages are loaded');
});
