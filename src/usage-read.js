// Read the plan usage from Claude Code: start `claude -p` over stream-json, send one SDK control request
// (get_usage, skip_behaviors) and take its control_response. Claude Code reads its own sign-in and calls the usage
// endpoint itself, so HQ never sees a token. The process keeps nothing: --no-session-persistence (no transcript),
// --strict-mcp-config (no MCP servers), --setting-sources project in an empty folder (no plugins or hooks from the
// manager's settings), and it is started directly (never through cmd.exe) with stdin closed once the answer is in.
const { spawn } = require('child_process');

const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'project'];

// anything that looks like a secret is cut out of an error before it is shown or logged
const hide = (s) => String(s || '').replace(/sk-ant-[\w-]+/g, '[hidden]').replace(/\b(Bearer|token[=:])\s*[\w.~+/=-]{12,}/gi, '$1 [hidden]')
  .replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);

// The control_response to request `id` in Claude Code's stream-json output, or null. Throws when Claude Code
// answered with an error.
function answerIn(line, id) {
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  if (!j || j.type !== 'control_response' || !j.response || j.response.request_id !== id) return null;
  if (j.response.subtype !== 'success') throw new Error('Claude Code: ' + hide(j.response.error || 'the usage request failed'));
  return j.response.response;
}

// -> Promise of the get_usage payload (see src/usage.js); rejects with a short, token-free reason
function readUsage({ file, pre = [], cwd, env, timeoutMs = 30000, spawnFn = spawn }) {
  return new Promise((resolve, reject) => {
    if (!file) { reject(new Error('Claude Code (claude.exe) was not found')); return; }
    const id = 'hq-usage-' + Date.now().toString(36);
    let proc, done = false, buf = '', err = '';
    const finish = (e, v) => {
      if (done) return; done = true;
      clearTimeout(timer);
      try { proc.stdin.end(); } catch {}
      // let it exit by itself once stdin closes; kill it if it lingers
      const k = setTimeout(() => { try { proc.kill(); } catch {} }, 3000);
      if (k.unref) k.unref();
      if (e) reject(e); else resolve(v);
    };
    const timer = setTimeout(() => finish(new Error(`Claude Code did not answer within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    try {
      proc = spawnFn(file, [...pre, ...ARGS], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { finish(new Error('could not start Claude Code: ' + hide(e && e.message))); return; }
    proc.on('error', (e) => finish(new Error('could not start Claude Code: ' + hide(e && e.message))));
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { const v = answerIn(line, id); if (v) { finish(null, v); return; } } catch (e) { finish(e); return; }
      }
      if (buf.length > 4e6) buf = ''; // a runaway line: drop it rather than grow
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    proc.on('exit', (code) => {
      if (buf) { try { const v = answerIn(buf, id); if (v) { finish(null, v); return; } } catch (e) { finish(e); return; } }
      const last = err.trim().split(/\r?\n/).filter(Boolean).pop();
      finish(new Error(`Claude Code stopped (exit ${code}) without an answer` + (last ? ': ' + hide(last) : '')));
    });
    proc.stdin.on('error', () => {});
    proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'get_usage', skip_behaviors: true } }) + '\n');
  });
}

module.exports = { readUsage, answerIn, hide, ARGS };
