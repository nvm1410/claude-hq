// Push messages for due reminders (src/reminders.js) through ntfy.sh, a free service with an app for Android and iPhone.
//
// Reminders of the next three days are handed over in advance (ntfy's "scheduled delivery"), so the phone rings on time also
// when this PC is off. ntfy keeps one message for each due minute, known by a number that comes from that minute (its
// "sequence ID"): sending it again replaces the one that waits there, and DELETE takes it out before it is delivered. So
// after a tick, a change, "later" or "skip", `sync` compares what should ring with what lies there and puts it right.
// Read in ntfy's docs (publish: scheduled delivery, updating and deleting scheduled messages) and in its server's source.
//
// - One message for a due minute, one for everything that ntfy could not be given in time. Never a second for the same one.
// - What is about to be sent is written down first. An answer that never came counts as "not sure": before the due time it
//   is sent again under the same number, which changes nothing on the phone.
// - Nothing here can hold up or lose a reminder: this module only reads them. A failure is one line in the section.
// - The topic is the only secret: whoever knows it reads the messages. It is encrypted on the disk, and goes to the
//   window only when the manager opens the steps for the phone. Never into the log, an error, a tool's answer or the
//   phone page.
// - A dev instance and the tests send to a stand-in on this PC or not at all (serverFor).
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');
const D = require('./reminder-dates');

const NTFY = 'https://ntfy.sh';
const HORIZON = 70 * 36e5;  // ntfy takes up to three days
const AHEAD = 20;           // so many are handed over at most, the soonest first
const TOO_CLOSE = 15_000;   // ntfy refuses less than 10 s: such a one is sent when it is due
const GAP = 1200, TIMEOUT = 15_000, DAY_MAX = 100, DAY_MAX_CANCEL = 160; // ntfy.sh: 250 messages a day, 60 at once
const WAITS = [30, 60, 120, 300, 300, 900].map((s) => s * 1000), GIVE_UP = 24 * 36e5;
const BYTES = 3500;         // a longer one would arrive as a file

// where messages go: ntfy.sh, but from a dev instance only to a stand-in on this PC, else nowhere
const serverFor = (dev, env = {}) => (!dev ? NTFY : /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(env.HQ_DEV_NTFY || '') ? env.HQ_DEV_NTFY : '');

// at most `max` bytes, cut at a line or a letter
function fit(lines, max = BYTES) {
  const size = (s) => Buffer.byteLength(s, 'utf8');
  if (size(lines.join('\n')) <= max) return lines.join('\n');
  const out = [];
  for (const l of lines) { if (size([...out, l].join('\n')) > max - 20) break; out.push(l); }
  if (out.length) return [...out, `and ${lines.length - out.length} more`].join('\n');
  let s = lines[0]; while (size(s) > max - 4) s = s.slice(0, -20);
  return s + '…';
}
// what the phone shows. list: due at one minute, or (late) everything that could not be handed over in time
function message(list, mode, late, now) {
  const n = list.length, one = list[0], when = (x) => (x.day === D.localDay(now) ? '' : D.dayText(x.day) + ', ') + x.time;
  if (mode === 'short') return { title: 'Claude HQ', message: n === 1 ? 'A reminder is due.' : `${n} reminders are due.` };
  if (n === 1) return { title: late ? `Reminder, was due ${when(one)}` : `Reminder, ${one.time}`, message: fit([one.text]) };
  return { title: late ? `${n} reminders came due` : `${n} reminders, ${one.time}`, message: fit(list.map((x) => `- ${x.text}${late ? ` (${when(x)})` : ''}`)) };
}

