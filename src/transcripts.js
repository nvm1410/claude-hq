// Find and summarise Claude Code session transcripts (~/.claude/projects/<encoded cwd>/<session>.jsonl).
// The format is internal to Claude Code, so everything here is defensive.
const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

function find(sessionId, hint) {
  if (hint && fs.existsSync(hint)) return hint;
  let dirs = [];
  try { dirs = fs.readdirSync(BASE); } catch { return null; }
  for (const d of dirs) {
    const p = path.join(BASE, d, sessionId + '.jsonl');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function tail(file, bytes) {
  const st = fs.statSync(file);
  const start = Math.max(0, st.size - bytes);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(st.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let s = buf.toString('utf8');
    if (start > 0) s = s.slice(s.indexOf('\n') + 1);
    return s;
  } finally { fs.closeSync(fd); }
}

function clip(s, n) { s = String(s).trim(); return s.length > n ? s.slice(0, n) + ' …[cut]' : s; }

function toolLine(b) {
  const i = b.input || {};
  const what = i.file_path || i.path || i.command || i.pattern || i.url || i.description || i.query || '';
  return `[used ${b.name}${what ? ': ' + clip(String(what).replace(/\s+/g, ' '), 120) : ''}]`;
}

function read(sessionId, hint, n = 30) {
  const file = find(sessionId, hint);
  if (!file) return '(no conversation yet)';
  let text;
  try { text = tail(file, 3_000_000); } catch (e) { return '(could not read transcript: ' + e.message + ')'; }
  const msgs = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.isSidechain || e.isMeta) continue;
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    const c = e.message && e.message.content;
    if (e.type === 'user') {
      if (typeof c === 'string') {
        if (/^<(command|local-command|system-reminder)/.test(c.trim())) continue;
        msgs.push('MANAGER/USER: ' + clip(c, 3000));
      } else if (Array.isArray(c)) {
        const t = c.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
        if (t && !/^<(system-reminder|command)/.test(t)) msgs.push('MANAGER/USER: ' + clip(t, 3000));
      }
    } else if (Array.isArray(c)) {
      const parts = [];
      for (const b of c) {
        if (b.type === 'text' && b.text.trim()) parts.push(clip(b.text, 4000));
        else if (b.type === 'tool_use') parts.push(toolLine(b));
      }
      if (parts.length) {
        // merge consecutive assistant entries
        const last = msgs[msgs.length - 1];
        if (last && last.startsWith('CLAUDE: ')) msgs[msgs.length - 1] = last + '\n' + parts.join('\n');
        else msgs.push('CLAUDE: ' + parts.join('\n'));
      }
    }
  }
  if (!msgs.length) return '(no messages yet)';
  return msgs.slice(-n).join('\n\n');
}

module.exports = { find, read };
