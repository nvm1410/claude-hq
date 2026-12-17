// phone-view/server.py on 127.0.0.1 with a made-up token, for tests: the real server, a phone (get, ask, answer) and the
// PC's side (poll, or the real src/phone.js with hq()). limits: shorter times, { EXPIRE_S: 3 }, set in a copy of the file.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { createPhone } = require('../../src/phone');

const VIEW = path.join(__dirname, '..', '..', 'phone-view');
const PY = ['python', 'python3'].find((p) => { try { return spawnSync(p, ['--version']).status === 0; } catch { return false; } });
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

async function startServer(t, limits = null, view = VIEW, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-phone-')), token = 'made-up-test-token-' + 'x'.repeat(16);
  fs.writeFileSync(path.join(dir, 'token'), token);
  let file = path.join(view, 'server.py');
  if (limits) {
    let py = fs.readFileSync(file, 'utf8');
    for (const [k, v] of Object.entries(limits)) { const was = py; py = py.replace(new RegExp(`^${k} = \\d+`, 'm'), `${k} = ${v}`); if (py === was) throw new Error('no such limit: ' + k); }
    file = path.join(dir, 'server-test.py'); fs.writeFileSync(file, py);
    for (const f of ['index.html', 'app.js']) fs.copyFileSync(path.join(view, f), path.join(dir, f));
  }
  const port = await freePort();
  const srv = spawn(PY, [file], { env: { ...process.env, HQ_PHONE_BIND: '127.0.0.1', HQ_PHONE_PORT: String(port), HQ_PHONE_DATA: dir, HQ_PHONE_TOKEN_FILE: path.join(dir, 'token'), ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  const errors = [];
  t.after(async () => { const gone = new Promise((r) => srv.on('exit', r)); srv.kill(); await gone; fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start: ' + errors.join(''))), 15000);
    srv.stderr.on('data', (d) => { errors.push(String(d)); if (/listening on/.test(errors.join(''))) { clearTimeout(timer); resolve(); } });
  });
  const own = `http://127.0.0.1:${port}`;
  // from: another address of this PC (127.0.0.2), as another device would have
  const request = (method, p, body, headers = {}, from = undefined) => new Promise((resolve, reject) => {
    const q = http.request({ host: '127.0.0.1', localAddress: from, port, path: p, method, headers: { ...headers, ...(body != null ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (d) => { text += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, text, json, headers: res.headers, cookie: (res.headers['set-cookie'] || [])[0] || '' }); });
    });
    q.on('error', reject); q.end(body);
  });
  const J = { 'Content-Type': 'application/json' }, page = { ...J, Origin: own };
  const s = { dir, port, token, own, errors,
    get: (p, h) => request('GET', p, null, h), post: (p, b, h) => request('POST', p, b, h),
    ask: (id, a, h, from) => request('POST', '/api/ask', JSON.stringify({ id, ...a }), { ...page, ...h }, from),
    // held open by the server: asked again until there is an answer
    answer: async (id, h) => { for (let i = 0; ; i++) { const r = await request('POST', '/api/answer', JSON.stringify({ id }), { ...page, ...h }); if (i > 3 || r.status !== 200 || ['done', 'expired'].includes(r.json.state)) return r; } },
    poll: (b) => request('POST', '/api/poll', JSON.stringify(b), { ...J, Authorization: 'Bearer ' + token }),
    hq: (o) => createPhone({ log: () => {}, snapshot: () => ({ v: 1, board: [], running: [], lessons: [] }), config: async () => ({ url: own, token }), allowLoopback: true, ...o }),
    until: async (f, what, ms = 15000) => { const t0 = Date.now(); for (;;) { if (await f()) return; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what + ' ' + errors.join('').slice(-600)); await new Promise((r) => setTimeout(r, 60)); } } };
  return s;
}

module.exports = { startServer, PY };
