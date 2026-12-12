// npm run dev:hidden -- [--data <dir>] [--cheap-lead] [--claude-dir <dir>] [--env NAME=value ...] [--no-ci]
// Starts a hidden HQ_DEV instance of this checkout, safely:
// - runs npm ci when node_modules is missing or older than package-lock.json (a new worktree or copy);
// - checks that Electron's binary exists (else runs its installer) and that @lydell/node-pty resolves: a failed start
//   shows an error dialog on the manager's screen even with the window hidden;
// - its own data folder (never the installed app's), and none of the Claude shell's variables (NO_COLOR, CLAUDECODE...);
// - hidden only: HQ_DEV_SHOW is refused (it shows a window on the manager's screen).
// Drive it with scripts/dev-cmd.js; stop it with `npm run dev:cmd -- stop`.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const D = require('./dev-lib');

async function main() {
  const argv = process.argv.slice(2);
  const dir = D.dataDir(argv);
  if (process.env.HQ_DEV_SHOW || argv.some((a) => /^HQ_DEV_SHOW=/.test(a))) throw new Error('HQ_DEV_SHOW is not allowed: test hidden (CLAUDE.md "Testing without the foreground").');
  const repo = D.REPO;
  const nm = path.join(repo, 'node_modules');
  const lock = path.join(repo, 'package-lock.json');
  const stamp = path.join(nm, '.package-lock.json');
  // stale = a package in package-lock.json that node_modules does not have at that version (a version bump of the app
  // itself changes the lock file's date but no package, so dates are not compared)
  const pkgs = (f) => { try { const p = JSON.parse(fs.readFileSync(f, 'utf8')).packages || {}; delete p['']; return p; } catch { return null; } };
  const want = pkgs(lock), have = pkgs(stamp);
  const stale = !have || Object.entries(want || {}).some(([k, v]) => !v.optional && (!have[k] || have[k].version !== v.version));
  if (stale && !argv.includes('--no-ci')) {
    console.log('node_modules missing or older than package-lock.json: npm ci ...');
    const r = spawnSync('npm', ['ci'], { cwd: repo, stdio: 'inherit', shell: true, env: D.cleanEnv() });
    if (r.status !== 0) throw new Error('npm ci failed');
  }
  const exe = path.join(nm, 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(exe)) {
    console.log('electron.exe missing: running its installer ...');
    spawnSync(process.execPath, [path.join(nm, 'electron', 'install.js')], { cwd: repo, stdio: 'inherit' });
    if (!fs.existsSync(exe)) throw new Error('electron.exe still missing: ' + exe);
  }
  try { require.resolve('@lydell/node-pty', { paths: [repo] }); } catch { throw new Error('@lydell/node-pty does not resolve from ' + repo + ' (run npm ci there; NODE_PATH does not reach Electron)'); }

  fs.mkdirSync(dir, { recursive: true });
  const old = D.readPid(dir);
  if (D.pidAlive(old)) { console.log(`already running: pid ${old}, data ${dir}`); return; }

  const env = D.cleanEnv();
  env.HQ_DEV = '1';
  env.HQ_DATA_DIR = dir;
  if (argv.includes('--cheap-lead')) env.HQ_DEV_LEAD_CHEAP = '1';
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--env') {
    const [k, ...v] = String(argv[++i] || '').split('=');
    if (!/^HQ_DEV_[A-Z_]+$/.test(k) || k === 'HQ_DEV_SHOW') throw new Error('--env takes HQ_DEV_* knobs only (not HQ_DEV_SHOW): ' + k);
    env[k] = v.join('=');
  }
  // --claude-dir <dir>: read conversations from <dir>/projects instead of ~/.claude (copies, for search tests). Claude
  // is not logged in there, so use it only with tabs whose folder does not exist (no claude starts).
  const ci = argv.indexOf('--claude-dir');
  if (ci >= 0) env.CLAUDE_CONFIG_DIR = path.resolve(argv[ci + 1]);
  const t0 = Date.now();
  const out = fs.openSync(path.join(dir, 'out.log'), 'w');
  const child = spawn(exe, ['.'], { cwd: repo, env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref();
  fs.writeFileSync(path.join(dir, 'dev-pid.txt'), String(child.pid));
  for (let i = 0; i < 80; i++) {
    await D.sleep(250);
    const lines = D.logSince(dir, t0);
    if (lines.some((l) => l.includes('window created dev, hidden'))) {
      console.log(`started hidden: pid ${child.pid}\ndata ${dir}\ndrive it: npm run dev:cmd -- --data "${dir.replace(/\\/g, '/')}" <command>`);
      return;
    }
    if (!D.pidAlive(child.pid)) break;
  }
  const tail = fs.readFileSync(path.join(dir, 'out.log'), 'utf8').slice(-1500);
  throw new Error('HQ did not come up (no "window created" line in hq.log). out.log ends:\n' + tail);
}
main().catch((e) => { console.error('dev:hidden: ' + e.message); process.exit(1); });
