// Tests for src/tree-end.js with real processes. Run: node --test
// "Claude" here is a node process that starts a server the way npx does (a starter that ends when its input closes, and
// a server that never does). Bystanders: a program whose starter is gone, a process of the test itself, and a stranger
// given as a root although someone else started it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { endTrees } = require('../src/tree-end');

const win = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(f, ms = 15000) { for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) if (f()) return true; return false; }

const ACTOR = String.raw`
const { spawn } = require('child_process'), fs = require('fs'), path = require('path');
const [role, dir] = process.argv.slice(2);
fs.writeFileSync(path.join(dir, role + '.pid'), String(process.pid));
const start = (r, o) => spawn(process.execPath, [__filename, r, dir], { windowsHide: true, stdio: 'ignore', ...o });
const ends = () => { process.stdin.resume(); process.stdin.on('end', () => process.exit()); };
if (role === 'claude') {
  start('starter', { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
  start('launcher', { detached: true });
  setInterval(() => { if (fs.existsSync(path.join(dir, 'late-now'))) { fs.unlinkSync(path.join(dir, 'late-now')); start('late', { stdio: ['pipe', 'ignore', 'ignore'], detached: true }); } }, 20);
} else if (role === 'late') { ends(); start('late-server', { detached: true }).unref(); }
else if (role === 'starter') { ends(); start('server', { detached: true }).unref(); }
else if (role === 'launcher') { start('app', { detached: true }).unref(); setTimeout(() => process.exit(), 300); } // a program opened on its own
setInterval(() => {}, 1000); setTimeout(() => process.exit(), 60000);
`;

async function scene(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-tree-')), actor = path.join(dir, 'actor.js');
  fs.writeFileSync(actor, ACTOR);
  const pid = (r) => { try { return Number(fs.readFileSync(path.join(dir, r + '.pid'), 'utf8')) || 0; } catch { return 0; } };
  const go = (role) => spawn(process.execPath, [actor, role, dir], { windowsHide: true, stdio: 'ignore' });
  const claude = go('claude'), own = go('own');
  t.after(() => { for (const r of ['claude', 'starter', 'server', 'late', 'late-server', 'app', 'own']) if (pid(r) && alive(pid(r))) { try { process.kill(pid(r)); } catch {} } });
  assert.ok(await until(() => pid('server') && pid('app') && pid('own') && pid('launcher') && !alive(pid('launcher'))), 'the scene is set');
  return { dir, pid, claude, own };
}

test('ending a session ends every process it started, and nothing else', { skip: !win }, async (t) => {
  const s = await scene(t), log = [];
  const t0 = Date.now(); // its number is known only a moment later, as with a real terminal
  const { dead, all } = endTrees([{ pid: () => (Date.now() - t0 > 300 ? s.claude.pid : 0), kill: () => {
    fs.writeFileSync(path.join(s.dir, 'late-now'), ''); // and one that starts while the session is being ended
    setTimeout(() => s.claude.kill(), 1500);
  } }], { log: (...a) => log.push(a.join(' ')) });
  await dead;
  assert.ok(!alive(s.claude.pid), 'its Claude is gone first');
  const r = await all;
  assert.deepStrictEqual(r.left, []);
  assert.ok(s.pid('late-server'), 'the late one did start');
  for (const x of ['starter', 'server', 'late', 'late-server']) assert.ok(!alive(s.pid(x)), x + ' is gone');
  assert.ok(alive(s.pid('app')), 'a program opened on its own stays');
  assert.ok(alive(s.pid('own')), 'another process of HQ stays');
  assert.match(log.join('\n'), /end tree: 1 sessions, \d+ processes; \d+ had to be ended$/);
});

test('without it the server stays (so the check above can fail)', { skip: !win }, async (t) => {
  const s = await scene(t);
  s.claude.kill(); await sleep(2500);
  assert.ok(alive(s.pid('server')));
});

test('a process HQ did not start is never ended, whatever number it is given', { skip: !win }, async (t) => {
  const s = await scene(t);
  const r = await endTrees([{ pid: () => s.pid('server'), kill: () => {} }], { goneMs: 200 }).all;
  assert.deepStrictEqual(r, { ended: [], left: [] });
  assert.ok(alive(s.pid('server')));
});

test('the sessions are ended also when the helper does not answer', { skip: !win }, async (t) => {
  for (const o of [{ script: 'Start-Sleep 30' }, { script: 'exit 3' }, { pidMs: 100, noPid: true }]) {
    const s = await scene(t), t0 = Date.now();
    const { all } = endTrees([{ pid: () => (o.noPid ? 0 : s.claude.pid), kill: () => s.claude.kill() }], { readyMs: 800, doneMs: 300, ...o });
    const r = await Promise.race([all, sleep(8000)]);
    assert.ok(r && r.error, JSON.stringify(o)); assert.ok(Date.now() - t0 < 5000);
    assert.ok(await until(() => !alive(s.claude.pid), 1000), 'its Claude is gone ' + JSON.stringify(o));
  }
});
