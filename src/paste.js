// Timing of every Ctrl+V / Shift+Insert into a text box (the Ask box, feedback, Playbook…) and of every Ctrl+V in a
// Claude terminal (`term paste …`, since 0.6.1), written to hq.log as one line per paste, so a slow paste on the
// manager's PC can be read afterwards. No image data and no clipboard text is ever logged: only times (ms after the keydown), format names, byte counts and the clipboard owner's process name.
//
// The steps, all in ms after the browser got the keydown:
//   seen      the renderer's keydown handler ran
//   sent      the renderer asked main what kind of thing is on the clipboard
//   got       main received that request
//   has(...)  each format check main made, with its own duration
//   answered  main sent the answer
//   inbox     the path was typed into the box (images) / the normal paste was requested (text)
//   frame     the next animation frame after that (the path is on screen by then)
//   save      the background save of the image started / finished (bytes, how)
//   stalls    the longest gap in main's and in the renderer's event loop during the 1.5 s after the keydown
//   owner     the process that owns the clipboard (e.g. SnippingTool, ScreenClippingHost) and every format it lists
const { performance } = require('perf_hooks');

const epoch = () => performance.timeOrigin + performance.now();
const r1 = (x) => (x == null || !Number.isFinite(x) ? '?' : Math.round(x * 10) / 10);

