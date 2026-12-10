// Shared by scripts/dev-hidden.js and scripts/dev-cmd.js: where a hidden HQ_DEV instance keeps its data, and the
// environment it is started with. See CLAUDE.md "Hidden dev instance".
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

// --data <dir> (forward or back slashes), else HQ_DATA_DIR, else a folder in TEMP named after this checkout, so two
// worktrees never share one
function dataDir(argv) {
  const i = argv.indexOf('--data');
  const d = i >= 0 ? argv[i + 1] : process.env.HQ_DATA_DIR || path.join(os.tmpdir(), 'hq-dev-' + path.basename(REPO));
  const abs = path.resolve(String(d).replace(/\//g, path.sep));
  const real = path.join(process.env.APPDATA || '', 'Claude HQ');
  if (abs.toLowerCase() === path.resolve(real).toLowerCase()) throw new Error('That is the installed app\'s data folder: a dev instance must never use it.');
  return abs;
}

// Variables a Claude Code shell sets for the commands it runs: none may reach a dev HQ (they would reach every tab
// it starts: NO_COLOR alone makes Claude draw without colour or grey text)
const SHELL_VARS = ['NO_COLOR', 'FORCE_COLOR', 'AI_AGENT', 'PYTHONIOENCODING', 'GIT_EDITOR', 'GIT_ASKPASS', 'GIT_TERMINAL_PROMPT',
  'GCM_INTERACTIVE', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_SYSTEM', 'COREPACK_ENABLE_AUTO_PIN', 'TMPDIR', 'TMPPREFIX',
  'TRACEPARENT', 'BUN_OPTIONS', 'ELECTRON_RUN_AS_NODE'];
function cleanEnv(base = process.env) {
  const env = { ...base };
  for (const k of Object.keys(env)) if (/^CLAUDE/i.test(k) || SHELL_VARS.includes(k.toUpperCase())) delete env[k];
  return env;
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function readPid(dir) { try { return Number(fs.readFileSync(path.join(dir, 'dev-pid.txt'), 'utf8')) || 0; } catch { return 0; } }

// hq.log lines written at or after `since` (ms)
function logSince(dir, since) {
  let text = '';
  try { text = fs.readFileSync(path.join(dir, 'hq.log'), 'utf8'); } catch { return []; }
  const iso = new Date(since).toISOString();
  return text.split('\n').filter((l) => l.length > 24 && l.slice(0, 24) >= iso);
}

// claude.exe processes started by this dev instance: their command line names its data folder (--mcp-config)
function devClaudes(dir) {
  const ps = `Get-CimInstance Win32_Process -Filter "Name='claude.exe' or Name='electron.exe'" | ForEach-Object { "$($_.ProcessId)\`t$($_.Name)\`t$($_.CommandLine)" }`;
  let out = '';
  try { out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }); } catch { return []; }
  const needle = dir.toLowerCase();
  return out.split(/\r?\n/).map((l) => l.split('\t')).filter((p) => p.length >= 3 && p[1] === 'claude.exe' &&
    p[2].toLowerCase().replace(/\//g, '\\').includes(needle)).map((p) => Number(p[0]));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
module.exports = { REPO, dataDir, cleanEnv, pidAlive, readPid, logSince, devClaudes, sleep, SHELL_VARS };
