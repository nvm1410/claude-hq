// What the manager can do from the phone page (phone-view/), decided here and nowhere else. The small server in between
// only passes things on: it does not decide what may be done or whether it was done already. It does see a phone's token
// on its way, so whoever took that server over could act as that phone: within this list only, MAX_A_MINUTE at most, and
// until the phone is removed in Claude HQ.
//
// - ACTIONS is the whole list. Anything else, an extra field or a wrong type is refused. Permission prompts, messages to
//   sessions, Keys, files and opening or closing sessions are not on it and must never be.
// - A phone is paired first: Claude HQ shows a 6-digit code on the PC (good for CODE_MS, TRIES wrong tries, once), typed
//   on the phone. The phone gets a random token, kept in an HttpOnly cookie; only its hash is stored here, in
//   phones.json. Removing the phone in HQ makes its token worthless at once. Reading notes needs a paired phone too.
// - Each ask has an id made by the page and runs at most once: the id is written to disk BEFORE it runs, so a repeated
//   delivery, also after a crash or restart of HQ, gets the earlier answer (or "look first") and never a second run.
// - Nothing runs that is older than LIMIT_MS, e.g. because the PC was asleep.
// - MAX_A_MINUTE asks a minute, whatever they are: all sessions run under this program, so a server gone wild must not
//   keep it busy. What is refused costs no more than the answer, and at most LOG_A_MINUTE log lines a minute.
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');
const { cleanCtl, cleanLine } = require('./safe-text');

