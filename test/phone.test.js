// Tests for the phone view's two guards, with a made-up token and phone-view/server.py on 127.0.0.1:
// Claude HQ sends only to a Tailscale address (loopback only for a dev instance), and the server refuses any
// Host header it does not know. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { startServer } = require('./helpers/phone-server');
const { createPhone, tailnetIp, destinationOk } = require('../src/phone');

test('which addresses count as the tailnet', () => {
  assert.ok(tailnetIp('100.64.0.1') && tailnetIp('100.127.255.254') && tailnetIp('100.100.1.2'));
  assert.ok(!tailnetIp('100.63.255.255') && !tailnetIp('100.128.0.1') && !tailnetIp('192.168.1.10') && !tailnetIp('127.0.0.1'));
  assert.ok(tailnetIp('fd7a:115c:a1e0::1') && !tailnetIp('fe80::1'));
  assert.ok(destinationOk(new URL('https://hq-phone.example.ts.net/'), '203.0.113.5', false), 'https *.ts.net is fine as it is');
  assert.ok(!destinationOk(new URL('http://hq-phone.example.ts.net/'), '203.0.113.5', false), 'plain http needs a tailnet address');
  assert.ok(!destinationOk(new URL('http://localhost/'), '127.0.0.1', false));
  assert.ok(destinationOk(new URL('http://localhost/'), '127.0.0.1', true));
});

const PY = ['python', 'python3'].find((p) => { try { return spawnSync(p, ['--version']).status === 0; } catch { return false; } });
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const get = (port, host) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: '/data.json', headers: { Host: host } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
});

test('server.py refuses unknown Host headers; Claude HQ refuses non-tailnet addresses', { skip: !PY, timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-phone-'));
  const tokenFile = path.join(dir, 'token');
  const token = 'made-up-test-token-' + 'x'.repeat(16);
  fs.writeFileSync(tokenFile, token);
  const port = await freePort();
  const srv = spawn(PY, [path.join(__dirname, '..', 'phone-view', 'server.py')], {
    env: { ...process.env, HQ_PHONE_BIND: '127.0.0.1', HQ_PHONE_PORT: String(port), HQ_PHONE_DATA: dir, HQ_PHONE_TOKEN_FILE: tokenFile },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('server did not start')), 15000);
      srv.stderr.on('data', (d) => { if (/listening on/.test(String(d))) { clearTimeout(t); resolve(); } });
    });
    assert.strictEqual(await get(port, `127.0.0.1:${port}`), 200);
    assert.strictEqual(await get(port, 'hq-phone'), 200);
    // only the names it was given: any other *.ts.net name can belong to somebody else
    for (const h of ['hq-phone.example.ts.net', 'evil.ts.net', 'hq-phone.evil.example']) assert.strictEqual(await get(port, h), 421, h);
    assert.strictEqual(await get(port, 'attacker.example.com'), 421);
    assert.strictEqual(await get(port, `attacker.example.com:${port}`), 421);

    const logs = [];
    const snap = () => ({ v: 1, board: [], running: [], lessons: [] });
    const cfg = (url) => async () => ({ url, token });
    // the real app: a loopback address is refused before anything is sent (literal IP and a name)
    for (const url of [`http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
      logs.length = 0;
      await createPhone({ log: (...a) => logs.push(a.join(' ')), snapshot: snap, config: cfg(url) }).tick(true);
      assert.ok(logs.some((l) => /does not lead to a Tailscale address/.test(l)), logs.join('\n'));
      assert.ok(!logs.some((l) => l.includes(token)), 'the token is never logged');
    }
    // a dev instance may send to loopback
    logs.length = 0;
    await createPhone({ log: (...a) => logs.push(a.join(' ')), snapshot: snap, config: cfg(`http://127.0.0.1:${port}`), allowLoopback: true }).tick(true);
    assert.ok(logs.some((l) => /connected/.test(l)), logs.join('\n'));
  } finally {
    srv.kill();
  }
});

test('the machine\'s full name works once it is listed', { skip: !PY, timeout: 30000 }, async (t) => {
  const s = await startServer(t, null, undefined, { HQ_PHONE_HOSTS: 'hq-phone,hq-phone.example.ts.net' });
  for (const [h, code] of [['hq-phone', 200], ['HQ-Phone.example.ts.net.', 200], ['hq-phone.example.ts.net:80', 200], [`127.0.0.1:${s.port}`, 200], ['other.example.ts.net', 421]]) assert.strictEqual(await get(s.port, h), code, h);
});
