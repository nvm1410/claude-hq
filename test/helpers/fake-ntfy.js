// A stand-in for ntfy.sh on this PC: no test may send to the real one. It does what ntfy's server does (server/server.go and
// message/cache.go of binwiederhier/ntfy, read in December 2026) with the few requests Claude HQ makes:
//   POST /                  { topic, title, message, delay: "<unix seconds>", sequence_id }: a delay under 10 s or over
//                           3 days is refused; a message with the same sequence id that still waits is replaced
//   DELETE /<topic>/<sid>   takes a waiting one out, answers with a message_delete event, also when there was none
// `rang` is what a phone would have shown, in order. now(): its clock, for tests that move the time.
// mode: '' | 'refuse' (429) | 'error' (500) | 'login' (a page instead of an answer) | 'hang' (takes it, never answers)
//       | 'lost' (does it, then cuts the line, so the sender can't know) | 'down' (cuts the line, does nothing)
const http = require('http');

async function fakeNtfy({ now = Date.now, port = 0 } = {}) {
  const f = { mode: '', waiting: new Map(), rang: [], requests: [], now };
  const id = () => Math.random().toString(36).slice(2, 14);
  f.deliver = () => { for (const [k, m] of [...f.waiting]) if (m.time * 1000 <= f.now()) { f.waiting.delete(k); f.rang.push(m); } };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      f.deliver();
      const mode = f.mode, sec = Math.floor(f.now() / 1000);
      const out = (code, o) => { if (mode === 'hang') return; if (mode === 'lost') return req.socket.destroy(); res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      f.requests.push({ method: req.method, url: req.url, body: raw });
      if (mode === 'down') return req.socket.destroy();
      if (mode === 'refuse') return out(429, { code: 42901, http: 429, error: 'limit reached' });
      if (mode === 'error') return out(500, { code: 50001, http: 500, error: 'internal server error' });
      if (mode === 'login') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html>Welcome to the hotel</html>'); }
      const del = /^\/([-_A-Za-z0-9]{1,64})\/([-_A-Za-z0-9]{1,64})$/.exec(req.url);
      if (req.method === 'DELETE' && del) { f.waiting.delete(del[1] + '/' + del[2]); return out(200, { id: id(), sequence_id: del[2], time: sec, event: 'message_delete', topic: del[1] }); }
      let o; try { o = JSON.parse(raw); } catch { o = null; }
      if (req.method !== 'POST' || req.url !== '/' || !o || !/^[-_A-Za-z0-9]{1,64}$/.test(o.topic || '')) return out(400, { code: 40000, http: 400, error: 'bad request' });
      const m = { id: id(), sequence_id: o.sequence_id, time: sec, event: 'message', topic: o.topic, title: o.title, message: o.message };
      if (o.delay !== undefined) {
        const t = Number(o.delay);
        if (!Number.isInteger(t)) return out(400, { code: 40004, http: 400, error: 'invalid delay parameter: unable to parse delay' });
        if (t < sec + 10) return out(400, { code: 40005, http: 400, error: 'invalid delay parameter: too small' });
        if (t > sec + 3 * 86400) return out(400, { code: 40006, http: 400, error: 'invalid delay parameter: too large' });
        m.time = t;
      }
      const k = o.topic + '/' + (o.sequence_id || m.id);
      f.waiting.delete(k);
      if (o.delay !== undefined) f.waiting.set(k, m); else f.rang.push(m);
      out(200, m);
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  f.url = 'http://127.0.0.1:' + server.address().port;
  f.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return f;
}

module.exports = { fakeNtfy };
