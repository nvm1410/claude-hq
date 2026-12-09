// Who is calling Claude HQ's local server. Every tab gets its own token, HMAC(secret, tab id), written into that tab's
// own mcp.json / settings.json. The server takes the tab from the URL path (/mcp/<id>, /hook/<id>) and accepts the
// call only with that tab's token, so a session that learns another tab's id cannot speak as it.
// What a hook reports is checked too: a session id must look like Claude Code's (a UUID), and a transcript path
// must lie under Claude Code's projects folder.
const crypto = require('crypto');
const path = require('path');
const os = require('os');

function tabToken(secret, tabId) {
  return crypto.createHmac('sha256', String(secret)).update('claude-hq tab ' + String(tabId)).digest('hex');
}

// the Authorization header must be exactly "Bearer <token of this tab>"; compared in constant time
function authOk(header, secret, tabId) {
  if (!secret || !tabId || typeof header !== 'string') return false;
  const want = Buffer.from('Bearer ' + tabToken(secret, tabId));
  const got = Buffer.from(header);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(s) { return typeof s === 'string' && UUID_RX.test(s); }

// Claude Code keeps transcripts in <config dir>/projects (the same folder src/transcripts.js reads)
function projectsDir(env = process.env, home = os.homedir()) {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
}
// an absolute .jsonl file inside the projects folder (case-insensitive, on a separator boundary)
function transcriptOk(p, base = projectsDir()) {
  if (typeof p !== 'string' || !p || p.length > 1024 || /[\u0000-\u001F]/.test(p) || !path.isAbsolute(p)) return false;
  const r = path.resolve(p).toLowerCase();
  const b = path.resolve(base).replace(/[\\/]+$/, '').toLowerCase() + path.sep;
  return r.startsWith(b) && r.endsWith('.jsonl');
}

module.exports = { tabToken, authOk, isUuid, projectsDir, transcriptOk };