function createPasteTrace(log) {
  const runs = new Map(); // id -> trace
  function start(info) {
    if (!info || typeof info.id !== 'string' || !/^[0-9a-f]{4,16}$/.test(info.id) || !Number.isFinite(info.t0)) return null;
    if (runs.has(info.id)) return runs.get(info.id);
    const t = { id: info.id, t0: info.t0, got: epoch() - info.t0, checks: [], marks: {}, parts: new Set(), mainGap: 0, term: !!info.term };
    runs.set(t.id, t);
    // main's own event-loop lag while the paste goes on (a blocked main thread also holds up input to the page)
    let last = epoch();
    const iv = setInterval(() => { const n = epoch(); t.mainGap = Math.max(t.mainGap, n - last - 10); last = n; }, 10);
    setTimeout(() => clearInterval(iv), 1500);
    setTimeout(() => write(t, 'timed out'), t.term ? 40000 : 20000); // whatever arrived by then
    return t;
  }
  const get = (id) => runs.get(id) || null;
  const since = (t) => epoch() - t.t0;
  // a check main made: has('text/plain') etc., with its own duration
  async function check(t, label, fn) {
    const a = epoch();
    let v;
    try { v = await fn(); } catch (e) { v = 'error ' + e.message; }
    if (t) t.checks.push(`${label}=${v === true ? 'yes' : v === false ? 'no' : v} ${r1(epoch() - a)} ms`);
    return v;
  }
  // parts: 'renderer' (marks from the page), 'save' (the background save), 'owner' (owner and formats); the line is
  // written once every expected part is in
  // A terminal paste (t.term) of an image also waits for 'claude' (Claude Code showed the new [Image #N], or 15 s
  // passed); 'save' only when HQ saved the image itself (how 'path', or a failed save before falling back to Alt+V).
  function need(t) {
    if (t.kind !== 'image') return ['renderer'];
    if (!t.term) return ['renderer', 'save', 'owner'];
    return (t.marks.how === 'altv' ? ['renderer', 'claude', 'owner'] : ['renderer', 'save', 'claude', 'owner']);
  }
  function part(t, name, data) {
    if (!t) return;
    Object.assign(t.marks, data || {});
    if (t.marks.kind) t.kind = t.marks.kind; // a terminal paste's own verdict (e.g. 'other' then an image after all)
    t.parts.add(name);
    if (need(t).every((p) => t.parts.has(p))) write(t);
  }
  function write(t, why) {
    if (t.written) return; t.written = true;
    runs.delete(t.id);
    if (t.term) return writeTerm(t, why);
    const m = t.marks;
    const seg = [
      `paste ${t.id} ${t.kind || '?'}${why ? ' (' + why + ')' : ''}:`,
      `seen ${r1(m.seen)}`, `sent ${r1(m.sent)}`, `main got ${r1(t.got)}`,
      t.checks.length ? `[${t.checks.join(', ')}]` : '',
      `answered ${r1(t.answered)}`, `renderer got answer ${r1(m.answer)}`,
      `${t.kind === 'image' ? 'path in box' : t.kind === 'recording' ? 'recording path asked for' : 'normal paste asked'} ${r1(m.inbox)}`, `next frame ${r1(m.frame)}`,
      t.kind === 'image' ? `save ${r1(m.saveStart)} -> ${r1(m.saveEnd)} (${m.saveHow || '?'}${m.bytes != null ? ', ' + m.bytes + ' bytes' : ''}${m.saveError ? ', error: ' + m.saveError : ''})` : '',
      `max stall main ${r1(t.mainGap)} / renderer ${r1(m.rendererGap)}`,
      m.owner ? `owner ${m.owner}` : '', m.formats ? `formats ${m.formats}` : '',
    ].filter(Boolean);
    log(seg[0] + ' ' + seg.slice(1).join(' · ') + ' (ms after keydown)');
  }
  // Ctrl+V in a Claude terminal. how: 'path' (HQ saved the image and pasted its path, which Claude Code attaches),
  // 'altv' (Claude Code's own Alt+V: it starts PowerShell to read the clipboard), 'altv after failed save'.
  // 'Claude showed [Image #N]' is when that new tag first came through the terminal's output.
  function writeTerm(t, why) {
    const m = t.marks, img = t.kind === 'image';
    const how = { path: 'path', altv: 'Alt+V', altvFallback: 'Alt+V after the save failed' }[m.how] || '';
    const seg = [
      `term paste ${t.id} ${t.kind || '?'}${img && how ? ' (' + how + ')' : ''}${why ? ' (' + why + ')' : ''}:`,
      `seen ${r1(m.seen)}`,
      m.sent != null ? `sent ${r1(m.sent)}` : '', t.checks.length || t.answered != null ? `main got ${r1(t.got)}` : '',
      t.checks.length ? `[${t.checks.join(', ')}]` : '',
      t.answered != null ? `answered ${r1(t.answered)}` : '', m.answer != null ? `renderer got answer ${r1(m.answer)}` : '',
      m.read != null ? `text read ${r1(m.read)}` : '', m.hasImage != null ? `image check ${r1(m.hasImage)}` : '',
      m.saveStart != null ? `save ${r1(m.saveStart)} -> ${r1(m.saveEnd)} (${m.saveHow || '?'}${m.bytes != null ? ', ' + m.bytes + ' bytes' : ''}${m.saveError ? ', error: ' + m.saveError : ''})` : '',
      `${!img ? (t.kind === 'text' ? 'text pasted' : t.kind === 'file' ? 'file paths pasted' : t.kind === 'recording' ? 'recording path pasted' : 'Ctrl+V sent') : m.how === 'path' ? 'path pasted' : 'Alt+V sent'} ${r1(m.input)}`,
      img ? (m.claude != null ? `Claude showed [Image #${m.imageN}] ${r1(m.claude)} (${r1(m.claude - m.input)} after we sent it)` : 'Claude showed no new [Image #] within 15 s') : '',
      `max stall main ${r1(t.mainGap)} / renderer ${r1(m.rendererGap)}`,
      m.owner ? `owner ${m.owner}` : '', m.formats ? `formats ${m.formats}` : '',
    ].filter(Boolean);
    log(seg[0] + ' ' + seg.slice(1).join(' · ') + ' (ms after keydown)');
  }
  return { start, get, since, check, part, epoch };
}

