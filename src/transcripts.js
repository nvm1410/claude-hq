// Find and summarise Claude Code session transcripts (~/.claude/projects/<encoded cwd>/<session>.jsonl).
// The format is internal to Claude Code, so everything here is defensive.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { handedOver, fromLead } = require('./step-delivery');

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
// a reply keeps its start and its end (where the conclusion usually is)
function clipMid(s, n) {
  s = String(s).trim();
  if (s.length <= n) return s;
  const head = Math.round(n / 3), tail = n - head;
  return s.slice(0, head) + ` …[${s.length - n} characters cut]… ` + s.slice(s.length - tail);
}
const BRIEF_RE = /^\[Task from the Team Lead in Claude HQ/;
// who typed it: HQ marks the Team Lead's messages (src/step-delivery.js); Claude Code puts a tag around pasted text
function typedLine(s, max) {
  const lead = fromLead(s.replace(/^\s*<pasted_content\b[^>]*>\s*/, ''));
  return lead === null ? 'MANAGER/USER: ' + clip(s, max) : 'TEAM LEAD (typed by Claude HQ): ' + clip(lead.replace(/\s*<\/pasted_content\b[^>]*>\s*$/, ''), max);
}
const BRIEF_NOTE = "MANAGER/USER: [the Team Lead's brief; pass include_brief to see it]";

function toolLine(b) {
  const i = b.input || {};
  const what = i.file_path || i.path || i.command || i.pattern || i.url || i.description || i.query || '';
  return `[used ${b.name}${what ? ': ' + clip(String(what).replace(/\s+/g, ' '), 120) : ''}]`;
}

// opts.clip: longest message kept (default 3000 / 4000 as before); opts.brief: keep the Team Lead's brief
function read(sessionId, hint, n = 30, opts = {}) {
  const userMax = opts.clip || 3000, replyMax = opts.clip || 4000;
  const file = find(sessionId, hint);
  if (!file) return '(no conversation yet)';
  let text;
  try { text = tail(file, 3_000_000); } catch (e) { return '(could not read transcript: ' + e.message + ')'; }
  const msgs = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.isSidechain || e.isMeta) continue;
    for (const t of handedOver(e)) msgs.push('TEAM LEAD (handed over between two steps): ' + clip(t, userMax));
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    const c = e.message && e.message.content;
    if (e.type === 'user') {
      if (typeof c === 'string') {
        if (/^<(command|local-command|system-reminder)/.test(c.trim())) continue;
        msgs.push(!opts.brief && BRIEF_RE.test(c.trim()) ? BRIEF_NOTE : typedLine(c, userMax));
      } else if (Array.isArray(c)) {
        const t = c.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
        if (t && !/^<(system-reminder|command)/.test(t)) msgs.push(!opts.brief && BRIEF_RE.test(t) ? BRIEF_NOTE : typedLine(t, userMax));
      }
    } else if (Array.isArray(c)) {
      const parts = [];
      for (const b of c) {
        if (b.type === 'text' && b.text.trim()) parts.push(b.text.trim());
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
  return msgs.slice(-n).map(m => m.startsWith('CLAUDE: ') ? 'CLAUDE: ' + clipMid(m.slice(8), replyMax) : m).join('\n\n');
}

// The conversation's current context size in tokens: the last main-thread model call's input (fresh + cache written
// + cache read) plus its output. null when there is no transcript or no usage yet.
function lastContext(sessionId, hint) {
  const file = find(sessionId, hint);
  if (!file) return null;
  let text;
  try { text = tail(file, 400_000); } catch { return null; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    let e; try { e = JSON.parse(lines[i]); } catch { continue; }
    if (e.type !== 'assistant' || e.isSidechain) continue;
    let u = e.message && e.message.usage;
    if (!u) continue;
    // a step with an advisor call sums several model passes at the top level: the last main-model pass is the context
    const passes = (u.iterations || []).filter(it => it.type === 'message');
    if (passes.length) u = passes[passes.length - 1];
    const n =(u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
    if (n > 0) return n;
  }
  return null;
}

// the end of the conversation file as it stands there; '' when there is none
function lastText(sessionId, hint, bytes = 200_000) { const file = find(sessionId, hint); try { return file ? tail(file, bytes) : ''; } catch { return ''; } }

module.exports = { find, read, lastContext, lastText };
