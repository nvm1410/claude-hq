// Phone view: while the app is open, send a view-only snapshot (Board, Running register, lessons waiting for a
// decision) to the manager's own small server (phone-view/ in this repo), reachable only over Tailscale.
// Off until both keys exist in Keys: HQ_PHONE_URL (e.g. http://hq-phone) and HQ_PHONE_TOKEN.
// Every 30 s: the snapshot goes out only when it changed; otherwise a heartbeat at least every 2 minutes, so the page
// can tell "nothing happened" from "the PC is off". Requests are small, async, time out after 8 s and never overlap.
// hq.log gets one line when sending starts failing (and when the reason changes) and one when it works again;
// never the URL or the token.
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const TICK_MS = 30_000;
const HEARTBEAT_MS = 120_000;
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 1_500_000; // the server takes 2 MB at most

function createPhone({ log, snapshot, config }) {
  let timer = null, busy = false, lastHash = null, lastOk = 0, failing = null, offLogged = false, connected = false;

  function post(url, token, path, body) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(path, url.endsWith('/') ? url : url + '/'); } catch { return reject(new Error('HQ_PHONE_URL is not a valid URL')); }
      if (!/^https?:$/.test(u.protocol)) return reject(new Error('HQ_PHONE_URL must start with http:// or https://'));
      const lib = u.protocol === 'https:' ? https : http;
      const buf = Buffer.from(body || '');
      const req = lib.request(u, {
        method: 'POST', timeout: TIMEOUT_MS,
        headers: { 'Content-Type': 'application/json', 'Content-Length': buf.length, Authorization: 'Bearer ' + token },
      }, (res) => {
        let out = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { if (out.length < 4000) out += d; });
        res.on('end', () => {
          if (res.statusCode === 200) { try { resolve(JSON.parse(out)); } catch { resolve({}); } }
          else reject(new Error(res.statusCode === 401 ? 'the server refused the token (check HQ_PHONE_TOKEN)' : 'server answered HTTP ' + res.statusCode));
        });
      });
      req.on('timeout', () => req.destroy(new Error(`no answer within ${TIMEOUT_MS / 1000} s (PC or server off Tailscale?)`)));
      req.on('error', reject);
      req.end(buf);
    });
  }
  // error messages can carry the address (ECONNREFUSED 100.x.y.z:80); keep only the reason
  const reason = (e) => String((e && (e.code || e.message)) || e).replace(/\d{1,3}(\.\d{1,3}){3}(:\d+)?/g, '<address>').slice(0, 160);

  async function tick(force) {
    if (busy) return;
    busy = true;
    try {
      const cfg = await config();
      if (!cfg) { if (!offLogged) { log('phone view: off (no HQ_PHONE_URL / HQ_PHONE_TOKEN in Keys)'); offLogged = true; } lastHash = null; return; }
      offLogged = false;
      const body = JSON.stringify(snapshot());
      const hash = crypto.createHash('sha256').update(body).digest('hex');
      const now = Date.now();
      if (hash !== lastHash || force) {
        if (body.length > MAX_BYTES) throw new Error(`snapshot too large (${body.length} bytes)`);
        // sentAt lets the page line up the PC's clock with its own; it is left out of the hash
        await post(cfg.url, cfg.token, 'api/snapshot', body.replace(/^\{/, `{"sentAt":${now},`));
        lastHash = hash;
      } else if (now - lastOk >= HEARTBEAT_MS - 1000) {
        const r = await post(cfg.url, cfg.token, 'api/heartbeat', '');
        if (r && r.hasSnapshot === false) lastHash = null; // the server lost it: send it again next time
      } else return;
      lastOk = now;
      if (failing) { log('phone view: sending works again'); failing = null; connected = true; }
      else if (!connected) { log('phone view: connected'); connected = true; }
    } catch (e) {
      const why = reason(e);
      if (failing !== why) { log('phone view: sending failed:', why); failing = why; }
    } finally { busy = false; }
  }

  function start() {
    if (timer) return;
    setTimeout(() => tick(true), 5000); // after the window is up
    timer = setInterval(() => tick(false), TICK_MS);
    if (timer.unref) timer.unref();
  }
  function stop() { clearInterval(timer); timer = null; }
  return { start, stop, tick };
}

module.exports = { createPhone };