// ---------------------------------------------------------------- the clipboard helper process
// Electron cannot say who owns the clipboard or list its formats by name, so a small PowerShell process does (Win32
// GetClipboardOwner, EnumClipboardFormats: neither makes the owner produce any data). It is started after the first
// image paste has been saved, compiles its Win32 calls once, stays for 10 idle minutes and never shows a window.
// Each request is one JSON line in, one JSON line out. It feeds the paste's log line, and it copies a key's value
// for the Keys section in a way Windows keeps out of clipboard history (Win+V) and the cloud clipboard, which
// Electron's own clipboard cannot do. Nothing it is sent is ever logged (its stderr is only counted).
const HELPER = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Node writes UTF-8: without this, Windows PowerShell 5.1 reads stdin in the console code page and a key's é, £ or €
# would reach the clipboard changed. No BOM on the way out, so the first JSON line parses.
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class HqClip {
  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern uint EnumClipboardFormats(uint f);
  [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClipboardFormatName(uint f, StringBuilder sb, int n);
  [DllImport("user32.dll")] static extern bool EmptyClipboard();
  [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint f, IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint f);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);
  static readonly Dictionary<uint, string> Std = new Dictionary<uint, string> { {1,"CF_TEXT"},{2,"CF_BITMAP"},{7,"CF_OEMTEXT"},{8,"CF_DIB"},{13,"CF_UNICODETEXT"},{15,"CF_HDROP"},{16,"CF_LOCALE"},{17,"CF_DIBV5"} };
  static string Name(uint f) { string s; if (Std.TryGetValue(f, out s)) return s; var sb = new StringBuilder(256); return GetClipboardFormatName(f, sb, 256) > 0 ? sb.ToString() : ("#" + f); }
  static bool Open() { for (int i = 0; i < 40; i++) { if (OpenClipboard(IntPtr.Zero)) return true; System.Threading.Thread.Sleep(25); } return false; }
  public static string Owner() {
    IntPtr o = GetClipboardOwner(); if (o == IntPtr.Zero) return "none";
    uint pid; GetWindowThreadProcessId(o, out pid);
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return "pid " + pid; }
  }
  // goes up on every change of the clipboard; reading it opens nothing and makes no owner produce any data
  public static uint Seq() { return GetClipboardSequenceNumber(); }
  public static string Formats() {
    if (!Open()) return "(clipboard busy)";
    var r = new List<string>();
    try { uint f = 0; while ((f = EnumClipboardFormats(f)) != 0) r.Add(Name(f)); } finally { CloseClipboard(); }
    return string.Join(", ", r);
  }
  static void Put(uint f, byte[] b) {
    IntPtr h = GlobalAlloc(0x0002, (UIntPtr)(ulong)Math.Max(b.Length, 1));
    IntPtr p = GlobalLock(h); Marshal.Copy(b, 0, p, b.Length); GlobalUnlock(h);
    SetClipboardData(f, h);
  }
  // a secret on the clipboard: text, marked so clipboard history, the cloud clipboard and clipboard monitors skip it
  public static bool SetSecret(string text) {
    if (!Open()) return false;
    try {
      EmptyClipboard();
      Put(13, Encoding.Unicode.GetBytes(text + "\0"));
      Put(RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"), new byte[4]);
      Put(RegisterClipboardFormat("CanIncludeInClipboardHistory"), new byte[4]);
      Put(RegisterClipboardFormat("CanUploadToCloudClipboard"), new byte[4]);
      return true;
    } finally { CloseClipboard(); }
  }
  // empty the clipboard only if it still holds exactly this text (the manager may have copied something else since)
  public static bool ClearIf(string text) {
    if (!Open()) return false;
    try {
      IntPtr h = GetClipboardData(13); if (h == IntPtr.Zero) return false;
      IntPtr p = GlobalLock(h); string s;
      try { s = Marshal.PtrToStringUni(p); } finally { GlobalUnlock(h); }
      if (s != text) return false;
      EmptyClipboard(); return true;
    } finally { CloseClipboard(); }
  }
}
"@
[Console]::Out.WriteLine('{"ready":true}')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $r = @{}
  try {
    $q = $line | ConvertFrom-Json
    $r.id = $q.id
    if ($q.op -eq 'secret') { $r.ok = [HqClip]::SetSecret([string]$q.text) }
    elseif ($q.op -eq 'clearIf') { $r.ok = [HqClip]::ClearIf([string]$q.text) }
    elseif ($q.op -eq 'seq') { $r.seq = [HqClip]::Seq() }
    elseif ($q.op -eq 'probe') { $r.len = ([string]$q.text).Length; $r.sha = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$q.text))).Replace('-', '').ToLower() }
    else { $r.owner = [HqClip]::Owner(); $r.formats = [HqClip]::Formats() }
  } catch { $r.error = 'failed (' + $_.Exception.GetType().Name + ')' }
  $q = $null; $line = $null
  [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress))
}
`;

// startMs: how long it may take to start (compiling its Win32 calls takes about a second); a helper that does not
// answer a request in time is stopped and a fresh one starts with the next request.
function createClipHelper(log, { startMs = 20000 } = {}) {
  const { spawn } = require('child_process');
  let proc = null, ready = null, buf = '', idle = null;
  const waiting = new Map();
  let seq = 0;
  function startHelper() {
    if (proc) return ready;
    const enc = Buffer.from(HELPER, 'utf16le').toString('base64');
    let p;
    try {
      p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-EncodedCommand', enc],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { log('clip helper could not start:', e.message); return Promise.resolve(false); }
    proc = p; buf = '';
    ready = new Promise((resolve) => {
      let started = false;
      const gone = (why) => {
        clearTimeout(startTimer);
        if (proc !== p) return;
        proc = null; buf = '';
        resolve(false);
        for (const w of waiting.values()) w({ error: 'clipboard helper ' + why });
        waiting.clear();
        try { p.kill(); } catch {}
      };
      const startTimer = setTimeout(() => { if (!started) { log('clip helper did not start within', startMs, 'ms; stopped'); gone('did not start'); } }, startMs);
      p.stdout.setEncoding('utf8');
      p.stdout.on('data', (d) => {
        if (proc !== p) return;
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          let o; try { o = JSON.parse(line); } catch { continue; }
          if (o.ready) { started = true; clearTimeout(startTimer); resolve(true); continue; }
          const w = waiting.get(String(o.id)); if (w) { waiting.delete(String(o.id)); w(o); }
        }
      });
      p.stderr.on('data', (d) => log('clip helper wrote', d.length, 'bytes to stderr (not logged: it may echo what it was sent)'));
      // a helper that died leaves its pipes broken: an error there must never reach the main process as uncaught
      p.stdin.on('error', (e) => { log('clip helper input pipe:', e.code || e.message); gone('input pipe failed'); });
      p.stdout.on('error', () => gone('output pipe failed'));
      p.stderr.on('error', () => {});
      p.on('exit', (c) => gone('exited (' + c + ')'));
      p.on('error', (e) => { log('clip helper', e.message); gone('failed: ' + e.message); });
    });
    return ready;
  }
  // a helper that stopped answering is replaced: the next request starts a fresh one
  function restart(why) {
    const p = proc; if (!p) return;
    log('clip helper', why, '- restarting it with the next request');
    proc = null; buf = '';
    for (const w of waiting.values()) w({ error: 'clipboard helper ' + why });
    waiting.clear();
    try { p.kill(); } catch {}
  }
  async function ask(q, timeoutMs = 15000) {
    clearTimeout(idle);
    const ok = await startHelper();
    if (!ok || !proc) throw new Error('the clipboard helper could not start');
    const p = proc;
    const id = String(++seq);
    const res = new Promise((resolve) => {
      waiting.set(id, resolve);
      setTimeout(() => { if (waiting.delete(id)) { resolve({ error: 'the clipboard helper did not answer' }); if (proc === p) restart('did not answer within ' + timeoutMs + ' ms'); } }, timeoutMs);
    });
    try { p.stdin.write(JSON.stringify({ ...q, id }) + '\n'); }
    catch (e) { waiting.delete(id); restart('could not be written to'); throw new Error('the clipboard helper could not be reached'); }
    const r = await res;
    clearTimeout(idle);
    idle = setTimeout(stop, 10 * 60 * 1000); // gone after 10 idle minutes; the next image paste starts it again
    if (idle.unref) idle.unref();
    return r;
  }
  function stop() { const p = proc; proc = null; if (p) { try { p.stdin.end(); } catch {} setTimeout(() => { try { p.kill(); } catch {} }, 2000); } }
  return { ask, stop, warm: startHelper };
}

module.exports = { createPasteTrace, createClipHelper };
