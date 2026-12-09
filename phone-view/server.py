#!/usr/bin/env python3
"""Claude HQ phone view: a tiny, view-only web page that shows the latest snapshot Claude HQ sent.

- POST /api/snapshot  (Authorization: Bearer <token>)  a JSON snapshot of the Board, Running register and waiting lessons
- POST /api/heartbeat (Authorization: Bearer <token>)  "the PC is still on", without content
- GET  /              the page (index.html + app.js), which polls GET /data.json

It listens on ONE address only: by default the machine's Tailscale IPv4 address (`tailscale ip -4`), so the page is
reachable over the tailnet and never from the public internet. It never falls back to 0.0.0.0.
Standard library only; the snapshot and two timestamps are kept on disk so a restart shows the last state.

Settings (environment):
  HQ_PHONE_BIND        "tailscale" (default) or an explicit IPv4 address (e.g. 127.0.0.1 for a local test)
  HQ_PHONE_PORT        default 80
  HQ_PHONE_DATA        folder for snapshot.json / meta.json (default: $STATE_DIRECTORY or ./data)
  HQ_PHONE_TOKEN_FILE  file holding the token (default: $CREDENTIALS_DIRECTORY/token)
  HQ_PHONE_HOSTS       host names the page may be opened by, comma separated (default "hq-phone"); the listening
                       address and any *.ts.net name are always accepted. Any other Host header is refused (421), so a
                       web page elsewhere cannot reach /data.json by pointing its own name at this address (DNS rebinding).
"""
import hmac
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_BODY = 2 * 1024 * 1024  # a real snapshot is far smaller (tens of KB)
DATA = os.environ.get('HQ_PHONE_DATA') or os.environ.get('STATE_DIRECTORY') or os.path.join(HERE, 'data')
PORT = int(os.environ.get('HQ_PHONE_PORT') or 80)
BIND = os.environ.get('HQ_PHONE_BIND') or 'tailscale'
TOKEN_FILE = os.environ.get('HQ_PHONE_TOKEN_FILE') or os.path.join(os.environ.get('CREDENTIALS_DIRECTORY', ''), 'token')
HOSTS = {h.strip().lower().rstrip('.') for h in (os.environ.get('HQ_PHONE_HOSTS') or 'hq-phone').split(',') if h.strip()}

os.makedirs(DATA, exist_ok=True)
SNAP = os.path.join(DATA, 'snapshot.json')
META = os.path.join(DATA, 'meta.json')
lock = threading.Lock()


def log(*a):
    print(time.strftime('%Y-%m-%d %H:%M:%S'), *a, file=sys.stderr, flush=True)


def read_token():
    with open(TOKEN_FILE, 'r', encoding='utf-8') as f:
        t = f.read().strip()
    if len(t) < 24:
        raise SystemExit('token file is missing or too short')
    return t.encode()


TOKEN = read_token()


def load(p, default):
    try:
        with open(p, 'rb') as f:
            return f.read() if p == SNAP else json.loads(f.read())
    except (OSError, ValueError):
        return default


def write_atomic(p, data):
    tmp = p + '.tmp'
    with open(tmp, 'wb') as f:
        f.write(data)
    os.replace(tmp, p)


meta = load(META, {}) or {}
snapshot = load(SNAP, None)  # raw bytes of the last snapshot JSON


def save_meta():
    write_atomic(META, json.dumps(meta).encode())


PAGES = {'/': ('index.html', 'text/html; charset=utf-8'), '/index.html': ('index.html', 'text/html; charset=utf-8'),
         '/app.js': ('app.js', 'text/javascript; charset=utf-8')}
CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"


def host_name(header):
    # the Host header without its port, lower case, no trailing dot; '' if missing or malformed
    h = (header or '').strip().lower()
    if h.startswith('['):
        end = h.find(']')
        return h[1:end] if end > 0 else ''
    if h.count(':') == 1:
        h, port = h.split(':')
        if not port.isdigit():
            return ''
    return h.rstrip('.')


def host_ok(header, bound):
    h = host_name(header)
    return bool(h) and (h == bound or h in HOSTS or h.endswith('.ts.net'))


