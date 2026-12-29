// Keys: the manager's secrets (API keys, RPC URLs, tokens) as an env-style key-value store.
// Values are encrypted at rest with Electron's safeStorage (DPAPI on Windows, tied to this Windows user) and are
// never written anywhere in plain text: not in this file, hq.log, state.json, the board or the renderer's state.
// Sessions see key NAMES only (keys_list) and USE values through keys_run: main runs the command with the chosen keys
// as environment variables and returns its output with every occurrence of every injected value (also URL-encoded,
// base64, hex, JSON-escaped, or wrapped over a line break) replaced by [KEY:NAME].
// Honest limits: this prevents accidental exposure (a stack trace printing an RPC URL, a debug print). It is not a
// sandbox: a command written to leak a value on purpose (reverse it, encrypt it, send it somewhere) can. And DPAPI
// protects the file against copies of the disk or backups, not against a program running as the same Windows user.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { atomicWrite } = require('./fsutil');
const { createKeyRuns } = require('./key-runs');

const NAME_RX = /^[A-Z][A-Z0-9_]{1,63}$/;
// names Windows or the tools themselves rely on: a key may not replace them
const RESERVED = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'COMSPEC', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE',
  'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'PROGRAMDATA', 'PROGRAMFILES', 'USERNAME', 'USERDOMAIN',
  'PSMODULEPATH', 'NODE_OPTIONS', 'SHELL', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS', 'PUBLIC', 'CLAUDE_HQ_TAB']);
const MIN_VALUE = 6;       // shorter values would be hidden all over ordinary output, and are not real secrets
const MAX_VALUE = 32768;
const USAGE_CAP = 60;      // usage entries kept per key
const RAW_HALF = 2 << 20;  // output kept: the first 2 MB and the last 2 MB
const OUT_MAX = 30000;     // characters returned to the session
const MAX_SECONDS = 600;   // the longest a command may take; the hq server's own time limit is longer (src/hq-call.js)
const clean = (v, max = 600) => String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max);
const low = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();
// `child` is `parent` or inside it (resolved, case-insensitive, on a separator boundary: D:\Code\foo is not in D:\Code\fo)
function inside(child, parent) {
  const c = low(child), p = low(parent);
  return c === p || c.startsWith(p.endsWith('\\') ? p : p + '\\');
}

