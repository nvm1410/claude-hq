// Ends a terminal together with everything its Claude session started (plugin and tool servers: cmd > npx > cmd > node).
//
// Ending only the terminal is not enough: Claude may not get to end its own servers, and one
// that does not stop when its input closes stays for good. firebase-tools' does not, and then grows by a gigabyte a
// minute (measured 13 Dec 2026, up to 5.4 GB). It depends on timing, so a check that finds none left proves little.
//
// Who belongs to a session: at the time of the scan, the processes below its Claude through LIVING parents, and what
// those start afterwards. A program started on its own (its starter is gone: dev:hidden, the install script, a browser)
// is not touched. Windows soon gives a process number to another program, so a number alone proves nothing: the helper
// opens a handle on each process it finds (Windows can't reuse the number while it is open), compares the start time, and
// ends it through that handle. A root counts only if HQ itself started it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { waitGone } = require('./closing');

// Closes the terminal and lets Claude end by itself: it saves ~/.claude.json on its way out. node-pty's own kill() closes
// the terminal and then kills everything in it some 0.05 to 0.4 s later, in the middle of that save, which left
// .claude.json.tmp.<number> files behind (10 of the 11 of 20 to 22 Dec 2026 lie within 0.3 s of a session HQ ended). The list
// it kills by comes from _getConsoleProcessList: an empty one leaves only the closing. What has not ended after GONE_MS
// is ended by the helper below.
function closeTerminal(p) {
  if (p._agent && typeof p._agent._getConsoleProcessList === 'function') p._agent._getConsoleProcessList = () => Promise.resolve([]);
  p.kill();
}
// is some Claude writing that file right now? By the names only; an old leftover does not count
const CONFIG = process.env.CLAUDE_CONFIG_DIR || os.homedir();
function savingNow(dir = CONFIG, now = Date.now()) {
  try { return fs.readdirSync(dir).some((f) => /^\.claude\.json\.tmp\./.test(f) && now - fs.statSync(path.join(dir, f)).mtimeMs < 3000); } catch { return false; }
}
const GONE_MS = 2500; // Claude needs 0.5 to 2 s; now and then it hangs after its save