class Handler(BaseHTTPRequestHandler):
    server_version = 'hq-phone'
    bound = ''  # the address the server listens on (set in main)
    sys_version = ''
    timeout = 15
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):  # no per-request log lines: keep the journal small
        pass

    def send(self, code, body=b'', ctype='application/json'):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', CSP)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def do_HEAD(self):
        self.do_GET()

    def wrong_host(self):
        if host_ok(self.headers.get('Host'), Handler.bound):
            return False
        log('refused', self.command, 'with Host', repr((self.headers.get('Host') or '')[:80]), 'from', self.client_address[0])
        self.send(421, '{"error":"wrong host"}')
        return True

    def do_GET(self):
        if self.wrong_host():
            return
        path = self.path.split('?', 1)[0]
        if path in PAGES:
            name, ctype = PAGES[path]
            try:
                with open(os.path.join(HERE, name), 'rb') as f:
                    return self.send(200, f.read(), ctype)
            except OSError:
                return self.send(500, '{"error":"page missing"}')
        if path == '/data.json':
            with lock:
                snap, m = snapshot, dict(meta)
            body = b'{"now":%d,"lastContact":%s,"changedAt":%s,"snapshot":%s}' % (
                int(time.time() * 1000), json.dumps(m.get('lastContact')).encode(),
                json.dumps(m.get('changedAt')).encode(), snap or b'null')
            return self.send(200, body)
        self.send(404, '{"error":"not found"}')

    def do_POST(self):
        global snapshot
        if self.wrong_host():
            return
        path = self.path.split('?', 1)[0]
        if path not in ('/api/snapshot', '/api/heartbeat'):
            return self.send(404, '{"error":"not found"}')
        auth = self.headers.get('Authorization', '')
        given = auth[7:].strip().encode() if auth.startswith('Bearer ') else b''
        if not hmac.compare_digest(given, TOKEN):
            log('refused', path, 'from', self.client_address[0], '(bad or missing token)')
            self.close_connection = True
            return self.send(401, '{"error":"bad token"}')
        try:
            n = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            n = -1
        if n < 0 or n > MAX_BODY:
            self.close_connection = True
            return self.send(413, '{"error":"too large"}')
        body = self.rfile.read(n) if n else b''
        now = int(time.time() * 1000)
        if path == '/api/heartbeat':
            with lock:
                meta['lastContact'] = now
                save_meta()
                has = snapshot is not None
            return self.send(200, json.dumps({'ok': True, 'hasSnapshot': has}))
        try:
            obj = json.loads(body)
            if not isinstance(obj, dict) or obj.get('v') != 1:
                raise ValueError('not a v1 snapshot')
        except ValueError as e:
            return self.send(400, json.dumps({'error': 'bad snapshot: ' + str(e)[:80]}))
        raw = json.dumps(obj, separators=(',', ':')).encode()
        with lock:
            write_atomic(SNAP, raw)
            snapshot = raw
            meta['lastContact'] = now
            meta['changedAt'] = now
            save_meta()
        return self.send(200, '{"ok":true}')


def tailscale_ip(wait_s=180):
    end = time.time() + wait_s
    while True:
        try:
            out = subprocess.run(['tailscale', 'ip', '-4'], capture_output=True, text=True, timeout=10).stdout.split()
            if out and out[0].startswith('100.'):
                return out[0]
        except (OSError, subprocess.SubprocessError):
            pass
        if time.time() > end:
            raise SystemExit('no Tailscale IPv4 address (is tailscaled up and logged in?); not listening anywhere else')
        time.sleep(3)


def main():
    addr = tailscale_ip() if BIND == 'tailscale' else BIND
    if addr in ('0.0.0.0', '', '::'):
        raise SystemExit('refusing to listen on all interfaces')
    end = time.time() + 120
    while True:  # right after boot the address can exist a moment before it is usable
        try:
            srv = ThreadingHTTPServer((addr, PORT), Handler)
            break
        except OSError as e:
            if time.time() > end:
                raise
            log('bind', addr, PORT, 'failed:', e, '- retrying')
            time.sleep(3)
    srv.daemon_threads = True
    Handler.bound = addr.lower()
    log('listening on', addr, 'port', PORT)
    srv.serve_forever()


if __name__ == '__main__':
    main()
