#!/usr/bin/env python3
"""Claude HQ phone view: a tiny web page that shows the latest snapshot Claude HQ sent, and hands Claude HQ what the
manager presses on it.

Claude HQ on the PC calls (Authorization: Bearer <token>):
- POST /api/snapshot   a JSON snapshot of the Board, the to-do list, Running, waiting lessons and the plan usage
- POST /api/heartbeat  "the PC is still on", without content
- POST /api/poll       "what did the phone ask?": held open until something is asked (20 s at most); brings the results
                       of what it did. Claude HQ always calls out, nothing ever connects to the PC.
The page (index.html + app.js) calls:
- GET  /data.json      the snapshot, how long ago Claude HQ last asked, and whether this phone has a pairing cookie
- POST /api/ask        one thing to do or to read: { id, do, ... }, id made up by the page (128 random bits)
- POST /api/answer     { id }: what became of it (held open until it changes, 10 s at most)

This server decides nothing. What can be asked, whether the phone is paired, whether it ran already: all of that is
checked in Claude HQ (src/phone-actions.js). The server only
- refuses a request that does not come from its own page (Origin, Content-Type; the cookie is SameSite=Strict, HttpOnly),
- refuses when Claude HQ is not asking for work (the PC is off), and drops an ask nobody took within EXPIRE_S,
- keeps asks and answers in memory only, for a few minutes; a note's text and a new pairing only until handed over.

It listens on ONE address only: by default the machine's Tailscale IPv4 address (`tailscale ip -4`), so the page is
reachable over the tailnet and never from the public internet. It never falls back to 0.0.0.0.
Standard library only; the snapshot and two timestamps are kept on disk so a restart shows the last state.

Settings (environment):
  HQ_PHONE_BIND        "tailscale" (default) or an explicit IPv4 address (e.g. 127.0.0.1 for a local test)
  HQ_PHONE_PORT        default 80
  HQ_PHONE_DATA        folder for snapshot.json / meta.json (default: $STATE_DIRECTORY or ./data)
  HQ_PHONE_TOKEN_FILE  file holding the token (default: $CREDENTIALS_DIRECTORY/token)
  HQ_PHONE_HOSTS       host names the page may be opened by, comma separated (default "hq-phone"); the listening
                       address always works. To use the machine's full name, list it too:
                       "hq-phone,hq-phone.<your tailnet>.ts.net". Any other Host header is refused (421), so a web page
                       elsewhere cannot reach /data.json by pointing its own name at this address (DNS rebinding).
"""
import hmac
import json
import os
import re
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

MAX_ASK = 8 * 1024      # one ask from the phone
MAX_WAITING = 20        # asks without an answer yet
MAX_KEPT = 500          # asks in memory, with the answered ones
EXPIRE_S = 60           # an ask Claude HQ did not take by then is dropped (Claude HQ checks the age again itself)
KEEP_S = 600            # an answer stays this long, for a page that was closed meanwhile
PRIVATE_S = 60          # ... a note's text or a new pairing at most this long
POLL_S, ANSWER_S = 20, 10
PC_GONE_S = 45          # Claude HQ has not asked for work for this long: the PC is off, asleep, or Claude HQ is closed
COOKIE = 'hqphone'
COOKIE_AGE = 400 * 24 * 3600
ID_RE = re.compile(r'^[0-9a-f]{32}$')
TOKEN_RE = re.compile(r'^[A-Za-z0-9_-]{20,100}$')
news = threading.Condition(lock)  # an ask came in, or an answer
asks = {}               # id -> { from, at, state: sent / taken / done / expired, body, cookie, answer, doneAt } (monotonic times)
last_poll = None        # monotonic time Claude HQ last asked for work


def tidy(now):
    # with the lock held: drop what is too old
    for i, a in list(asks.items()):
        if a['state'] == 'sent' and now - a['at'] > EXPIRE_S:
            a.update(state='expired', body=None, doneAt=now)
        done = a.get('doneAt')
        answer = a.get('answer') or {}
        if done is not None and now - done > (PRIVATE_S if answer.get('private') or answer.get('token') else KEEP_S):
            del asks[i]
        elif done is None and now - a['at'] > KEEP_S:
            del asks[i]


def pc_there(now):
    return last_poll is not None and now - last_poll < PC_GONE_S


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
    return bool(h) and (h == bound or h in HOSTS)