// stdin: one line ("go", or the end of HQ) once the sessions were ended. stdout: {ready, n}, then {done, ended, left}.
const HELPER = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$hq = [int]$env:HQ_TREE_PARENT; $roots = @($env:HQ_TREE_ROOTS -split ',' | ForEach-Object { [int]$_ })
$held = @{}
function Add-Held($row) {
  $k = [int]$row.ProcessId
  if ($held.ContainsKey($k)) { return $false }
  try { $p = [Diagnostics.Process]::GetProcessById($k); $null = $p.Handle; $at = $p.StartTime } catch { return $false }
  if ([Math]::Abs(($at - $row.CreationDate).TotalMilliseconds) -gt 5) { $p.Dispose(); return $false }
  $held[$k] = @{ p = $p; at = $at; name = $row.Name }; return $true
}
function Update-Tree([bool]$first) {
  $rows = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CreationDate)
  if ($first) { foreach ($r in $rows) { if ($roots -contains [int]$r.ProcessId -and [int]$r.ParentProcessId -eq $hq) { $null = Add-Held $r } } }
  do { $n = 0; foreach ($r in $rows) { $q = $held[[int]$r.ParentProcessId]; if ($q -and $r.CreationDate -ge $q.at -and (Add-Held $r)) { $n++ } } } while ($n)
  return $rows.Count
}
$in = New-Object IO.StreamReader ([Console]::OpenStandardInput())
$go = $in.ReadLineAsync()
$seen = Update-Tree $true
[Console]::Out.WriteLine((@{ ready = $true; n = $held.Count; seen = $seen } | ConvertTo-Json -Compress))
while (-not $go.IsCompleted) { $null = Update-Tree $false; $null = $go.Wait(100) }
$ended = @(); $quiet = 0; $t0 = Get-Date
while ($quiet -lt 2 -and ((Get-Date) - $t0).TotalSeconds -lt 5) {
  $null = Update-Tree $false
  $alive = @($held.Values | Where-Object { $_.name -ne 'conhost.exe' -and -not $_.p.HasExited })
  if ($alive.Count) { $quiet = 0 } else { $quiet++ }
  foreach ($x in $alive) { try { $x.p.Kill(); $ended += $x.name } catch {} }
  if ($alive.Count) { Start-Sleep -Milliseconds 50 }
}
$left = @($held.Values | Where-Object { $_.name -ne 'conhost.exe' -and -not $_.p.HasExited } | ForEach-Object { $_.name })
[Console]::Out.WriteLine((@{ done = $true; ended = @($ended); left = @($left) } | ConvertTo-Json -Compress))
`;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const after = (ms, value) => new Promise((r) => setTimeout(() => r(value), ms));

// list: [{ pid(), kill }] of terminals HQ started (node-pty knows the number only once the terminal has connected, about
// 0.1 s after its start, and gives 0 until then: pidMs is how long to wait for it). Returns { dead, all }: dead resolves once the Claudes are gone (a new one
// may start in the same tab then), all once the rest of their processes is gone too, with { ended, left } (names), or
// { error } when the helper did not work. The sessions are ended either way, after readyMs at the latest.
function endTrees(list, { log = () => {}, pidMs = 3000, readyMs = 4000, goneMs = GONE_MS, doneMs = 7000, script = HELPER, saving = savingNow } = {}) {
  if (!list.length) return { dead: Promise.resolve(), all: Promise.resolve({ ended: [], left: [] }) };
  let pids = [];
  const lines = { ready: null, done: null }, wait = {};
  const ready = new Promise((r) => { wait.ready = r; }), done = new Promise((r) => { wait.done = r; });
  let p = null, error = null;
  const fail = (why) => { error = error || why; wait.ready(null); wait.done(null); };
  const startHelper = () => { try {
    p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, HQ_TREE_PARENT: String(process.pid), HQ_TREE_ROOTS: pids.join(',') } });
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let o; try { o = JSON.parse(line); } catch { continue; }
        if (o.ready) { lines.ready = o; wait.ready(o); } else if (o.done) { lines.done = o; wait.done(o); }
      }
    });
    p.stdin.on('error', () => {}); p.stdout.on('error', () => {});
    p.on('error', (e) => fail(e.code || e.message));
    p.on('exit', (c) => { if (!lines.done) setTimeout(() => fail('exited (' + c + ')'), 50); });
  } catch (e) { fail(e.code || e.message); } };
  const dead = (async () => {
    for (const t0 = Date.now(); list.some((x) => !(x.pid() > 0)) && Date.now() - t0 < pidMs;) await after(20);
    pids = list.map((x) => x.pid()).filter((x) => x > 0);
    if (pids.length) startHelper(); else fail('no process number');
    if (!await Promise.race([ready, after(readyMs, null)])) log('end tree: the helper gave no list', error || `within ${readyMs} ms`);
    for (const x of list) { try { x.kill(); } catch {} }
    await waitGone(pids, { maxMs: goneMs });
    for (const t0 = Date.now(); Date.now() - t0 < 3000 && pids.some(alive) && saving();) await after(50); // not in the middle of a save
  })();
  const all = dead.then(async () => {
    try { p.stdin.write('go\n'); } catch {}
    const o = await Promise.race([done, after(doneMs, null)]);
    const n = lines.ready ? lines.ready.n : 0;
    if (!o) { try { p.kill(); } catch {} log('end tree: not finished:', error || `nothing within ${doneMs} ms`); return { error: error || 'no answer' }; }
    log('end tree:', list.length, 'sessions,', n, 'processes;', o.ended.length, 'had to be ended' + (o.left.length ? '; STILL THERE: ' + o.left.join(', ') : ''));
    return { ended: o.ended, left: o.left };
  });
  return { dead, all };
}

module.exports = { endTrees, closeTerminal, savingNow, GONE_MS };
