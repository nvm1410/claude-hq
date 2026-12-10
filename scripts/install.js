// npm run install:hq -- [--yes] [--installer <exe>] [--dry-run]
// Installs this checkout's built installer (dist/Claude-HQ-Setup-<version>.exe, from `npm run dist`) over the running
// Claude HQ, from inside an HQ session (a Claude Code tab), the safe way:
// 1. lists the other sessions (hq list_sessions) and refuses while one is working or waiting at a prompt, unless
//    --yes: the restart pauses every tab. Idle sessions whose card still says working (waiting on a cloud or
//    on-chain run) are named so the report can list them.
// 2. calls hq announce_restart (install, version), so after the restart HQ types one note into the Team Lead naming
//    the busy workers (auto-resume, src/restart-note.js).
// 3. starts scripts/install-hq.ps1 detached and hidden, with none of the Claude shell's variables (NO_COLOR,
//    CLAUDECODE, CLAUDE_CODE_ENTRYPOINT...): it closes HQ, runs the installer silently into the installed folder,
//    relaunches HQ (--background) and then checks hq.log: grey text drawn ("colours:" line) and the auto-resume
//    outcome. Its log: %TEMP%\claude-hq-install.log (path printed below).
// The session that runs this is restarted too: read the log when it comes back.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const D = require('./dev-lib');

const HQ_DATA = path.join(process.env.APPDATA || '', 'Claude HQ');

async function hqTool(name, args = {}) {
  const tab = process.env.CLAUDE_HQ_TAB;
  if (!tab) throw new Error('CLAUDE_HQ_TAB is not set: run this from a Claude HQ session (its own terminal tool).');
  const cfgFile = path.join(HQ_DATA, 'sessions', tab, 'mcp.json');
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')).mcpServers.hq; } catch { throw new Error('cannot read this session\'s hq connection (' + cfgFile + ')'); }
  // the session's own connection: its URL and token are used here and never printed
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { ...cfg.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (!res.ok) throw new Error(`hq ${name}: HTTP ${res.status}`);
  const j = await res.json();
  const text = ((j.result && j.result.content) || []).map((c) => c.text).join('\n');
  if (j.error || (j.result && j.result.isError)) throw new Error(`hq ${name}: ${text || JSON.stringify(j.error)}`);
  return text;
}

// list_sessions text -> [{ name, you, live, board }]
function parseSessions(text) {
  const out = [];
  for (const block of text.split(/\n(?=- )/)) {
    const m = /^- (.+?) \[id [^\]]+\](.*)$/m.exec(block);
    if (!m) continue;
    const live = (/^\s+live: (.+?) \| board: (\w+)/m.exec(block) || []);
    out.push({ name: m[1], you: m[2].includes('(you)'), lead: m[2].includes('(team lead)'), live: live[1] || '', board: live[2] || '' });
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const version = require(path.join(D.REPO, 'package.json')).version;
  const ii = argv.indexOf('--installer');
  const installer = path.resolve(ii >= 0 ? argv[ii + 1] : path.join(D.REPO, 'dist', `Claude-HQ-Setup-${version}.exe`));
  if (!fs.existsSync(installer)) throw new Error('no installer at ' + installer + ' (run npm run dist first)');

  const sessions = parseSessions(await hqTool('list_sessions'));
  const others = sessions.filter((s) => !s.you);
  const active = others.filter((s) => /^(working|starting|waiting for the manager)/.test(s.live));
  const waitingOn = others.filter((s) => !s.lead && !active.includes(s) && ['working', 'blocked'].includes(s.board));
  for (const s of active) console.log(`busy now: ${s.name} (${s.live})`);
  for (const s of waitingOn) console.log(`idle, but its card says ${s.board}: ${s.name} (list it in your report)`);
  if (active.length && !argv.includes('--yes')) throw new Error(`${active.length} session(s) are busy; wait for them, or pass --yes if the Team Lead said to install anyway.`);

  if (argv.includes('--dry-run')) return console.log(`dry run: would announce and install ${version} from ${installer}`);
  console.log(await hqTool('announce_restart', { reason: 'install', version }));

  const log = path.join(os.tmpdir(), 'claude-hq-install.log');
  const ps1 = path.join(__dirname, 'install-hq.ps1');
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1,
    '-Version', version, '-Installer', installer, '-Log', log],
  { env: D.cleanEnv(), detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  console.log(`installing ${version} in about 30 s (HQ closes and comes back). Log: ${log}`);
}
main().catch((e) => { console.error('install:hq: ' + e.message); process.exit(1); });