// A line for a note is plain words. HQ's own marks end in "(hq:…)" (who wrote a line; a session's mark lets a task
// line tick itself), so they are broken up, and characters nobody can see go: they can hide or turn around what a line says.
// The joiner inside an emoji of several parts stays.
const INVISIBLE = /(?<!\p{Extended_Pictographic}[\u{FE0F}\u{1F3FB}-\u{1F3FF}]?)\u200D|\u200D(?!\p{Extended_Pictographic})|(?!\u200D)[\p{Cf}\u115F\u1160\u3164\uFFA0\u2800\u034F]/gu;
const noteLine = (s) => cleanCtl(s).replace(INVISIBLE, '').replace(/\s+/g, ' ').replace(/\(hq:/gi, '(hq :').trim();

const CODE_MS = 5 * 60_000, TRIES = 5;
const LIMIT_MS = 60_000;
const MAX_PHONES = 5, KEEP_IDS = 3000, KEEP_ANSWERS_MS = 10 * 60_000;
const LINE_MAX = 1000;
const MAX_A_MINUTE = 60, LOG_A_MINUTE = 10;

const str = (max) => (v) => typeof v === 'string' && v.length > 0 && v.length <= max;
const oneOf = (...a) => (v) => a.includes(v);
// do -> { the fields it must have, exactly; open: no pairing needed; read: changes nothing, so it is not written down }
const ACTIONS = {
  pair: { fields: { code: str(20), name: str(80) }, open: true, read: true },
  notes: { fields: {}, read: true },
  note: { fields: { note: str(40) }, read: true },
  tick: { fields: { item: str(40), rev: str(40) } }, // a to-do item, or a reminder that is due
  later: { fields: { item: str(40), rev: str(40), to: oneOf('hour', 'tomorrow') } }, // a reminder that is due: again at that time
  lesson: { fields: { lesson: str(40), rev: str(40), decision: oneOf('approve', 'reject') } },
  addline: { fields: { note: str(40), text: str(LINE_MAX * 4) } },
};

// at most max a minute: f() counts this one, or says no
const perMinute = (max, now = () => Date.now()) => { let at = []; return () => { const t = now(); at = at.filter((x) => t >= x && t - x < 60_000); if (at.length >= max) return false; at.push(t); return true; }; };
// a log others can cause lines in: at most max a minute, then how many more there were
function capped(log, max = LOG_A_MINUTE, now) {
  const may = perMinute(max, now); let more = 0;
  return (...a) => { if (!may()) { more++; return; } log(...a, ...(more ? [`(and ${more} more lines not shown)`] : [])); more = 0; };
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
// which text was on the phone's screen when the button was pressed: a lesson or an item that changed since is not decided
const revOf = (...parts) => sha(JSON.stringify(parts)).slice(0, 16);
const no = (error, more) => ({ ok: false, error, ...more });

// run: { notes(), note(id), tick(id, rev), later(id, rev, to), lesson(id, rev, decision), addline(note, line, deadline) }: main's own
// functions, the same the buttons on the PC use. Each returns { ok, error?, ... } and may be a promise.
function createPhoneActions({ dataDir, log = () => {}, run, onChange = () => {}, now = () => Date.now() }) {
  const FILE = path.join(dataDir, 'phones.json');
  const loaded = loadJson(FILE, { log, isValid: (o) => !!o && typeof o === 'object' && Array.isArray(o.phones) && Array.isArray(o.ids) });
  const locked = loaded.status === 'unreadable' || (loaded.status === 'damaged' && !loaded.bad);
  const d = loaded.status === 'ok' ? loaded.data : { phones: [], ids: [] };
  let phones = d.phones.filter((p) => p && typeof p.id === 'string' && /^[0-9a-f]{64}$/.test(p.hash));
  let ids = d.ids.filter((x) => typeof x === 'string');
  const idSet = new Set(ids);
  // two counts, so a device that is not paired can't use up what a paired phone may do
  const mayRun = perMinute(MAX_A_MINUTE, now), mayTry = perMinute(MAX_A_MINUTE, now);
  const logRefused = capped(log, LOG_A_MINUTE, now); // anybody on the tailnet can cause these lines: never push the rest out of hq.log
  const answers = new Map(); // ask id -> { at, answer: a promise }
  let pairing = null;        // { code, until, wrong }, in memory only
  let pairNote = '';         // why there is no code any more

  function save() {
    if (locked) throw new Error('The list of paired phones (phones.json) could not be read when Claude HQ started. Restart Claude HQ.');
    atomicWrite(FILE, JSON.stringify({ version: 1, phones, ids }, null, 1));
  }
  const codeNow = () => {
    if (pairing && now() >= pairing.until) { pairing = null; pairNote = 'The code is too old. Show a new one.'; }
    return pairing;
  };

  // ------------------------------------------------------------ pairing, from the PC
  function startPairing() {
    if (phones.length >= MAX_PHONES) throw new Error(`${MAX_PHONES} phones are paired already. Remove one first.`);
    save(); // a file that can't be written: say it now, not after the code was typed
    pairing = { code: String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'), until: now() + CODE_MS, wrong: 0 }; pairNote = '';
    log('phone: a pairing code is shown'); onChange();
  }
  function stopPairing() { if (pairing) log('phone: the pairing code is gone'); pairing = null; pairNote = ''; onChange(); }
  function removePhone(id) {
    const p = phones.find((x) => x.id === id); if (!p) return false;
    const before = phones;
    phones = phones.filter((x) => x !== p);
    try { save(); } catch (e) { phones = before; throw e; }
    log('phone: removed', p.id); onChange();
    return true;
  }
  function snapshot() {
    const c = codeNow();
    return { phones: phones.map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, lastSeen: p.lastSeen })),
      pairing: c && { code: c.code, until: c.until, left: TRIES - c.wrong }, pairNote };
  }

  // ------------------------------------------------------------ asks from the phone
  function pair(a) {
    const c = codeNow();
    if (!c) return no('Claude HQ shows no code right now. On the PC: ☰ at the bottom left, "Phone…", then "Pair a phone".');
    const given = a.code.replace(/\D/g, '');
    if (given.length !== 6 || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(c.code))) {
      if (++c.wrong >= TRIES) { pairing = null; pairNote = `${TRIES} wrong tries: that code no longer works. Show a new one.`; }
      log('phone: wrong pairing code, try', c.wrong, 'of', TRIES); onChange();
      return no(pairing ? `That is not the code. ${TRIES - c.wrong} ${TRIES - c.wrong === 1 ? 'try' : 'tries'} left.` : 'Too many wrong tries: that code no longer works. Show a new one on the PC.');
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const p = { id: crypto.randomBytes(4).toString('hex'), name: cleanLine(a.name).trim().slice(0, 40) || 'Phone', hash: sha(token), createdAt: now(), lastSeen: now() };
    pairing = null; pairNote = '';
    phones.push(p);
    try { save(); } catch (e) { phones = phones.filter((x) => x !== p); onChange(); return no(e.message); }
    log('phone: paired', p.id); onChange();
    return { ok: true, token };
  }
  function phoneOf(cookie) {
    if (typeof cookie !== 'string' || cookie.length < 20) return null;
    const h = Buffer.from(sha(cookie), 'hex');
    return phones.find((p) => crypto.timingSafeEqual(Buffer.from(p.hash, 'hex'), h)) || null;
  }
  // the fields exactly as listed, or null
  function fieldsOf(ask) {
    if (!ask || typeof ask !== 'object' || Array.isArray(ask) || typeof ask.do !== 'string' || !Object.hasOwn(ACTIONS, ask.do)) return null;
    const want = ACTIONS[ask.do].fields, keys = Object.keys(ask).filter((k) => k !== 'do');
    return keys.length === Object.keys(want).length && keys.every((k) => Object.hasOwn(want, k) && want[k](ask[k])) ? ask : null;
  }

  async function runOnce(id, ask, cookie, age) {
    const a = fieldsOf(ask);
    if (!a) { logRefused('phone: refused, not on the list'); return no('Claude HQ does not do that from the phone.'); }
    const what = ACTIONS[a.do];
    const tooOld = () => !(age() <= LIMIT_MS);
    const OLD = no('It reached the PC too late, so nothing was done. Press again if you still want it.', { expired: true });
    if (tooOld()) { logRefused('phone:', a.do, 'was too old, not done'); return OLD; }
    if (a.do === 'pair') return pair(a);
    const phone = phoneOf(cookie);
    if (!phone) { logRefused('phone:', a.do, 'refused, not a paired phone'); return no('This phone is not paired with Claude HQ.', { unpaired: true }); }
    if (now() - (phone.lastSeen || 0) > 60_000) { phone.lastSeen = now(); if (what.read) { try { save(); } catch {} } onChange(); }
    if (!what.read) {
      if (idSet.has(id)) return no('Claude HQ was restarted while it did this. Look whether it was done before you press again.');
      ids.push(id); idSet.add(id);
      while (ids.length > KEEP_IDS) idSet.delete(ids.shift());
      try { save(); } catch (e) { return no('Nothing was done: ' + e.message); }
    }
    let r;
    if (a.do === 'notes') r = await run.notes();
    else if (a.do === 'note') r = await run.note(a.note);
    else if (a.do === 'tick') r = await run.tick(a.item, a.rev);
    else if (a.do === 'later') r = await run.later(a.item, a.rev, a.to);
    else if (a.do === 'lesson') r = await run.lesson(a.lesson, a.rev, a.decision);
    else if (a.do === 'addline') {
      const line = noteLine(a.text);
      if (!line) return no('Nothing to add: the line is empty.');
      if (line.length > LINE_MAX) return no(`That line is too long (${LINE_MAX} characters at most).`);
      r = await run.addline(a.note, line);
    }
    const ok = !!(r && r.ok);
    if (!what.read) (ok ? log : logRefused)('phone:', a.do, a.item || a.lesson || a.note, a.decision || a.to || '', ok ? 'done' : 'not done: ' + ((r && r.error) || ''), 'by the manager, on the phone', phone.id);
    return ok ? { ...r, ...(what.read ? { private: true } : {}) } : no((r && r.error) || 'That did not work.');
  }

  // one ask as the server handed it over: { id, cookie, ask }; age(): how old it is now, in ms. Never throws.
  function handle({ id, cookie, ask }, age) {
    for (const [k, v] of answers) if (now() - v.at > KEEP_ANSWERS_MS) answers.delete(k);
    if (!/^[0-9a-f]{32}$/.test(String(id))) return Promise.resolve(no('Claude HQ does not do that from the phone.'));
    if (!answers.has(id)) {
      if (!(phoneOf(cookie) ? mayRun : mayTry)()) { logRefused('phone: too many presses in a minute, refused'); return Promise.resolve(no('Too much at once. Nothing was done. Try again in a minute.')); }
      answers.set(id, { at: now(), answer: runOnce(id, ask, cookie, age).catch((e) => { logRefused('phone: failed', e && e.message); return no('That did not work: ' + String((e && e.message) || e).slice(0, 200)); }) });
    }
    return answers.get(id).answer;
  }

  return { handle, startPairing, stopPairing, removePhone, snapshot };
}

module.exports = { createPhoneActions, capped, noteLine, revOf, MAX_A_MINUTE, LOG_A_MINUTE, ACTIONS, LIMIT_MS, CODE_MS, TRIES, LINE_MAX };