// ---------------------------------------------------------------- redaction
// every form a value might take in output; base64 at all three byte alignments, so a value inside a longer encoded
// string ("Basic base64(user:token)") is found too, without the edge characters that depend on its neighbours
// For a URL-shaped value (an RPC URL with its API key in the path or the query, a database URL with a password), the
// parts that are secret on their own: an error message often prints just one of them. The password, path segments
// of 16+ characters and query values of 8+ characters (shorter ones, like ?chain=base, would hide ordinary words).
function urlParts(value) {
  let u;
  try { u = new URL(String(value).trim()); } catch { return []; }
  if (!u.host || !/^[a-z][a-z0-9+.-]*:$/i.test(u.protocol)) return [];
  const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
  const out = [];
  if (u.password && dec(u.password).length >= MIN_VALUE) out.push(u.password, dec(u.password));
  // a token as the user part (https://<token>@github.com/...): git prints it alone ("auth failed for user ...")
  if (u.username && dec(u.username).length >= 16) out.push(u.username, dec(u.username));
  for (const seg of u.pathname.split('/')) if (dec(seg).length >= 16) out.push(seg, dec(seg));
  for (const kv of u.search.replace(/^\?/, '').split('&')) {
    const v = kv.split('=').slice(1).join('=');
    if (dec(v.replace(/\+/g, ' ')).length >= 8) out.push(v, dec(v.replace(/\+/g, ' ')));
  }
  return [...new Set(out)].filter((x) => x && x !== value);
}
function variants(value) {
  value = String(value).replace(/\r\n/g, '\n');
  const out = new Map(); // text -> { ci: case-insensitive?, pre / post: base64 characters that mix value bits with others }
  const add = (s, ci, pre = 0, post = 0) => { if (s && s.length >= 4 && !out.has(s)) out.set(s, { ci: !!ci, pre, post }); };
  add(value);
  // keys saved before values were trimmed (0.11.0) may carry spaces or a line break around them
  if (value.trim() !== value) add(value.trim());
  for (const part of urlParts(value.trim())) { add(part); add(encodeURIComponent(part), true); }
  const uc = encodeURIComponent(value); add(uc, true); add(uc.replace(/%20/g, '+'), true); add(encodeURI(value), true);
  add(JSON.stringify(value).slice(1, -1));
  add(value.replace(/\\/g, '\\\\'));
  const buf = Buffer.from(value, 'utf8');
  add(buf.toString('hex'), true);
  for (let k = 0; k < 3; k++) {
    const b64 = Buffer.concat([Buffer.alloc(k), buf]).toString('base64');
    const core = b64.slice(Math.ceil((8 * k) / 6), Math.floor((8 * (k + buf.length)) / 6));
    // the character before the core (when shifted) and the one after it still carry a few bits of the value
    const pre = k ? 1 : 0, post = (8 * (k + buf.length)) % 6 ? 1 : 0;
    if (core.length >= 6) { add(core, false, pre, post); add(core.replace(/\+/g, '-').replace(/\//g, '_'), false, pre, post); }
  }
  return [...out].map(([s, o]) => ({ s, ...o })).sort((a, b) => b.s.length - a.s.length);
}
const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// a variant may be wrapped over a line break anywhere (base64 at 76 columns, a terminal-width print)
function rx(v) {
  const chars = [...v.s];
  const body = chars.length <= 1024 ? chars.map(esc).join('(?:\\r?\\n)?') : esc(v.s);
  // base64: also hide the edge characters and padding that hold the value's first / last bits
  const B = '[A-Za-z0-9+/_-]';
  return new RegExp((v.pre ? B + '?' : '') + body + (v.post ? B + '?={0,2}' : ''), 'g' + (v.ci ? 'i' : ''));
}
// What a command printed, as text: UTF-16 (PowerShell's Out-File, some Windows tools) is decoded as such; anything
// else as UTF-8. NUL characters are dropped and CRLF becomes LF before redaction, so a value printed as UTF-16 next
// to UTF-8 output (stdout and stderr share one buffer), or a multi-line value printed with CRLF, is still found.
function decodeOutput(buf) {
  if (!buf || !buf.length) return '';
  let text;
  const bom16 = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe;
  if (bom16) text = buf.subarray(2).toString('utf16le');
  else {
    const n = Math.min(buf.length, 4096) & ~1;
    let zOdd = 0, zEven = 0;
    for (let i = 0; i < n; i += 2) { if (buf[i] === 0) zEven++; if (buf[i + 1] === 0) zOdd++; }
    const half = n / 2;
    text = half >= 4 && zOdd / half > 0.4 && zEven / half < 0.05 ? buf.toString('utf16le') : buf.toString('utf8');
  }
  return text.replace(/\u0000/g, '').replace(/\r\n/g, '\n');
}
// How much of the start of a web address says nothing about it: "https://". At a cut that much is not hidden (partAt), or
// the last word of "Fetching https" would go.
function openStart(value, s) {
  const m = /^([a-z][a-z0-9+.-]*):\/\//i.exec(String(value).trim());
  const sep = m && ['://', '%3a%2f%2f'].find((x) => s.toLowerCase().startsWith(m[1].toLowerCase() + x));
  return sep ? m[1].length + sep.length : 0;
}
function makeRedactor(secrets) { // secrets: [{ name, value }]
  const list = secrets.map(({ name, value }) => ({ name, vs: variants(value).map((v) => ({ ...v, re: rx(v), open: openStart(value, v.s) })) }));
  // replace every occurrence; returns { text, hidden }
  // cuts: places where a stopped command's output breaks off; the first part of a value right before one is hidden too
  function redact(text, cuts = []) {
    if (!text) return { text: text || '', hidden: 0 };
    const spans = [];
    for (const k of list) for (const v of k.vs) {
      v.re.lastIndex = 0; let m;
      while ((m = v.re.exec(text))) { spans.push([m.index, m.index + m[0].length, k.name]); if (!m[0].length) v.re.lastIndex++; }
    }
    for (const c of cuts) {
      if (spans.some((s) => s[0] < c && c <= s[1])) continue; // a whole value goes on (or ends) there
      const end = text.slice(0, c).replace(/\uFFFD+$/, ''), p = partAt(end, true); // it can break off inside a character
      if (p) spans.push([end.length - p.len, c, p.name + '?']);
    }
    if (!spans.length) return { text, hidden: 0 };
    spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    let out = '', at = 0, hidden = 0, cur = null;
    for (const s of spans) {
      if (cur && s[0] < cur[1]) { cur[1] = Math.max(cur[1], s[1]); continue; }
      if (cur) { out += text.slice(at, cur[0]) + `[KEY:${cur[2]}]`; at = cur[1]; hidden++; }
      cur = [...s];
    }
    out += text.slice(at, cur[0]) + `[KEY:${cur[2]}]`; at = cur[1]; hidden++;
    return { text: out + text.slice(at), hidden };
  }
  // the text was cut here: a value cut in two must not show its first (or last) characters
  function cutEdge(text, atEnd) {
    const p = partAt(text, atEnd);
    return p ? { text: atEnd ? text.slice(0, -p.len) + `[KEY:${p.name}?]` : `[KEY:${p.name}?]` + text.slice(p.len), hidden: 1 } : { text, hidden: 0 };
  }
  // the part of a value at the end (or start) of a text that was cut there: { len, name } or null, the longest of all keys
  function partAt(text, atEnd) {
    let best = null;
    for (const k of list) for (const v of k.vs) {
      const max = Math.min(v.s.length - 1, 256, text.length);
      for (let L = max; L >= 4 && L > (best ? best.len : 0) && !(atEnd && L <= v.open); L--) {
        const part = atEnd ? v.s.slice(0, L) : v.s.slice(v.s.length - L);
        const hit = v.ci ? (atEnd ? text.slice(-L).toLowerCase() === part.toLowerCase() : text.slice(0, L).toLowerCase() === part.toLowerCase())
          : (atEnd ? text.endsWith(part) : text.startsWith(part));
        if (hit) best = { len: L, name: k.name };
      }
    }
    return best;
  }
  return { redact, cutEdge };
}

// the obvious direct ways to print a value: a command that is nothing but echo / printenv / set / env (or a bare
// $NAME / %NAME% / $env:NAME) of an injected key, or a dump of the whole environment
const PRINT_RX = /^@?(echo\b|echo\.|printf\b|printenv\b|env\b|set\b|export\b|declare\b|typeset\b|write-output\b|write-host\b|write-information\b|out-host\b|\[environment\]::getenvironmentvariable|(?:gci|get-childitem|dir|ls|get-item|gi|cat|type|get-content|gc)\s+env:)/i;
const BARE_VAR_RX = /^["']?(\$\{?[A-Za-z_]\w*\}?|\$env:[A-Za-z_]\w*|%[A-Za-z_]\w*%)["']?$/i;
const DUMP_RX = /^@?(printenv|env|set|export(\s+-p)?|declare(\s+-[a-z]+)?|typeset|(gci|get-childitem|dir|ls|get-item|gi)\s+env:\\?\*?)\s*$/i;
function bareEcho(command, names) {
  const segs = String(command).split(/&&|\|\||[;&|\r\n]/).map((s) => s.trim()).filter(Boolean);
  if (!segs.length) return '';
  const refs = (s) => names.some((n) => new RegExp(`(^|[^A-Za-z0-9_])${n}([^A-Za-z0-9_]|$)`, 'i').test(s));
  const printOnly = segs.every((s) => PRINT_RX.test(s) || BARE_VAR_RX.test(s));
  if (printOnly && segs.some((s) => refs(s) || DUMP_RX.test(s))) return 'This command would only print the key\'s value, which keys_run never shows. Run the program that needs the key instead (e.g. node scripts/check.mjs), and let it read the variable itself.';
  return '';
}

function gitBash() {
  const c = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe')];
  return c.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

// Quote one argument for a Windows command line exactly as Node (libuv) does for spawn(), so Git Bash gets the command
// as one argument, the same as before the job wrapper.
function quoteArg(a) {
  a = String(a);
  if (!a.length) return '""';
  if (!/[ \t"]/.test(a)) return a;
  if (!/["\\]/.test(a)) return '"' + a + '"';
  const rev = [];
  let quoteHit = true;
  for (let i = a.length; i > 0; --i) {
    const c = a[i - 1];
    rev.push(c);
    if (quoteHit && c === '\\') rev.push('\\');
    else if (c === '"') { quoteHit = true; rev.push('\\'); }
    else quoteHit = false;
  }
  return '"' + rev.reverse().join('') + '"';
}

// The job wrapper: a small PowerShell script that puts itself in a new job object with "kill on job close", then
// starts HQ_RUN_FILE with the command line HQ_RUN_ARGS (taken from its environment, so no extra quoting layer) and
// exits with its exit code. Every process started from there on is in the job; when the wrapper exits or is killed,
// Windows closes the job and stops whatever is still running in it. No job: it prints JOB_FAILED_LINE and exits 125
// without running anything (a command that exits 125 by itself is told apart by that line).
const JOB_FAILED = 125;
const JOB_FAILED_LINE = '[Claude HQ: no job object, command not run]';
const JOB_WRAP = String.raw`
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class HqJob {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, uint len);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long a; public long b; public uint LimitFlags; public UIntPtr c; public UIntPtr d; public uint e; public UIntPtr f; public uint g; public uint h; }
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct EXT { public BASIC Basic; public IO Io; public UIntPtr a; public UIntPtr b; public UIntPtr c; public UIntPtr d; }
  public static IntPtr Job;
  public static bool Enter() {
    Job = CreateJobObject(IntPtr.Zero, null); if (Job == IntPtr.Zero) return false;
    EXT e = new EXT(); e.Basic.LimitFlags = 0x2000;
    int len = Marshal.SizeOf(typeof(EXT)); IntPtr p = Marshal.AllocHGlobal(len);
    try { Marshal.StructureToPtr(e, p, false); if (!SetInformationJobObject(Job, 9, p, (uint)len)) return false; } finally { Marshal.FreeHGlobal(p); }
    return AssignProcessToJobObject(Job, GetCurrentProcess());
  }
}
'@
$ok = $false; try { $ok = [HqJob]::Enter() } catch {}
if (-not $ok) { [Console]::Error.WriteLine('[Claude HQ: no job object, command not run]'); exit 125 }
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $env:HQ_RUN_FILE; $psi.Arguments = $env:HQ_RUN_ARGS; $psi.UseShellExecute = $false
Remove-Item env:HQ_RUN_FILE, env:HQ_RUN_ARGS
$p = [System.Diagnostics.Process]::Start($psi)
$p.WaitForExit()
exit $p.ExitCode
`;
const JOB_WRAP_B64 = Buffer.from(JOB_WRAP, 'utf16le').toString('base64');
function spawnJob(cwd, env) {
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', JOB_WRAP_B64],
    { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}
function killTree(pid) {
  if (!pid) return;
  try { spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
}

// startedAt: when this HQ started; what ran before that has lost its result with the restart
function createKeys(dataDir, log = () => {}, safeStorage, { startedAt = Date.now(), arrivedMs } = {}) {
  const FILE = path.join(dataDir, 'keys.json');
  const runs = createKeyRuns({ file: path.join(dataDir, 'key-runs.json'), log, arrivedMs }); // what is running, and the last results
  let data = { version: 1, keys: [], seenAt: 0 };
  let raw = null;
  try { raw = fs.readFileSync(FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') log('keys read', e.message); }
  if (raw != null) {
    try { data = Object.assign(data, JSON.parse(raw)); if (!Array.isArray(data.keys)) data.keys = []; }
    catch (e) {
      const bad = FILE + '.bad-' + Date.now();
      try { fs.copyFileSync(FILE, bad); } catch {}
      log('keys.json is damaged, kept aside as', path.basename(bad));
    }
  }
  function save() {
    try { atomicWrite(FILE, JSON.stringify(data, null, 2)); }
    catch (e) { log('keys save', e.message); }
  }
  const byName = (n) => data.keys.find((k) => k.name === String(n || '').trim().toUpperCase());

  // ------------------------------------------------------------ encryption (never a plain-text fallback)
  async function canEncrypt() {
    try { if (safeStorage.isAsyncEncryptionAvailable) return await safeStorage.isAsyncEncryptionAvailable(); } catch {}
    try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
  }
  async function encrypt(value) {
    if (!(await canEncrypt())) throw new Error('Windows encryption (DPAPI) is not available, so the key was not saved.');
    const b = safeStorage.encryptStringAsync ? await safeStorage.encryptStringAsync(value) : safeStorage.encryptString(value);
    return Buffer.from(b).toString('base64');
  }
  async function decrypt(k) {
    if (!k.enc) throw new Error(`Key ${k.name} has no value. Ask the manager to enter it again in Keys.`);
    try {
      const b = Buffer.from(k.enc, 'base64');
      if (safeStorage.decryptStringAsync) { const r = await safeStorage.decryptStringAsync(b); return typeof r === 'string' ? r : r.result; }
      return safeStorage.decryptString(b);
    } catch { throw new Error(`Key ${k.name} could not be decrypted (it was saved by another Windows user or PC). Ask the manager to enter it again in Keys.`); }
  }

  // ------------------------------------------------------------ the manager's side (renderer, through IPC)
  // what the renderer and sessions may see: never the value, never the ciphertext
  function meta() {
    return data.keys.slice().sort((a, b) => a.name.localeCompare(b.name)).map((k) => ({
      name: k.name, desc: k.desc || '', projects: k.projects || [], createdAt: k.createdAt, updatedAt: k.updatedAt,
      lastUsed: k.lastUsed || null, usage: (k.usage || []).slice(-USAGE_CAP), hasValue: !!k.enc,
    }));
  }
  function flagged() { return data.keys.reduce((n, k) => n + (k.usage || []).filter((u) => (u.hidden || u.refused) && u.at > (data.seenAt || 0)).length, 0); }
  function seen() { data.seenAt = Date.now(); save(); }
  function cleanProjects(list) {
    const arr = Array.isArray(list) ? list : String(list || '').split(/[\r\n;]+/);
    const out = [];
    for (const p of arr.map((x) => String(x).trim()).filter(Boolean)) {
      if (!path.isAbsolute(p)) throw new Error(`"${p}" is not a full folder path (e.g. D:\\Code\\my-project).`);
      const r = path.resolve(p).replace(/[\\/]+$/, '');
      if (!out.some((o) => o.toLowerCase() === r.toLowerCase())) out.push(r);
    }
    return out.slice(0, 20);
  }
  // add a key, or edit one (oldName): an empty value on edit keeps the current one
  async function set(p) {
    const name = String(p.name || '').trim().toUpperCase();
    if (!NAME_RX.test(name)) throw new Error('A name is 2 to 64 capital letters, digits or _ and starts with a letter, like BASE_RPC_URL.');
    if (RESERVED.has(name)) throw new Error(`${name} is used by Windows or by the tools themselves; pick another name.`);
    const old = p.oldName ? byName(p.oldName) : null;
    if (p.oldName && !old) throw new Error('That key no longer exists.');
    const clash = byName(name);
    if (clash && clash !== old) throw new Error(`A key named ${name} already exists.`);
    // trimmed: a space or line break pasted around a value would otherwise be part of it (and of what is hidden)
    let value = p.value == null ? '' : String(p.value).replace(/\r\n?/g, '\n').trim();
    if (!old && !value) throw new Error('Enter the value.');
    if (value && value.trim().length < MIN_VALUE) throw new Error(`The value is too short (at least ${MIN_VALUE} characters): a short value would be hidden all over ordinary output.`);
    if (value.length > MAX_VALUE) throw new Error('The value is too long (32 KB at most).');
    const enc = value ? await encrypt(value) : null;
    value = null;
    const projects = cleanProjects(p.projects);
    const now = Date.now();
    const k = old || { name, createdAt: now, usage: [] };
    k.name = name; k.desc = clean(p.desc, 300); k.projects = projects; k.updatedAt = now;
    if (enc) k.enc = enc;
    (k.usage = k.usage || []).push({ at: now, by: 'manager', what: old ? (enc ? 'value replaced' : 'details edited') : 'added' });
    if (k.usage.length > USAGE_CAP) k.usage = k.usage.slice(-USAGE_CAP);
    if (!old) data.keys.push(k);
    save();
    log('keys', old ? 'edited' : 'added', name, enc ? '(new value)' : '');
    return k.name;
  }
  function remove(name) {
    const k = byName(name); if (!k) return false;
    data.keys = data.keys.filter((x) => x !== k); save();
    log('keys deleted', k.name);
    return true;
  }
  function note(k, entry) {
    (k.usage = k.usage || []).push(entry);
    if (k.usage.length > USAGE_CAP) k.usage = k.usage.slice(-USAGE_CAP);
  }
  // Reveal / Copy: only on the manager's click; recorded in the key's usage log
  async function valueFor(name, what) {
    const k = byName(name); if (!k) throw new Error('That key no longer exists.');
    const v = await decrypt(k);
    note(k, { at: Date.now(), by: 'manager', what }); save();
    return v;
  }

  // Claude HQ's own use of a key (the phone view's URL and token): never shown anywhere, never sent to a session or
  // the renderer. Decrypted values are cached by updatedAt, so a key added or changed while the app runs is picked up
  // and the usage log gets one line per value (not one per send). Returns null when the key or its value is missing.
  const own = new Map(); // name -> { updatedAt, value }
  async function ownValue(name, what) {
    const k = byName(name);
    if (!k || !k.enc) { own.delete(String(name)); return null; }
    const c = own.get(k.name);
    if (c && c.updatedAt === k.updatedAt) return c.value;
    const value = await decrypt(k);
    own.set(k.name, { updatedAt: k.updatedAt, value });
    const at = Date.now();
    note(k, { at, by: 'Claude HQ', what }); k.lastUsed = { at, by: 'Claude HQ' }; save();
    return value;
  }

  // ------------------------------------------------------------ the sessions' side (hq MCP tools)
  const allowedFor = (k, folder) => !(k.projects && k.projects.length) || k.projects.some((p) => inside(folder, p));
  const when = (t) => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'never');
  function listText(tab) {
    if (!data.keys.length) return 'There are no keys yet. If you need one, ask the manager to add it in Claude HQ\'s Keys section (give the name you need, e.g. BASE_RPC_URL). Never ask for the value itself.';
    const L = ['Keys in Claude HQ. Values are never shown: use keys_run to run a command with keys as environment variables.', ''];
    for (const k of meta()) {
      const lim = k.projects.length ? 'only for ' + k.projects.join(', ') : 'all projects';
      const ok = allowedFor(k, tab.cwd);
      L.push(`- ${k.name}${k.desc ? ' — ' + k.desc : ''}\n  ${lim}; usable from your folder: ${ok ? 'yes' : 'NO'}; last used: ${k.lastUsed ? when(k.lastUsed.at) + ' by ' + k.lastUsed.by : 'never'}`);
    }
    return L.join('\n');
  }

  // run a command with keys injected as environment variables; every value is hidden in what comes back.
  // call.onSent(fn): fn runs once the answer has really gone out to the session, with a function that says whether that
  // session's Claude still runs (src/key-runs.js says why; src/hq-call.js)
  async function run(tab, a, call) {
    const names = [...new Set((Array.isArray(a.keys) ? a.keys : [a.keys]).filter(Boolean).map((n) => String(n).trim().toUpperCase()))];
    if (!names.length) throw new Error('Give the key names to inject, e.g. keys: ["BASE_RPC_URL"] (keys_list shows them).');
    if (names.length > 20) throw new Error('At most 20 keys per command.');
    const command = String(a.command || '').trim();
    if (!command) throw new Error('Give the command to run.');
    if (command.length > 8000) throw new Error('The command is too long (8000 characters at most).');
    const keys = [];
    for (const n of names) {
      const k = byName(n);
      if (!k) throw new Error(`There is no key named ${n}. keys_list shows the keys; if it is missing, ask the manager to add ${n} in Claude HQ's Keys section.`);
      keys.push(k);
    }
    const shell = String(a.shell || 'cmd').toLowerCase();
    if (!['cmd', 'powershell', 'bash'].includes(shell)) throw new Error('shell must be cmd, powershell or bash.');
    const cwd = path.resolve(tab.cwd, String(a.cwd || '.'));
    if (!inside(cwd, tab.cwd)) throw new Error(`cwd must be your session's folder (${tab.cwd}) or a folder inside it.`);
    try { if (!fs.statSync(cwd).isDirectory()) throw 0; } catch { throw new Error('Folder not found: ' + cwd); }
    const timeout = Math.round(Math.max(1, Math.min(MAX_SECONDS, Number(a.timeout_seconds) || 120)) * 1000);
    const at = Date.now();
    const cmdShort = (red) => red(command).slice(0, 300);
    // refusals are logged too, so the manager can see them
    const refuse = (msg, ks, red) => {
      for (const k of ks) note(k, { at, by: tab.name, cwd, cmd: cmdShort(red), refused: msg.split(':')[0].slice(0, 120) });
      save(); log('keys refused', tab.name, names.join(','), msg.slice(0, 80));
      throw new Error(msg);
    };
    const blocked = keys.filter((k) => !allowedFor(k, tab.cwd));
    if (blocked.length) refuse(`Not allowed here: ${blocked.map((k) => k.name).join(', ')} ${blocked.length > 1 ? 'are' : 'is'} limited to ${[...new Set(blocked.flatMap((k) => k.projects))].join(', ')}, and your session's folder is ${tab.cwd}. Ask the manager if this project should use it.`, blocked, await hideAll());
    // never the same command twice at a time; nothing may wait (await) before this
    const b = runs.begin({ command, cwd, names, tabId: tab.id, by: tab.name });
    if (!b.run || b.why) { log('keys run', tab.name, names.join(','), 'not started again:', b.why, b.run.id); return notAgain(tab, b, call); }
    const rec = b.run;
    try {
      const text = await execute(tab, { rec, keys, names, command, shell, cwd, timeout, at, refuse, cmdShort });
      runs.end(rec, text);
      sent(rec, call);
      return text;
    } catch (e) {
      if (rec.pid) runs.end(rec, 'The command was started, but Claude HQ failed while reading its output, so its result is not known.'); else runs.drop(rec);
      throw e;
    }
  }
  // A command's text stays on the disk (the usage log, key-runs.json) and other sessions can list it. So the value of every
  // stored key is hidden in it, not only of the keys it uses. used: [{ name, value }] read already.
  async function hideAll(used = []) {
    const R = makeRedactor([...used, ...(await secrets()).filter((s) => !used.some((u) => u.name === s.name))]);
    return (s) => R.redact(String(s)).text;
  }
  const onSent = (call, fn) => { if (call && call.onSent) call.onSent(fn); else fn(); };
  const sent = (r, call) => onSent(call, (here) => runs.delivered(r, here));
  const told = (r, tab, call, read) => onSent(call, (here) => runs.told(r, tab.id, here, read));
  const clock = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 120 ? `${s} s` : `${Math.round(s / 60)} min`; };
  const byWhom = (tab, r) => (r.tabId === tab.id ? 'by an earlier call of yours' : `by session "${r.by}"`);
  const howToRead = (r) => `Get its result with keys_result (id "${r.id}"; wait_seconds: 120 waits for it).`;
  function notAgain(tab, { why, run: r, still }, call) {
    if (why === 'running') return `NOT STARTED AGAIN: the same command is already running (${r.id}), started ${clock(r.at)}, ${ago(r.at)} ago, ${byWhom(tab, r)}. ${howToRead(r)} Do not send the command again.`;
    if (why === 'kept') {
      sent(r, call);
      return `NOT RUN AGAIN: this command already ran (${r.id}), started ${clock(r.at)}, ended ${clock(r.endedAt)}, but its result never reached you (your call was cut off). Here is that result. Only if it should really run a second time, send it again.\n\n${r.text}`;
    }
    if (still) return `NOT STARTED: Claude HQ stopped while this same command was running (started ${clock(r.at)}, ${byWhom(tab, r)}), so its result is lost. Its process is still there, so it may still be at work: wait until it has ended.`;
    told(r, tab, call);
    if (why === 'unseen') return `NOT STARTED: this same command already ran (${r.id}), started ${clock(r.at)} ${byWhom(tab, r)}, ended ${clock(r.endedAt)}, and nobody has seen its result: that session's call was cut off. Read it first with keys_result (id "${r.id}"). Send the command again only if it should really run a second time.`;
    return `NOT STARTED: ${r.endedAt ? 'this same command already ran' : 'Claude HQ stopped while this same command was running'} (${r.id}), started ${clock(r.at)} ${byWhom(tab, r)}${r.endedAt ? `, ended ${clock(r.endedAt)}` : ''}. ${lostWhy(r)} ${CHECK} Send the command again only if it should really run now.`;
  }
  const lostWhy = (r) => (r.endedAt ? `Nobody has seen its result, and it is lost: ${r.at < startedAt ? 'Claude HQ was restarted since' : 'results are kept for 12 hours'}.` : 'Its result is lost.');
  const CHECK = 'It may have done its work, all of it or a part. Check that first (the transaction, the deploy, the files).';
  // what keys_result says when it knows nothing: that is no proof that nothing ran
  const NOT_KNOWN = 'This does not mean that a command never ran: a result is kept until Claude HQ restarts, for 12 hours at most. Before you send one again whose result you have not seen, check what it did (the transaction, the deploy, the files).';
  // The result of a command whose call was cut off, or that another session started. A session may read what it started
  // itself, or what it could run itself: a folder inside its own, and keys its folder may use.
  function mayRead(tab, r) {
    return r.tabId === tab.id || (inside(r.cwd, tab.cwd) && r.names.every((n) => { const k = byName(n); return !!k && allowedFor(k, tab.cwd); }));
  }
  async function result(tab, a, call) {
    const line = (r) => `- ${r.id}: ${r.lost ? (r.endedAt ? `ended ${clock(r.endedAt)}` : 'was running when Claude HQ stopped') + ', result lost: check what it did before you run it again' : r.endedAt ? `ended ${clock(r.endedAt)}${r.delivered || r.tabId !== tab.id ? '' : ' (you have not seen its result)'}` : 'running'}, started ${clock(r.at)} ${byWhom(tab, r)}: ${r.cmd || '(starting)'}`;
    if (!String(a.id || '').trim()) {
      const l = runs.all().filter((r) => mayRead(tab, r)).slice(0, 15);
      return l.length ? 'Commands started with keys_run, newest first (results are kept for 12 hours, until Claude HQ restarts):\n' + l.map(line).join('\n') : 'No keys_run command is running, and no result is kept. ' + NOT_KNOWN;
    }
    const r = runs.byId(a.id);
    if (!r || !mayRead(tab, r)) throw new Error(`No command ${String(a.id).slice(0, 20)} is known here. ${NOT_KNOWN} keys_result without an id lists what is kept.`);
    if (r.lost) return `${r.id} ${r.endedAt ? `ran: started ${clock(r.at)}, ended ${clock(r.endedAt)}` : `was running when Claude HQ stopped (started ${clock(r.at)})`}, ${byWhom(tab, r)}. ${lostWhy(r)} ${CHECK}`;
    const wait = Math.max(0, Math.min(300, Number(a.wait_seconds) || 0)) * 1000;
    if (!r.endedAt && wait) { let t; await Promise.race([r.done, new Promise((ok) => { t = setTimeout(ok, wait); })]); clearTimeout(t); }
    if (!r.endedAt) return `${r.id} is still running, since ${clock(r.at)} (${ago(r.at)}). Ask again with wait_seconds; do not send the command again.`;
    if (r.tabId === tab.id) sent(r, call); else told(r, tab, call, true);
    return `${r.id}, started ${clock(r.at)}, ended ${clock(r.endedAt)}.\n${r.text}`;
  }

  async function execute(tab, { rec, keys, names, command, shell, cwd, timeout, at, refuse, cmdShort }) {
    const secrets = [];
    for (const k of keys) secrets.push({ name: k.name, value: await decrypt(k) });
    const R = makeRedactor(secrets);
    const red = (s) => R.redact(String(s)).text, redCmd = await hideAll(secrets);
    const why = bareEcho(command, names);
    if (why) refuse(why, keys, redCmd);

    // the environment: the app's own (without its API keys), plus the chosen keys and nothing else
    const env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (/^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE|HQ_DEV|HQ_DATA_DIR)$/i.test(k)) continue;
      if (names.includes(k.toUpperCase())) continue;
      env[k] = v;
    }
    env.CLAUDE_HQ_TAB = tab.id;
    for (const s of secrets) env[s.name] = s.value;

    // The command runs inside a Windows job object that kills every process in it when the command ends or is
    // stopped (JOB_WRAP below): nothing it started (start /b, Start-Process, a server it launched) keeps running with
    // the keys in its environment.
    let file, cmdline;
    if (shell === 'cmd') { file = process.env.ComSpec || 'cmd.exe'; cmdline = `/d /s /c "${command}"`; }
    else if (shell === 'powershell') { file = 'powershell.exe'; cmdline = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' + Buffer.from(command, 'utf16le').toString('base64'); }
    else { file = gitBash(); if (!file) throw new Error('Git Bash was not found on this PC; use shell "cmd" or "powershell".'); cmdline = '-c ' + quoteArg(command); }
    env.HQ_RUN_FILE = file; env.HQ_RUN_ARGS = cmdline;

    const res = await new Promise((resolve) => {
      const head = [], tail = []; let headLen = 0, tailLen = 0, total = 0;
      let p, done = false, timedOut = false;
      const ends = {}; // where in the whole output each of the two streams was last written to
      const take = (from, d) => {
        total += d.length; ends[from] = total;
        if (headLen < RAW_HALF) { const n = Math.min(d.length, RAW_HALF - headLen); head.push(d.subarray(0, n)); headLen += n; d = d.subarray(n); }
        if (d.length) { tail.push(d); tailLen += d.length; while (tail.length > 1 && tailLen - tail[0].length >= RAW_HALF) tailLen -= tail.shift().length; }
      };
      const finish = (code, err) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, err, timedOut, ends: Object.values(ends), head: Buffer.concat(head), tail: Buffer.concat(tail), total }); };
      try { p = spawnJob(cwd, env); } catch (e) { finish(null, e.message); return; }
      runs.started(rec, { cmd: cmdShort(redCmd), pid: p.pid });
      p.stdout.on('data', (d) => take('out', d)); p.stderr.on('data', (d) => take('err', d));
      p.on('error', (e) => finish(null, e.message));
      p.on('close', (code) => {
        const noJob = code === JOB_FAILED && Buffer.concat(head).toString('utf8').trim() === JOB_FAILED_LINE;
        finish(noJob ? null : code, noJob ? 'the command could not be put in a job object, so it was not run' : undefined);
      });
      // a timed-out command: the wrapper is stopped with its tree, and closing its job stops everything else
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(p.pid);
        setTimeout(() => finish(null), 3000);
      }, timeout);
    });
    for (const s of secrets) s.value = null;

    // hide every value in what comes back, over the whole captured output (a value split across two chunks is found),
    // before anything is cut
    let hidden = 0;
    // a command stopped by its time limit can break off in the middle of a value, on either stream
    const cuts = (buf, from) => (res.timedOut ? res.ends.filter((e) => e > from && e <= from + buf.length).map((e) => decodeOutput(buf.subarray(0, e - from)).length) : []);
    const tailFrom = res.total - res.tail.length;
    const h1 = R.redact(decodeOutput(res.head), cuts(res.head, 0)); hidden += h1.hidden;
    let text = h1.text;
    if (res.tail.length) {
      const e1 = R.cutEdge(text, true); text = e1.text; hidden += e1.hidden;
      const t1 = R.redact(decodeOutput(res.tail), cuts(res.tail, tailFrom)); hidden += t1.hidden;
      const e2 = R.cutEdge(t1.text, false); hidden += e2.hidden;
      text += `\n[... ${res.total - res.head.length - res.tail.length} bytes of output not kept ...]\n` + e2.text;
    }
    const long = res.tail.length > 0 || text.length > OUT_MAX;
    if (text.length > OUT_MAX) text = text.slice(0, 12000) + `\n[... ${text.length - OUT_MAX} characters cut ...]\n` + text.slice(-18000);
    const ms = Date.now() - at;
    const exit = res.timedOut ? 'timed out' : res.code;
    for (const k of keys) { note(k, { at, by: tab.name, cwd, cmd: cmdShort(redCmd), exit, ms, hidden }); k.lastUsed = { at, by: tab.name }; }
    save();
    log('keys run', tab.name, names.join(','), 'exit', String(exit), ms + 'ms', hidden ? `${hidden} hidden` : '');
    const head = [
      res.err ? 'Could not run the command: ' + red(res.err) : res.timedOut ? `Timed out after ${timeout / 1000} s; the command and everything it started were stopped.` : `Exit code ${res.code} (${(ms / 1000).toFixed(1)} s, ${shell}, in ${cwd}).`,
      long ? `The output was ${res.total} bytes long; only its start and its end are shown.` : '',
      hidden ? `${hidden} occurrence${hidden > 1 ? 's' : ''} of a key's value ${hidden > 1 ? 'were' : 'was'} hidden as [KEY:NAME]. Do not try to print values; the manager sees this in the key's usage log.` : '',
    ].filter(Boolean).join('\n');
    return `${head}\n--- output (stdout and stderr) ---\n${text || '(no output)'}`;
  }

  // every value that can be read, for the search's worker to hide (src/search.js): in memory only, and not a use
  async function secrets() {
    const out = [];
    for (const k of data.keys) { try { const value = await decrypt(k); if (value && value.length >= MIN_VALUE) out.push({ name: k.name, value }); } catch { /* no value, or another Windows user's */ } }
    return out;
  }
  const version = () => data.keys.map((k) => `${k.name}:${k.updatedAt}`).join();
  return { encrypt, decrypt, secrets, version, meta, flagged, seen, set, remove, valueFor, ownValue, listText, run, result, running: runs.running, byName };
}

module.exports = { MAX_SECONDS, createKeys, variants, urlParts, makeRedactor, decodeOutput, quoteArg, bareEcho, inside, JOB_WRAP };