class Handler(BaseHTTPRequestHandler):
    server_version = 'hq-phone'
    bound = ''  # the address the server listens on (set in main)
    sys_version = ''
    timeout = 15
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):  # no per-request log lines: keep the journal small
        pass

    def send(self, code, body=b'', ctype='application/json', cookie=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        if self.close_connection:
            self.send_header('Connection', 'close')  # or the browser sends its next request into a closed connection
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', CSP)
        if cookie is not None:
            https = (self.headers.get('Origin') or '').lower().startswith('https:')  # over http the tailnet itself encrypts
            self.send_header('Set-Cookie', '%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Strict%s' % (
                COOKIE, cookie, COOKIE_AGE if cookie else 0, '; Secure' if https else ''))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def do_HEAD(self):
        self.do_GET()

    def wrong_host(self):
        if host_ok(self.headers.get('Host'), Handler.bound):
            return False
        log('refused', self.command, 'with Host', repr((self.headers.get('Host') or '')[:80]), 'from', self.client_address[0])
        self.refuse(421, 'wrong host')
        return True

    def cookie(self):
        for part in (self.headers.get('Cookie') or '').split(';'):
            k, _, v = part.strip().partition('=')
            if k == COOKIE and TOKEN_RE.match(v):
                return v
        return ''

    def own_page(self):
        # Only the page this server handed out may ask. A browser always sends Origin with a POST, and no other website
        # can set it. The port counts too: other services on this machine are "the same site" for a cookie.
        origin = (self.headers.get('Origin') or '').strip().lower()
        host = (self.headers.get('Host') or '').strip().lower()
        site = (self.headers.get('Sec-Fetch-Site') or 'same-origin').strip().lower()
        ctype = (self.headers.get('Content-Type') or '').split(';')[0].strip().lower()
        if host and origin in ('http://' + host, 'https://' + host) and site == 'same-origin' and ctype == 'application/json':
            return True
        log('refused', self.path.split('?', 1)[0][:40], 'from another page: Origin', repr(origin[:80]), 'from', self.client_address[0])
        self.refuse(403, 'not from this page')
        return False

    def refuse(self, code, error):
        # read what is left of a small request first: closing with unread bytes can throw the answer away
        self.close_connection = True
        try:
            n = int(self.headers.get('Content-Length', '0'))
            if 0 < n <= 65536:
                self.rfile.read(n)
        except (ValueError, OSError):
            pass
        self.send(code, json.dumps({'error': error}))

    def read_body(self, limit):
        # the request body, or None (answered already)
        try:
            n = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            n = -1
        if n < 0 or n > limit:
            self.refuse(413, 'too large')
            return None
        return self.rfile.read(n) if n else b''

    def phone_post(self, path):
        if not self.own_page():
            return
        body = self.read_body(MAX_ASK)
        if body is None:
            return
        try:
            q = json.loads(body)
            if not isinstance(q, dict) or not isinstance(q.get('id'), str) or not ID_RE.fullmatch(q['id']):
                raise ValueError  # Claude HQ skips any other id, and the ask would block a place until it expires
        except (ValueError, RecursionError):
            return self.send(400, '{"error":"bad request"}')
        return self.ask(q) if path == '/api/ask' else self.answer(q)

    def ask(self, q):
        i, now = q.pop('id'), time.monotonic()
        with news:
            tidy(now)
            if i not in asks:  # the page sends it again when it got no reply: one id is one ask
                if not pc_there(now):
                    return self.send(503, '{"error":"pc"}')
                # one address gets a third of the places, so a stranger's device can't block the manager's phone. One that
                # was taken and never answered (Claude HQ was closed) holds a place only until it expires
                who = self.client_address[0]
                waiting = [a['from'] for a in asks.values() if a['state'] in ('sent', 'taken') and now - a['at'] <= EXPIRE_S]
                kept = [a['from'] for a in asks.values()]
                if any(len(x) >= most or x.count(who) >= most // 3 for x, most in ((waiting, MAX_WAITING), (kept, MAX_KEPT))):
                    return self.send(429, '{"error":"too many"}')
                asks[i] = {'from': who, 'at': now, 'state': 'sent', 'body': q, 'cookie': self.cookie()}
                news.notify_all()
            state = asks[i]['state']
        return self.send(200, json.dumps({'state': state}))

    def answer(self, q):
        i, end = q['id'], time.monotonic() + ANSWER_S
        with news:
            while True:
                now = time.monotonic()
                tidy(now)
                a = asks.get(i)
                if a is None:
                    return self.send(404, '{"state":"unknown"}')
                if a['state'] in ('done', 'expired') or now >= end:
                    break
                news.wait(min(end - now, 5))
            out, answer = {'state': a['state']}, a.get('answer')
            if answer is not None:
                out['answer'] = {k: v for k, v in answer.items() if k not in ('token', 'private')}
                if answer.get('private') or answer.get('token'):
                    del asks[i]  # a note's text, or a new pairing: handed over once
        cookie = None
        if answer is not None and TOKEN_RE.match(str(answer.get('token') or '')):
            cookie = answer['token']
        elif answer is not None and answer.get('unpaired') and self.cookie():
            cookie = ''  # Claude HQ does not know this phone (any more)
        return self.send(200, json.dumps(out), cookie=cookie)

    def poll(self, body):
        # Claude HQ: here are the results, what is next?
        global last_poll
        try:
            q = json.loads(body or b'{}')
            results = q.get('results') or []
            wait = min(POLL_S, max(0, float(q.get('wait', POLL_S))))
            if not all(isinstance(r, dict) and isinstance(r.get('id'), str) for r in results):
                raise ValueError
        except (ValueError, TypeError, AttributeError, RecursionError):
            return self.send(400, '{"error":"bad poll"}')
        end = time.monotonic() + wait
        with news:
            last_poll = time.monotonic()  # when it asked, not when the wait ends: it may be gone by then
            for r in results:
                a = asks.get(r.pop('id'))
                if a is not None and a['state'] != 'done':
                    a.update(state='done', answer=r, body=None, cookie='', doneAt=time.monotonic())
            news.notify_all()
            while True:
                now = time.monotonic()
                tidy(now)
                # also one that was handed over without a result: the reply may have got lost. Claude HQ runs each id once.
                out = [{'id': i, 'age': int((now - a['at']) * 1000), 'cookie': a['cookie'], 'ask': a['body']}
                       for i, a in asks.items() if a['state'] in ('sent', 'taken') and now - a['at'] <= EXPIRE_S]
                if out or now >= end:
                    break
                news.wait(end - now)
            for o in out:
                asks[o['id']]['state'] = 'taken'
        return self.send(200, json.dumps({'ok': True, 'asks': out}))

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
                there = pc_there(time.monotonic())
            body = b'{"now":%d,"lastContact":%s,"changedAt":%s,"pc":%s,"paired":%s,"snapshot":%s}' % (
                int(time.time() * 1000), json.dumps(m.get('lastContact')).encode(),
                json.dumps(m.get('changedAt')).encode(), json.dumps(there).encode(),
                json.dumps(bool(self.cookie())).encode(), snap or b'null')
            return self.send(200, body)
        self.send(404, '{"error":"not found"}')

    def do_POST(self):
        global snapshot
        if self.wrong_host():
            return
        path = self.path.split('?', 1)[0]
        if path in ('/api/ask', '/api/answer'):
            return self.phone_post(path)
        if path not in ('/api/snapshot', '/api/heartbeat', '/api/poll'):
            return self.refuse(404, 'not found')
        auth = self.headers.get('Authorization', '')
        given = auth[7:].strip().encode() if auth.startswith('Bearer ') else b''
        if not hmac.compare_digest(given, TOKEN):
            log('refused', path, 'from', self.client_address[0], '(bad or missing token)')
            return self.refuse(401, 'bad token')
        body = self.read_body(MAX_BODY)
        if body is None:
            return
        if path == '/api/poll':
            return self.poll(body)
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
        except (ValueError, RecursionError) as e:
            return self.send(400, json.dumps({'error': 'bad snapshot: ' + str(e)[:80]}))
        raw = json.dumps(obj, separators=(',', ':')).encode()
        with lock:
            write_atomic(SNAP, raw)
            snapshot = raw
            meta['lastContact'] = now
            meta['changedAt'] = now
            save_meta()
        return self.send(200, '{"ok":true}')


class Server(ThreadingHTTPServer):
    request_queue_size = 64  # several connections are held open now, and 5 waiting ones are soon full
    said = 0.0

    def handle_error(self, request, client_address):
        # A connection that broke off, or one too many for TasksMax: it is closed and the server goes on. One short line
        # in 10 seconds, not an error trace for each.
        now = time.monotonic()
        if now - Server.said > 10:
            Server.said = now
            log('a connection failed:', sys.exc_info()[0].__name__)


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
            srv = Server((addr, PORT), Handler)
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
