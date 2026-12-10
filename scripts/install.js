// npm run install:hq -- [--yes] [--installer <exe>] [--dry-run]
// Installs this checkout's built installer (dist/Claude-HQ-Setup-<version>.exe, from `npm run dist`) over the running
// Claude HQ, from inside an HQ session (a Claude Code tab), the safe way:
// 1. lists the other sessions (hq list_sessions) and refuses while one is working or waiting at a prompt, unless
//    --yes: the restart pauses every tab. Idle sessions whose card still says working (waiting on a cloud or
//    on-chain run) are named so the report can list them.
// 2. calls hq announce_restart (install, version), so after the restart HQ types one note into the Team Lead naming
//    the busy workers (auto-resume, src/restart-note.js).
// 3. starts scripts/install-hq.ps1 hidden and outside the calling shell (through WMI, see startOutside), with none
//    of the Claude shell's variables (NO_COLOR, CLAUDECODE, CLAUDE_CODE_ENTRYPOINT...): it closes HQ, runs the installer silently into the installed folder,
//    relaunches HQ (--background) and then checks hq.log: grey text drawn ("colours:" line) and the auto-resume
//    outcome. Its log: %TEMP%\claude-hq-install.log (path printed below).
// The session that runs this is restarted too: read the log when it comes back.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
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

  if (argv.includes('--dry-run')) {
    // the risky part, tried for real: a harmless process started outside this shell must outlive it
    const pid = startOutside(['powershell.exe', '-NoProfile', '-WindowStyle', 'Hidden', '-Command', 'Start-Sleep -Seconds 20']);
    return console.log(`dry run: would announce and install ${version} from ${installer}. Test process started outside this shell: pid ${pid} (sleeps 20 s; check it outlives this command)`);
  }
  console.log(await hqTool('announce_restart', { reason: 'install', version }));

  const log = path.join(os.tmpdir(), 'claude-hq-install.log');
  try { fs.unlinkSync(log); } catch {}
  const pid = startOutside(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', path.join(__dirname, 'install-hq.ps1'), '-Version', version, '-Installer', installer, '-Log', log]);
  // proof it runs on its own: alive, and its log started, a few seconds after this script's own shell could be gone
  await new Promise((r) => setTimeout(r, 4000));
  if (!D.pidAlive(pid) || !fs.existsSync(log)) throw new Error(`the installer process (pid ${pid}) is not running or wrote no log: nothing was installed. The restart marker expires by itself in 10 minutes.`);
  console.log(`installing ${version} in about 30 s (HQ closes and comes back). Installer pid ${pid}, log: ${log}`);
}

// Start a command OUTSIDE the calling shell's process tree and job: through WMI (Win32_Process.Create), so the
// WMI service is its parent. A child spawned normally, even detached, belongs to the shell's job, and Claude Code's
// Bash tool ends the whole job when the command returns (the first real install with this script, of 0.12.4, died that way). A WMI process
// (hidden: ShowWindow 0, nothing flashes on the manager's screen) also starts with the user's own environment, not this shell's (no NO_COLOR, CLAUDECODE...).
function startOutside(argv) {
  const q = (a) => (/[\s"]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a);
  const cmdline = argv.map(q).join(' ');
  const ps = `$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }; $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:HQ_CMDLINE; ProcessStartupInformation = $si }; "$($r.ReturnValue) $($r.ProcessId)"`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true, env: { ...D.cleanEnv(), HQ_CMDLINE: cmdline } }).trim();
  const [rv, pid] = out.split(/\s+/).map(Number);
  if (rv !== 0 || !pid) throw new Error('Win32_Process.Create failed: ' + out);
  return pid;
}
main().catch((e) => { console.error('install:hq: ' + e.message); process.exit(1); });
