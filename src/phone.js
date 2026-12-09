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
const dns = require('dns');
const net = require('net');

const TICK_MS = 30_000;
const HEARTBEAT_MS = 120_000;
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 1_500_000; // the server takes 2 MB at most

// The snapshot and the token go out only to the manager's tailnet: the server's name must resolve to a Tailscale
// address (100.64.0.0/10, or fd7a:115c:a1e0::/48), checked inside the request's own DNS lookup so the address that
// is checked is the one connected to. If Tailscale's DNS is down, a short name like "hq-phone" could otherwise be
// answered by whatever network the PC is on. An https:// *.ts.net address is accepted as it is (TLS checks the
// server). Loopback only for a dev instance (allowLoopback).
function tailnetIp(ip) {
  ip = String(ip || '').replace(/^::ffff:/i, '');
  if (net.isIPv4(ip)) { const [a, b] = ip.split('.').map(Number); return a === 100 && b >= 64 && b <= 127; }
  return net.isIPv6(ip) && /^fd7a:115c:a1e0:/i.test(ip);
}
function loopbackIp(ip) { ip = String(ip || '').replace(/^::ffff:/i, ''); return ip === '::1' || /^127\./.test(ip); }
const NOT_TAILNET = 'HQ_PHONE_URL does not lead to a Tailscale address, so nothing was sent (is Tailscale on?)';
function destinationOk(u, ip, allowLoopback) {
  if (u.protocol === 'https:' && /\.ts\.net$/i.test(u.hostname.replace(/\.$/, ''))) return true;
  return tailnetIp(ip) || (!!allowLoopback && loopbackIp(ip));
}
// a dns.lookup for http.request that only hands over allowed addresses
function guardedLookup(u, allowLoopback) {
  return (host, opts, cb) => {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    dns.lookup(host, opts, (err, address, family) => {
      if (err) return cb(err);
      if (Array.isArray(address)) {
        const ok = address.filter((a) => destinationOk(u, a.address, allowLoopback));
        return ok.length ? cb(null, ok) : cb(new Error(NOT_TAILNET));
      }
      return destinationOk(u, address, allowLoopback) ? cb(null, address, family) : cb(new Error(NOT_TAILNET));
    });
  };
}

function createPhone({ log, snapshot, config, allowLoopback = false }) {
  let timer = null, busy = false, lastHash = null, lastOk = 0, failing = null, offLogged = false, connected = false;

  function post(url, token, path, body) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(path, url.endsWith('/') ? url : url + '/'); } catch { return reject(new Error('HQ_PHONE_URL is not a valid URL')); }
      if (!/^https?:$/.test(u.protocol)) return reject(new Error('HQ_PHONE_URL must start with http:// or https://'));
      const lib = u.protocol === 'https:' ? https : http;
      const host = u.hostname.replace(/^\[|\]$/g, '');
      if (net.isIP(host) && !destinationOk(u, host, allowLoopback)) return reject(new Error(NOT_TAILNET)); // no lookup for a literal address
      const buf = Buffer.from(body || '');
      const req = lib.request(u, {
        method: 'POST', timeout: TIMEOUT_MS, lookup: guardedLookup(u, allowLoopback),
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

module.exports = { createPhone, tailnetIp, destinationOk };
