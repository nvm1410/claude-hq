// Find the `claude` program to start in each tab. It is always started directly (never through cmd.exe), because
// a tab's arguments carry the brief, the system prompt and the lessons: cmd would parse ", &, | and % in them.
// Order: the usual install places, then claude.exe on PATH, then an npm shim (claude.cmd) on PATH, which is read to
// find the program it would start (claude.exe, or node + cli.js for an older install). Nothing usable: an error
// message for the tab instead of a guess.
const fs = require('fs');
const path = require('path');
const os = require('os');

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function pathDirs(env) {
  const raw = env.Path || env.PATH || '';
  return raw.split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
}
function onPath(name, env) {
  for (const d of pathDirs(env)) { const p = path.join(d, name); if (isFile(p)) return p; }
  return null;
}

// what an npm shim (claude.cmd) starts: the quoted "%dp0%\…" (or "%~dp0\…") path in it, resolved to the shim's folder
function fromShim(cmdFile, env) {
  let text = '';
  try { text = fs.readFileSync(cmdFile, 'utf8'); } catch { return null; }
  const dir = path.dirname(cmdFile);
  const targets = [...text.matchAll(/"%~?dp0%?\\([^"%]+)"/gi)].map((m) => path.join(dir, m[1]));
  const exe = targets.find((t) => /\.exe$/i.test(t) && isFile(t) && !/\\node\.exe$/i.test(t));
  if (exe) return { file: exe, pre: [] };
  const js = targets.find((t) => /\.(c|m)?js$/i.test(t) && isFile(t));
  if (js) {
    const node = [path.join(dir, 'node.exe')].find(isFile) || onPath('node.exe', env);
    if (node) return { file: node, pre: [js] };
  }
  return null;
}

function findClaude(env = process.env, home = os.homedir()) {
  const cands = [
    path.join(env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(env.LOCALAPPDATA || '', 'Programs', 'claude', 'claude.exe'),
  ];
  for (const c of cands) if (c && isFile(c)) return { file: c, pre: [], how: 'known place' };
  const exe = onPath('claude.exe', env);
  if (exe) return { file: exe, pre: [], how: 'PATH' };
  const shim = onPath('claude.cmd', env);
  if (shim) {
    const r = fromShim(shim, env);
    if (r) return { ...r, how: 'npm shim ' + shim };
    return { file: null, pre: [], error: `Found ${shim}, but could not tell which program it starts. Claude HQ never starts claude through cmd.exe (a brief with " & or | in it would break out). Reinstall Claude Code (npm install -g @anthropic-ai/claude-code, or the native installer) so claude.exe exists.` };
  }
  return { file: null, pre: [], error: 'Claude Code (claude.exe) was not found. Install it (npm install -g @anthropic-ai/claude-code, or the native installer), then restart Claude HQ.' };
}

// Why this program can't be started right now, or '' when it can. While Claude Code updates itself with npm, claude.exe is
// gone for a moment and then a small text file, until the new program is put there (src/start-watch.js waits for that).
const GONE = 'Claude Code is being updated (its program is gone for a moment)';
const verdict = (e, b, pre) => (e ? (e.code === 'ENOENT' ? GONE : 'Claude Code\'s program can\'t be read (' + e.code + ')')
  : b.toString('latin1') !== 'MZ' ? 'Claude Code is being updated (its program is not there yet)' : pre.every(isFile) ? '' : GONE);
function notStartable({ file, pre = [] } = {}) {
  if (!file) return 'Claude Code was not found';
  const b = Buffer.alloc(2);
  try { const fd = fs.openSync(file, 'r'); try { fs.readSync(fd, b, 0, 2, 0); } finally { fs.closeSync(fd); } } catch (e) { return verdict(e); }
  return verdict(null, b, pre);
}
// the same in the background: the first opening of a new program waits for the virus scanner (4 s measured for its 330 MB)
async function notStartableSoon({ file, pre = [] } = {}) {
  if (!file) return 'Claude Code was not found';
  const b = Buffer.alloc(2);
  try { const h = await fs.promises.open(file, 'r'); try { await h.read(b, 0, 2, 0); } finally { await h.close(); } } catch (e) { return verdict(e); }
  return verdict(null, b, pre);
}

module.exports = { findClaude, fromShim, notStartable, notStartableSoon };