function createPush(dataDir, { server, reminders, encrypt, decrypt, log = () => {}, now = Date.now, fetch: ask = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)), onChange = () => {} }) {
  const FILE = path.join(dataDir, 'reminder-push.json'), COPY = path.join(dataDir, 'reminder-push.last-good.json');
  // sent: due second -> { h: what it says (a hash), s: 'sent' | 'unsure', keys: of the reminders in it }
  // told: key -> when, for each due reminder that a message went out for
  let st = { version: 1, on: false, mode: 'full', enc: '', since: 0, sent: {}, told: {}, late: null, day: '', count: 0 };
  let topic = '', problem = null, fails = 0, blockedUntil = 0, running = null, again = false, stopped = false, timer = null;

  // ------------------------------------------------------------ file
  const isValid = (o) => !!o && typeof o === 'object' && typeof o.on === 'boolean' && !!o.sent && typeof o.sent === 'object' && !!o.told && typeof o.told === 'object';
  let got = loadJson(FILE, { log, isValid });
  const locked = got.status === 'unreadable', broken = got.status !== 'ok' && got.status !== 'missing';
  if (got.status !== 'ok') got = loadJson(COPY, { log, isValid });
  if (got.status === 'ok') {
    const o = got.data;
    st = { ...st, on: o.on, mode: o.mode === 'short' ? 'short' : 'full', enc: typeof o.enc === 'string' ? o.enc : '', since: Number(o.since) || 0, day: String(o.day || ''), count: Number(o.count) || 0 };
    for (const [k, v] of Object.entries(o.sent)) if (/^\d{9,11}$/.test(k) && v && typeof v.h === 'string' && Array.isArray(v.keys)) st.sent[k] = { h: v.h, s: v.s === 'sent' ? 'sent' : 'unsure', keys: v.keys.filter((x) => typeof x === 'string') };
    for (const [k, v] of Object.entries(o.told)) if (Number.isFinite(v)) st.told[k] = v;
    if (o.late && typeof o.late.sid === 'string') st.late = { sid: o.late.sid, first: Number(o.late.first) || 0 };
  } else if (broken) problem = { text: 'The settings for push messages could not be read, so they are off. Switch them on again.', at: now() };
  let saveFailed = false;
  function save() {
    if (locked) return;
    try { const t = JSON.stringify(st, null, 1); atomicWrite(FILE, t); atomicWrite(COPY, t); saveFailed = false; }
    catch (e) { if (!saveFailed) log('push: not saved,', e.message); saveFailed = true; }
  }

  // ------------------------------------------------------------ one request
  const said = (e) => { const c = (e && ((e.cause && e.cause.code) || e.name)) || ''; return /Timeout|Abort/.test(c) ? 'ntfy.sh did not answer' : 'no connection to ntfy.sh'; }; // never e.message: it can hold the address
  async function request(method, sid, body) {
    const day = D.localDay(now()); if (st.day !== day) { st.day = day; st.count = 0; }
    st.count++;
    let res, text;
    try {
      res = method === 'DELETE'
        ? await ask(`${server}/${topic}/${sid}`, { method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) })
        : await ask(server + '/', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic, sequence_id: sid, ...body }) });
      text = await res.text();
    } catch (e) { return { ok: false, why: said(e) }; }
    if (res.status === 429) return { ok: false, why: 'ntfy.sh takes no more messages for now', slow: true };
    if (!res.ok) return { ok: false, why: `ntfy.sh answered with an error (${res.status})` };
    let o = null; try { o = JSON.parse(text); } catch {}
    // a hotel's login page also answers 200: only ntfy's own answer about this very message counts
    const right = o && o.topic === topic && o.sequence_id === sid && o.event === (method === 'DELETE' ? 'message_delete' : 'message') && (!body || !body.delay || String(o.time) === body.delay);
    return right ? { ok: true } : { ok: false, why: 'the answer did not come from ntfy.sh. Is this a network with a login page?' };
  }

  // ------------------------------------------------------------ what should ring, and what lies at ntfy
  const sidOf = (sec) => 'r' + sec, hash = (m) => crypto.createHash('sha256').update(JSON.stringify([m.title, m.message])).digest('base64url').slice(0, 16);
  function wanted(t) {
    const all = new Map();
    if (st.on) for (const x of reminders.upcoming(t + HORIZON)) { const k = String(x.at / 1000); if (!all.has(k)) all.set(k, []); all.get(k).push(x); }
    return all;
  }
  // a due minute that has passed: what ntfy surely had is told; what was not sure is sent now, if it is still due
  function passed(t) {
    for (const [k, v] of Object.entries(st.sent)) if (Number(k) * 1000 <= t) { if (v.s === 'sent') for (const key of v.keys) st.told[key] = Number(k) * 1000; delete st.sent[k]; }
    const due = new Set(reminders.dues().map((d) => d.key));
    for (const [k, at] of Object.entries(st.told)) if (!due.has(k) && t - at > 40 * 864e5) delete st.told[k];
  }
  const unpushed = () => (st.on ? reminders.dues().filter((d) => d.at >= st.since && !(d.key in st.told)) : []);
  function nextStep() {
    const t = now(); passed(t);
    const want = wanted(t), n = st.day === D.localDay(t) ? st.count : 0;
    // first what must not ring: a message about something that is done is worse than none
    if (n < DAY_MAX_CANCEL) for (const k of Object.keys(st.sent)) if (!want.has(k)) return { do: 'cancel', k };
    const full = n >= DAY_MAX, late = unpushed(); if (late.length) return full ? { do: 'full' } : { do: 'late', late };
    for (const [k, list] of [...want].slice(0, AHEAD)) {
      if (Number(k) * 1000 < t + TOO_CLOSE) continue;
      const m = message(list, st.mode, false, Number(k) * 1000), h = hash(m), have = st.sent[k];
      if (!have || have.h !== h || have.s !== 'sent') return full ? { do: 'full' } : { do: 'put', k, m, h, keys: list.map((x) => x.key) };
    }
    return null;
  }
  async function step(s) {
    if (s.do === 'cancel') { const r = await request('DELETE', sidOf(s.k)); if (r.ok) delete st.sent[s.k]; return r; }
    if (s.do === 'put') {
      st.sent[s.k] = { h: s.h, s: 'unsure', keys: s.keys }; save();
      const r = await request('POST', sidOf(s.k), { ...s.m, delay: s.k });
      if (r.ok && st.sent[s.k]) st.sent[s.k].s = 'sent';
      return r;
    }
    const t = now(), l = s.late, soon = l.every((x) => x.at === l[0].at) && t - l[0].at < 3 * 60_000;
    // the number of its minute when there is one: if ntfy had it after all, the phone replaces it
    const sid = l.every((x) => x.at === l[0].at) ? sidOf(l[0].at / 1000) : (st.late && st.late.sid) || 'l' + Math.floor(t / 1000);
    st.late = { sid, first: (st.late && st.late.first) || t }; save();
    const r = await request('POST', sid, message(l, st.mode, !soon, t));
    if (r.ok || t - st.late.first > GIVE_UP) { for (const x of l) st.told[x.key] = t; st.late = null; }
    return r;
  }

  // brings ntfy in line with the reminders. One at a time; a call while it runs makes it look once more. Never throws.
  function sync() {
    if (running) { again = true; return running; }
    running = (async () => {
      await null; // `running` must be set before the first way out below clears it
      try {
        if (!server || stopped || (!st.on && !Object.keys(st.sent).length) || !(await openTopic())) return;
        for (let first = true; !stopped; first = false) {
          if (now() < blockedUntil && blockedUntil - now() <= 36e5) break;
          const s = nextStep(); if (!s) { if (!fails) clear(); break; }
          if (s.do === 'full') { fail('more than ' + DAY_MAX + ' messages today, the rest waits until tomorrow', 15 * 60_000); break; }
          if (!first) { await wait(GAP); if (stopped) break; }
          const r = await step(s);
          save();
          if (r.ok) { if (fails) log('push: works again'); fails = 0; clear(); onChange(); } else { fail(r.why, r.slow ? 15 * 60_000 : 0); break; }
        }
      } catch (e) { log('push: stopped,', (e && e.name) || 'error'); }
      finally { running = null; if (again && !stopped) { again = false; poke(0); } }
    })();
    return running;
  }
  function fail(why, ms) {
    const pause = ms || WAITS[Math.min(fails, WAITS.length - 1)];
    if (!fails) log('push: not sent,', why);
    fails++; blockedUntil = now() + pause; problem = { text: why, at: now(), next: blockedUntil }; onChange();
  }
  function clear() { if (problem) { problem = null; onChange(); } }
  // after a change by hand: a moment later, so that ticking three in a row is one round
  function poke(ms = 3000) { if (stopped) return; clearTimeout(timer); timer = setTimeout(() => sync(), ms); if (timer.unref) timer.unref(); }

  // ------------------------------------------------------------ the manager's switches
  async function openTopic() {
    if (topic) return true;
    try { topic = st.enc ? await decrypt(st.enc) : ''; } catch { topic = ''; }
    if (!/^[-_A-Za-z0-9]{20,64}$/.test(topic)) topic = '';
    if (!topic && st.on) { st.on = false; st.enc = ''; st.sent = {}; save(); problem = { text: 'The secret address could not be read, so push messages are off. Switch them on again and subscribe again on the phone.', at: now() }; log('push: the address could not be read, switched off'); onChange(); }
    if (!topic && st.enc) { st.enc = ''; st.sent = {}; save(); } // off already, and nothing can be taken back without it
    return !!topic;
  }
  async function setOn(on) {
    if (!server) throw new Error('This is a test instance: it sends no push messages.');
    if (on && !(await openTopic())) {
      const t = 'hq-reminders-' + crypto.randomBytes(24).toString('base64url');
      st.enc = await encrypt(t); topic = t; // no encryption, no topic: it throws, and the switch stays off
    }
    if (on && !st.on) st.since = now(); // what was due before is on the list, and the phone need not ring for it
    st.on = !!on; problem = null; fails = 0; blockedUntil = 0; save(); log('push:', on ? 'switched on' : 'switched off'); onChange(); poke(0);
  }
  function setMode(mode) { st.mode = mode === 'short' ? 'short' : 'full'; save(); log('push: mode', st.mode); onChange(); poke(); }
  // a new secret address, when the old one may be known to somebody. Only with nothing left at the old one
  function forget() {
    if (st.on || Object.keys(st.sent).length) throw new Error('Switch the push messages off first, and wait until the ones that were handed over are taken back.');
    st.enc = ''; topic = ''; save(); log('push: the address was dropped'); onChange();
  }
  async function address() { if (!st.on || !(await openTopic())) throw new Error('Switch it on first.'); return { server: new URL(server).host, topic }; }
  let testAt = 0;
  async function test() {
    if (!st.on || !(await openTopic())) throw new Error('Switch it on first.');
    if (now() - testAt < 5000) throw new Error('One moment, a test message was just sent.');
    testAt = now();
    const r = await request('POST', 't' + Math.floor(testAt / 1000), { title: 'Test from Claude HQ', message: 'Push messages for your reminders work.' });
    save(); if (!r.ok) throw new Error('Not sent: ' + r.why + '.');
  }
  function snapshot() {
    const t = now(), want = wanted(t), future = Object.keys(st.sent).filter((k) => Number(k) * 1000 > t);
    return { available: !!server, on: st.on, mode: st.mode, hasAddress: !!st.enc, ahead: future.filter((k) => st.sent[k].s === 'sent' && want.has(k)).length, stray: future.filter((k) => !want.has(k)).length, problem, retrying: fails > 0 };
  }
  function stop() { stopped = true; clearTimeout(timer); }

  return { sync, poke, setOn, setMode, forget, address, test, snapshot, stop };
}

module.exports = { createPush, serverFor, message, fit, NTFY, HORIZON, AHEAD, DAY_MAX };
