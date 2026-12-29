// Claude HQ phone view: polls /data.json and draws the to-do list, the Board, the lessons waiting for a decision, the
// Running register and the plan usage. Every string is put in with textContent (never as HTML).
// Its buttons and the notes: ask() sends one thing to the server, which hands it to Claude HQ on the PC. Claude HQ
// decides everything (src/phone-actions.js), so a button here is only a wish until its answer came: each one shows
// "sent", then "done", or why not.
'use strict';
const POLL_MS = 20000;
const STALE_MS = 5 * 60 * 1000; // Claude HQ sends a heartbeat at least every 2 minutes while it is open
const TABS = ['todo', 'board', 'notes', 'lessons', 'running'];
let data = null, skew = 0, lastDrawn = null, tab = 'todo';
try { tab = localStorage.getItem('hq-tab') || 'todo'; } catch {}
if (TABS.includes(location.hash.slice(1))) tab = location.hash.slice(1); // e.g. a bookmark to Running
if (!TABS.includes(tab)) tab = 'todo';
const open = new Set(); // keys of expanded items, kept across redraws

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null && text !== '') e.textContent = String(text);
  return e;
}
function ago(ms) {
  if (ms == null) return 'never';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min ago';
  const h = Math.floor(m / 60);
  if (h < 48) return h + ' h ' + (m % 60) + ' min ago';
  return Math.round(h / 24) + ' days ago';
}
// times inside the snapshot come from the PC's clock; shift them onto this phone's clock
const since = (t) => (t ? Date.now() - skew - t : null);
const pcSkew = (d) => { // phone clock minus server clock, plus server clock minus PC clock
  const phoneVsServer = Date.now() - d.now;
  const s = d.snapshot;
  const serverVsPc = s && s.sentAt && d.changedAt ? d.changedAt - s.sentAt : 0;
  return phoneVsServer + serverVsPc;
};
const LABEL = { needs_input: 'needs you', blocked: 'blocked', working: 'working', done: 'done' };
const LIVE = { working: 'working', waiting: 'waiting', needs_approval: 'at a question', paused: 'paused', starting: 'starting', exited: 'stopped' }; // as in Claude HQ

function expander(key, summaryNode, bodyNodes, cls) {
  const d = el('details', cls);
  if (open.has(key)) d.open = true;
  d.addEventListener('toggle', () => { d.open ? open.add(key) : open.delete(key); });
  d.append(summaryNode, ...bodyNodes);
  return d;
}

// ---------------------------------------------------------------- asking Claude HQ on the PC
// marks: what a button did, by its key: { state: sent / done / failed, text }. Asks without an answer are kept in
// localStorage (the id and the key, no text), so a page the phone closed meanwhile still learns what became of them.
const marks = new Map();
const PENDING = 'hq-asks', PENDING_MS = 9 * 60 * 1000;
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const pendingAsks = () => { try { return JSON.parse(localStorage.getItem(PENDING)) || []; } catch { return []; } };
const setPending = (l) => { try { localStorage.setItem(PENDING, JSON.stringify(l)); } catch {} };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, body) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 15000);
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: c.signal });
    let j = {}; try { j = await r.json(); } catch {}
    return { status: r.status, ...j };
  } finally { clearTimeout(t); }
}
const PC_OFF = 'Your PC is off or asleep, or Claude HQ is closed there. Nothing was done.';
// -> Claude HQ's answer { ok, error, ... }. Sent again only while the server may not have it: the id makes it one ask.
async function ask(what, fields, key) {
  const id = newId();
  let r = null;
  for (let n = 0; n < 4 && !r; n++) {
    if (n) await wait(1500);
    try { r = await call('api/ask', { id, do: what, ...fields }); } catch {}
  }
  if (!r) return { ok: false, error: 'No connection, so it is not sure that it arrived. Look at the list before you press again.' };
  if (r.status === 503) return { ok: false, error: PC_OFF };
  if (r.status === 429) return { ok: false, error: 'Too much is waiting already. Try again in a minute.' };
  if (r.status !== 200) return { ok: false, error: r.status === 403 ? 'The server did not accept it. Reload this page.' : `The server answered with an error (${r.status}). Nothing was done.` };
  if (key) setPending(pendingAsks().concat({ id, key, at: Date.now() }));
  const a = await answerOf(id, Date.now());
  if (key) setPending(pendingAsks().filter((x) => x.id !== id));
  return a;
}
const NO_ANSWER = { ok: false, error: 'No answer from the PC. It may have been done: look at the list before you press again.' };
async function answerOf(id, at) {
  while (Date.now() - at < 90000) {
    let r = null;
    try { r = await call('api/answer', { id }); } catch {}
    if (r && r.status === 200 && r.state === 'done') return r.answer || NO_ANSWER;
    if (r && r.status === 200 && r.state === 'expired') return { ok: false, error: 'Your PC did not pick it up in time, so nothing was done.' };
    if (r && r.status === 404) return NO_ANSWER;
    if (!r || r.status !== 200) await wait(2000);
  }
  return NO_ANSWER;
}
// a button: shows "sent" at once, then what became of it
async function act(key, what, fields, done) {
  if (busyKey(key)) return null;
  marks.set(key, { state: 'sent', text: 'Sent to your PC…' }); draw();
  const a = await ask(what, fields, key);
  settle(key, a, done);
  return a;
}
function settle(key, a, done) {
  marks.set(key, a.ok ? { state: 'done', text: done || 'Done', at: Date.now() } : { state: 'failed', text: a.error || 'That did not work.', at: Date.now() });
  if (a.unpaired) unpaired();
  draw();
  poll(); // the list as it is now
}
function unpaired() { if (data) data.paired = false; notes = { list: null, open: null, text: null, error: '' }; }
const busyKey = (k) => { const m = marks.get(k); return !!m && (m.state === 'sent' || m.state === 'done'); };
function say(key) {
  const m = marks.get(key); if (!m) return null;
  const e = el('div', 'say' + (m.state === 'done' ? ' ok' : m.state === 'failed' ? ' bad' : ''), (m.state === 'done' ? '✓ ' : '') + m.text);
  e.setAttribute('role', 'status');
  return e;
}
// Deciding a lesson, ticking a to-do and what one does with a reminder take a second tap on the same one. The page redraws by itself and new things come
// on top, so a single tap can land on something that slid under the finger. k: the thing, as it reads now, and what to do
// with it. The first tap is forgotten after a few seconds, and when the thing is gone or changed (disarm).
const SURE_MS = 5000, SOON_MS = 350;
let armed = '', armedAt = 0, armedTimer = 0;
function arm(k) {
  armed = k; armedAt = Date.now(); clearTimeout(armedTimer);
  if (k) armedTimer = setTimeout(() => { armed = ''; draw(); }, SURE_MS);
  draw();
}
function twice(button, k, go) {
  button.onclick = () => {
    if (armed !== k) return arm(k);
    if (Date.now() - armedAt < SOON_MS) return; // a double tap is one tap
    if (Date.now() - armedAt > SURE_MS) return arm(k); // a phone that slept in between: its timer did not run
    arm(''); go();
  };
}
function disarm(s) {
  const t = s.todo || {}, keys = [...(t.items || []), ...(t.optional || [])].flatMap((x) => (x.remind ? ['tick', 'hour', 'tomorrow'].map((d) => [remindKey(x), d].join()) : [['tick:' + x.id, x.rev].join()]))
    .concat((s.lessons || []).flatMap((l) => ['approve', 'reject'].map((d) => ['lesson:' + l.id, l.rev, d].join())));
  if (armed && !keys.includes(armed)) { armed = ''; clearTimeout(armedTimer); }
}
// can a button be pressed now? else a box that says why not
const canAct = () => !!data && data.pc === true && data.paired === true;
function whyNotBox() {
  if (!data || canAct()) return null;
  const off = data.pc !== true, b = el('div', 'card');
  b.append(el('div', 'head', off ? 'The buttons are off: your PC is off or asleep, or Claude HQ is closed there.' : 'To use the buttons, pair this phone first.'));
  if (!off) { const a = el('div', 'acts'), go = el('button', 'btn go', 'Pair this phone'); go.onclick = () => show('notes'); a.append(go); b.append(a); }
  return b;
}

// ---------------------------------------------------------------- the to-do list, as in Claude HQ's drawer
// A permission prompt is never answered from this page
const atPrompt = (inApp) => 'Waits for your answer to a question. ' + (inApp ? 'Open it in the Claude app (Code tab).' : 'It is not in the Claude app right now, so answer it on the PC.');
const TITLE = { lead: '★ ', assistant: '◆ ' };
// a due reminder: a message to the manager, so nobody is told of the tick. Its key has the rev: the same one comes again
const remindKey = (x) => 'rem:' + x.id + ':' + x.rev;
const dayName = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
function reminderCard(x) {
  const key = remindKey(x), on = busyKey(key), r = x.remind, c = el('div', 'card todo need' + (on ? ' gone' : '')), sure = (d) => armed === [key, d].join();
  const b = el('button', 'tick' + (on ? ' on' : sure('tick') ? ' sure' : '')), tx = el('div', 'tx'), acts = el('div', 'acts');
  b.append(el('i')); b.disabled = on || !canAct(); b.setAttribute('aria-label', (sure('tick') ? 'Tap again, done: ' : 'Done: ') + x.text);
  twice(b, [key, 'tick'].join(), () => act(key, 'tick', { item: x.id, rev: x.rev }, 'Done.'));
  tx.append(el('div', 'head', x.text));
  if (sure('tick') && !on) tx.append(el('div', 'say', 'Tap the box again to tick it as done.')); else if (say(key)) tx.append(say(key));
  const when = `${dayName(r.day)}, ${r.time}`;
  tx.append(el('div', 'meta', [r.missed > 1 ? `Missed ${r.missed} times, the last on ${when}` : r.missed ? 'Missed: ' + when : 'Due since ' + when, r.repeat === 'Once' ? '' : r.repeat, r.by ? 'set by ' + r.by : ''].filter(Boolean).join(' · ')));
  for (const [to, text, done] of [['hour', 'In 1 hour', 'It comes again in 1 hour.'], ['tomorrow', 'Tomorrow 09:00', 'It comes again tomorrow at 09:00.']]) {
    const l = el('button', 'btn' + (sure(to) ? ' sure' : ''), sure(to) ? 'Tap again' : text); l.disabled = on || !canAct();
    twice(l, [key, to].join(), () => act(key, 'later', { item: x.id, rev: x.rev, to }, done)); acts.append(l);
  }
  if (!on) tx.append(acts);
  c.append(b, tx); return c;
}
function drawTodo(snap, main) {
  const t = snap.todo;
  if (!t) { main.append(el('div', 'empty', 'This Claude HQ does not send the to-do list yet. Update it on the PC.')); return; }
  const group = (name, list, make) => { if (list && list.length) { main.append(el('h2', null, `${name} (${list.length})`)); for (const x of list) main.append(make(x)); } };
  if ((t.items || []).length + (t.optional || []).length) { const w = whyNotBox(); if (w) main.append(w); }
  const from = (x) => (TITLE[x.role] || '') + x.name;
  group('Waiting for your answer', t.prompts, (x) => { const c = el('div', 'card need'); c.append(el('div', 'head', from(x)), el('div', 'needs', atPrompt(x.app)), el('div', 'meta', ago(since(x.since)))); return c; });
  group('Reminders', (t.items || []).filter((x) => x.remind), reminderCard);
  group('Asked by a session', (t.needs || []).filter((x) => !x.ready), (x) => { const c = el('div', 'card need'); c.append(el('div', 'head', x.text), el('div', 'meta', `from ${from(x)}'s card${x.at ? ' · ' + ago(since(x.at)) : ''}`)); return c; });
  group('Ready for review', (t.needs || []).filter((x) => x.ready), (x) => { const c = el('div', 'card ready'); c.append(el('div', 'head', x.ready.headline), el('div', 'readyl', 'With your yes: ' + x.ready.yes), el('div', 'meta', [x.ready.facts, `from ${from(x)}'s card`, x.at ? ago(since(x.at)) : ''].filter(Boolean).join(' · '))); return c; });
  const item = (x) => {
    const key = 'tick:' + x.id, on = busyKey(key), k = [key, x.rev].join(), sure = armed === k;
    const c = el('div', 'card todo' + (on ? ' gone' : '')), b = el('button', 'tick' + (on ? ' on' : sure ? ' sure' : '')), tx = el('div', 'tx');
    b.append(el('i')); b.disabled = on || !canAct(); b.setAttribute('aria-label', (sure ? 'Tap again, done: ' : 'Done: ') + x.text);
    twice(b, k, () => act(key, 'tick', { item: x.id, rev: x.rev }, 'Done. The Team Lead is told.'));
    tx.append(el('div', 'head', x.text));
    if (sure && !on) tx.append(el('div', 'say', 'Tap the box again to tick it as done.'));
    else if (say(key)) tx.append(say(key));
    tx.append(el('div', 'meta', [x.project, x.session, x.createdAt ? 'added ' + ago(since(x.createdAt)) : ''].filter(Boolean).join(' · ')));
    c.append(b, tx); return c;
  };
  group('From the Team Lead', (t.items || []).filter((x) => !x.remind), item);
  group('Optional, no hurry', t.optional, item);
  if (!main.childNodes.length) main.append(el('div', 'empty', 'Nothing for you right now.'));
  const coming = (t.later || []).filter((x) => x.remind), later = (t.later || []).filter((x) => !x.remind);
  if (coming.length) {
    const rows = coming.map((x) => { const d = el('div', 'kv'); d.append(document.createTextNode(x.remind.text), el('div', 'meta', [`${dayName(x.showOn)}, ${x.remind.time}`, x.remind.repeat === 'Once' ? '' : x.remind.repeat].filter(Boolean).join(' · '))); return d; });
    const c = el('div', 'card'); c.append(expander('coming', el('summary', null, `Coming reminders (${coming.length})`), rows)); main.append(c);
  }
  if (later.length) {
    const rows = later.map((x) => { const d = el('div', 'kv'); d.append(document.createTextNode(x.text), el('div', 'meta', 'shown again on ' + new Date(x.showOn + 'T12:00:00').toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))); return d; });
    const c = el('div', 'card'); c.append(expander('later', el('summary', null, `Later (${later.length})`), rows)); main.append(c);
  }
  if ((t.recent || []).length) {
    const rows = t.recent.map((x) => { const d = el('div', 'kv'); d.append(document.createTextNode(x.text), el('div', 'meta', `${x.how} · ${ago(since(x.doneAt))}`)); return d; });
    const c = el('div', 'card'); c.append(expander('recent', el('summary', null, 'Recently finished'), rows)); main.append(c);
  }
}

// ---------------------------------------------------------------- notes: read from the PC when opened, never kept here
let notes = { list: null, open: null, text: null, error: '' }, reading = false, codeDraft = '';
const drafts = {}; // note id -> the line being typed
async function loadNotes() {
  if (reading) return;
  reading = true; notes.error = ''; draw();
  const open = notes.open;
  const a = open ? await ask('note', { note: open }) : await ask('notes', {});
  reading = false;
  if (a.unpaired) unpaired();
  else if (notes.open !== open) return loadNotes(); // another one was opened meanwhile
  else if (!a.ok) notes.error = a.error || 'That did not work.';
  else if (open) notes.text = a; else notes.list = a.notes || [];
  draw();
}
function drawPair(main) {
  const c = el('div', 'card');
  c.append(el('div', 'head', 'Pair this phone'), el('div', 'body', 'Your notes are private, and the buttons act on your PC, so Claude HQ has to know this phone.\n\nOn the PC, in Claude HQ: ☰ at the bottom left, "Phone…", then "Pair a phone". Type the code it shows:'));
  const on = busyKey('pair'), ready = () => !on && data.pc === true && codeDraft.replace(/\D/g, '').length === 6;
  const l = el('label', null, 'Code from the PC'), i = el('input'), b = el('button', 'btn go', on ? 'One moment…' : 'Pair');
  i.id = 'code'; l.htmlFor = 'code'; i.inputMode = 'numeric'; i.autocomplete = 'one-time-code'; i.maxLength = 7; i.value = codeDraft; i.disabled = on; b.disabled = !ready();
  i.oninput = () => { codeDraft = i.value; b.disabled = !ready(); };
  const go = async () => {
    if (!ready()) return;
    const a = await act('pair', 'pair', { code: codeDraft, name: deviceName() });
    codeDraft = '';
    if (a && a.ok) { marks.delete('pair'); data.paired = true; if (tab === 'notes') loadNotes(); }
    draw();
  };
  b.onclick = go; i.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  const acts = el('div', 'acts'); acts.append(b);
  c.append(l, i, acts);
  if (data.pc !== true) c.append(el('div', 'say bad', 'Your PC is off or asleep, or Claude HQ is closed there.'));
  else if (say('pair')) c.append(say('pair'));
  main.append(c);
}
function deviceName() {
  const u = navigator.userAgent;
  return /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android ' + (/Mobile/.test(u) ? 'phone' : 'tablet') : /Windows/.test(u) ? 'Windows PC' : /Mac/.test(u) ? 'Mac' : 'Phone';
}
function drawNotes(snap, main) {
  if (!data.paired) { drawPair(main); return; }
  const waiting = () => { if (!notes.error) main.append(el('div', 'empty', data.pc === true ? 'Reading from your PC…' : 'Notes are read from your PC. It is off or asleep, or Claude HQ is closed there.')); };
  const again = () => { const a = el('div', 'acts'), b = el('button', 'btn', reading ? 'Reading…' : 'Read again'); b.disabled = reading || data.pc !== true; b.onclick = loadNotes; a.append(b); main.append(a); };
  if (!notes.open) {
    if (notes.error) main.append(el('div', 'say bad', notes.error));
    if (!notes.list) waiting();
    else if (!notes.list.length) main.append(el('div', 'empty', 'No notes.'));
    else for (const n of notes.list) { const b = el('button', 'note-row', n.title); b.onclick = () => { notes.open = n.id; notes.text = null; loadNotes(); window.scrollTo(0, 0); }; main.append(b); }
    again();
    return;
  }
  const id = notes.open, n = notes.text && notes.text.note === id ? notes.text : null;
  const back = el('button', 'back', '‹ All notes');
  back.onclick = () => { notes.open = notes.text = null; notes.error = ''; loadNotes(); window.scrollTo(0, 0); };
  main.append(back, el('h2', null, (n && n.title) || ((notes.list || []).find((x) => x.id === id) || {}).title || ''));
  if (notes.error) main.append(el('div', 'say bad', notes.error));
  if (!n) { waiting(); again(); return; }
  main.append(el('div', 'note-text', n.text || '(empty)'));
  if (n.cut) main.append(el('div', 'meta', 'The note is longer: the rest is on the PC.'));
  const key = 'line:' + id, sending = (marks.get(key) || {}).state === 'sent';
  const l = el('label', null, 'Add a line at the end'), a = el('textarea'), b = el('button', 'btn go', 'Add'), acts = el('div', 'acts');
  const ready = () => !sending && canAct() && !!(drafts[id] || '').trim();
  a.id = 'line'; l.htmlFor = 'line'; a.rows = 2; a.maxLength = 1000; a.value = drafts[id] || ''; a.disabled = sending; b.disabled = !ready();
  a.oninput = () => { drafts[id] = a.value; b.disabled = !ready(); };
  b.onclick = async () => {
    if (!ready()) return;
    marks.delete(key);
    const r = await act(key, 'addline', { note: id, text: drafts[id] }, 'Added to the note on your PC.');
    if (r && r.ok) { drafts[id] = ''; if (notes.open === id) loadNotes(); }
  };
  acts.append(b); main.append(l, a, acts);
  if (say(key)) main.append(say(key));
  again();
}

// ---------------------------------------------------------------- the plan usage: never an old number. Times are the PC's
function drawUsage() {
  const bar = document.getElementById('usage'), more = document.getElementById('usageMore'), u = data && data.snapshot && data.snapshot.usage;
  bar.textContent = ''; more.textContent = '';
  if (!u) return;
  const pcNow = Date.now() - skew, old = !!u.at && pcNow - u.at > (u.staleMs || 900000);
  const gone = (l) => old || (l.resetsAt != null && l.resetsAt <= pcNow);
  const at = (t) => { const d = new Date(t + skew); return (t - pcNow > 20 * 3600e3 ? d.toLocaleDateString('en-GB', { weekday: 'short' }) + ' ' : '') + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };
  const cls = (l) => (gone(l) || l.level === 'ok' ? '' : l.level), pct = (l) => (gone(l) ? '—' : l.percent + '%');
  const list = u.limits || [], top = list.filter((l) => l.main || (!gone(l) && l.level !== 'ok'));
  for (const l of top.length ? top : [null]) {
    const s = el('span', l ? cls(l) : '', (l ? l.short : 'Plan usage') + ' ');
    s.append(el('b', null, l ? pct(l) : '—'));
    if (l && !gone(l) && l.resetsAt != null) s.append(document.createTextNode(' · ' + at(l.resetsAt)));
    bar.append(s);
  }
  for (const l of list) {
    const r = el('div', 'u ' + cls(l)), b = el('div', 'bar'), i = el('i');
    i.style.width = gone(l) ? '0' : Math.max(0, Math.min(100, l.percent)) + '%'; b.append(i);
    r.append(el('span', null, l.label), el('span', null, gone(l) ? '—' : pct(l) + ' used'), b, el('span', 'meta', gone(l) ? 'waiting for the next reading' : l.resetsAt != null ? 'resets ' + at(l.resetsAt) : ''));
    more.append(r);
  }
  const reason = u.reason || (old ? 'The last reading is too old to show.' : '');
  if (reason) more.append(el('div', 'meta', reason));
  if (u.at) more.append(el('div', 'meta', 'Claude plan usage, read ' + ago(pcNow - u.at)));
}

let project = null; // the project whose page is open, by its id ('' = no project)
const projectOf = (snap) => (project === null ? null : (snap.projects || []).find((x) => x.id === project) || null);
function drawProject(p, main) {
  const back = el('button', 'back', '‹ Board'); back.onclick = () => { project = null; draw(); scrollTo(0, 0); };
  main.append(back, el('div', 'ptitle', p.name), el('div', 'meta', [p.folders ? `${p.folders} folder${p.folders > 1 ? 's' : ''}` : '', p.lastAt ? 'last work ' + ago(since(p.lastAt)) : ''].filter(Boolean).join(' · ')));
  const K = { prompt: 'Answer', question: 'Question', ready: 'Ready', todo: 'To do' };
  if (p.waits.length) main.append(el('h2', null, `Waits for you (${p.waits.length})`));
  for (const w of p.waits) {
    const c = el('div', 'card' + (w.k === 'ready' ? ' ready' : w.k === 'todo' ? '' : ' need'));
    c.append(el('div', 'head', w.text)); if (w.yes) c.append(el('div', 'readyl', 'With your yes: ' + w.yes));
    c.append(el('div', 'meta', [w.optional ? 'Optional' : K[w.k], w.who, w.project, ...w.links, w.facts, w.at ? ago(since(w.at)) : ''].filter(Boolean).join(' · '))); main.append(c);
  }
  if (p.work.length) main.append(el('h2', null, `At work now (${p.work.length})`));
  for (const w of p.work) { const c = el('div', 'card'); c.append(el('div', 'head', w.name), el('div', 'meta', [w.text, w.limit ? 'waits for the plan limit' : '', w.also.length ? 'also works in ' + w.also.join(', ') : '', w.progress == null ? '' : w.progress + ' %'].filter(Boolean).join(' · '))); main.append(c); }
  if (!p.waits.length && !p.work.length) main.append(el('div', 'empty', 'Nothing waits for you, and nobody works here now.'));
  const D = (d) => (d.kind === 'question' ? `${d.text} ${d.answer ? 'The session wrote: ' + d.answer : 'The answer was not written down.'}` : `You ${d.kind}: "${d.text}"`);
  const more = [['Pull requests', !p.prs ? [] : [...p.prs.rows.map((r) => [`${r.number}  ${r.title}`, r.text + (r.at ? ' ' + ago(since(r.at)) : '')]), ['', 'Read from GitHub ' + ago(since(p.prs.at))]], p.prs && p.prs.open + ' open'], ['Keeps running', p.running.map((r) => [r.name, [r.status === 'running' ? '' : r.status === 'unknown' ? 'not checked' : r.status, r.text].filter(Boolean).join(' · ')])], ['Decisions', (p.decisions || []).map((d) => [D(d), (d.kind === 'question' ? 'a session asked, ' : 'your own click, ') + ago(since(d.at))])], ['Open, at rest', p.idle.map((x) => [x.name, x.text])],
    ['Finished lately', p.finished.map((x) => [x.name, x.at ? ago(since(x.at)) : ''])], ['Lessons', p.lessons.map((l) => [l.title, l.pending ? 'waits for a decision' : ''])]].filter(([, l]) => l.length);
  if (more.length) main.append(el('h2', null, 'More'));
  for (const [name, l, n] of more) {
    const s = el('summary'), row = el('span', 'row'); row.append(el('span', 'name', name), el('span', 'live', n || String(l.length))); s.append(row);
    main.append(expander('p:' + p.id + name, s, l.map(([a, b]) => { const d = el('div', 'pline'); d.append(el('div', null, a)); if (b) d.append(el('div', 'meta', b)); return d; }), 'card'));
  }
}
function chips(snap) {
  const l = (snap.projects || []).filter((p) => !p.quiet), box = el('div', 'chips');
  for (const p of l) { const b = el('button', 'chip', p.name); if (p.asks) b.append(el('span', 'q', p.asks)); if (p.ready) b.append(el('span', 'r', p.ready)); b.onclick = () => { project = p.id; draw(); scrollTo(0, 0); }; box.append(b); }
  return l.length ? [box] : [];
}
function drawBoard(snap, main) {
  const open = projectOf(snap); if (open) { drawProject(open, main); return; }
  main.append(...chips(snap));
  const cards = (snap.board || []).slice();
  const rank = (c) => (c.ready && !['working', 'starting', 'needs_approval'].includes(c.live) ? 0.5 : c.status === 'needs_input' || c.status === 'blocked' || c.live === 'needs_approval' ? 0 : c.closed ? 3 : c.status === 'done' ? 2 : 1);
  cards.sort((a, b) => rank(a) - rank(b) || (a.role === 'lead' ? -1 : b.role === 'lead' ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!cards.length) main.append(el('div', 'empty', 'No sessions on the board.'));
  const G = { 0: 'Needs you', 0.5: 'Ready for review', 1: 'Working or idle', 2: 'Done', 3: 'Closed' };
  let g = null;
  for (const c of cards) {
    if (rank(c) !== g) { g = rank(c); main.append(el('h2', g === 0.5 ? 'rdy' : null, `${G[g]} (${cards.filter((x) => rank(x) === g).length})`)); }
    const need = !c.ready && c.status === 'needs_input' || c.status === 'blocked';
    const card = el('div', 'card' + (c.ready ? ' ready' : need ? ' need' : ''));
    const row = el('div', 'row');
    row.append(el('span', 'name', c.name || '(no name)'));
    if (c.status) row.append(el('span', 'pill ' + (c.ready ? 'rdy' : c.status), c.ready ? 'ready' : LABEL[c.status] || c.status));
    row.append(el('span', 'live ' + (c.live || ''), c.closed ? 'closed' : LIVE[c.live] || c.live || ''));
    card.append(row);
    card.append(el('div', 'head', c.headline || (c.closed ? 'Closed' : 'No card yet')));
    if (c.live === 'needs_approval' && !c.closed) card.append(el('div', 'needs', atPrompt(c.app)));
    if (c.ready) { card.append(el('div', 'readyl', 'With your yes: ' + c.ready.yes)); const f = [...(c.ready.links || []), c.ready.facts].filter(Boolean).join(' · '); if (f) card.append(el('div', 'meta', f)); }
    else if (c.needs) card.append(el('div', 'needs', c.needs));
    if (typeof c.progress === 'number' && !c.closed) { const b = el('div', 'bar'); const i = el('i'); i.style.width = Math.max(0, Math.min(100, c.progress)) + '%'; b.append(i); card.append(b); }
    const more = [];
    if (c.summary) more.push(el('div', 'body', c.summary));
    if (c.next) { const n = el('div', 'kv'); n.append(el('b', null, 'Next: '), document.createTextNode(c.next)); more.push(n); }
    const m = [c.folder, c.role === 'lead' ? 'Team Lead' : '', c.updatedAt ? 'card ' + ago(since(c.updatedAt)) : '', c.closedAt ? 'closed ' + ago(since(c.closedAt)) : ''].filter(Boolean).join(' · ');
    if (more.length) card.append(expander('b:' + (c.id || c.name), el('summary', null, 'Details'), more.concat(el('div', 'meta', m))));
    else card.append(el('div', 'meta', m));
    main.append(card);
  }
}

function drawRunning(snap, main) {
  const ORDER = ['running', 'paused', 'unknown', 'stopped', 'cancelled'];
  const list = (snap.running || []).slice();
  if (!list.length) main.append(el('div', 'empty', 'The Running register is empty.'));
  for (const st of ORDER.concat([...new Set(list.map((p) => p.status))].filter((s) => !ORDER.includes(s)))) {
    const group = list.filter((p) => p.status === st).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (!group.length) continue;
    main.append(el('h2', null, `${st} (${group.length})`));
    for (const p of group) {
      const s = el('summary');
      s.append(el('span', 'pill ' + p.status, p.status), el('span', 'name', p.name));
      if (p.short) s.append(el('span', 'short', p.short)); // the full schedule is in the details
      const body = [];
      for (const [k, label] of [['kind', 'Kind'], ['where', 'Where'], ['schedule', 'When'], ['cost', 'Cost'], ['notes', 'Notes'], ['project', 'Project']]) {
        if (!p[k]) continue;
        const d = el('div', 'kv'); d.append(el('b', null, label + ': '), document.createTextNode(p[k])); body.push(d);
      }
      if (p.updatedAt) body.push(el('div', 'meta', 'updated ' + ago(since(p.updatedAt))));
      main.append(expander('r:' + (p.id || p.name), s, body, 'line'));
    }
  }
}

function drawLessons(snap, main) {
  const list = (snap.lessons || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (!list.length) main.append(el('div', 'empty', 'No lessons are waiting for a decision.'));
  else { const w = whyNotBox(); if (w) main.append(w); }
  for (const l of list) {
    const card = el('div', 'card' + (l.flagged ? ' need' : ''));
    if (l.title || l.flagged) {
      const row = el('div', 'row');
      row.append(el('span', 'name', l.title || 'Lesson'));
      if (l.flagged) row.append(el('span', 'pill needs_input', 'for you'));
      card.append(row);
    }
    card.append(el('div', 'head', l.text));
    const more = [];
    if ((l.replaces || []).length) { const d = el('div', 'kv'); d.append(el('b', null, 'Merges and replaces: ')); for (const r of l.replaces) d.append(el('div', null, '• ' + r)); more.push(d); }
    if (l.why) { const d = el('div', 'kv'); d.append(el('b', null, 'Why: '), document.createTextNode(l.why)); more.push(d); }
    if (l.flagNote) { const d = el('div', 'kv'); d.append(el('b', null, 'Team Lead: '), document.createTextNode(l.flagNote)); more.push(d); }
    more.push(el('div', 'meta', [l.scope === 'all' ? 'all sessions' : 'only ' + (l.folder || 'one project'), l.from ? 'from ' + l.from : '', l.createdAt ? ago(since(l.createdAt)) : ''].filter(Boolean).join(' · ')));
    card.append(...more);
    if (l.rev) { // an older Claude HQ sends none: nothing to press
      const key = 'lesson:' + l.id, acts = el('div', 'acts');
      const button = (cls, text, decision, done) => {
        const k = [key, l.rev, decision].join(), sure = armed === k, b = el('button', 'btn' + (sure ? ' sure' : cls), sure ? 'Tap again to ' + decision : text);
        b.disabled = busyKey(key) || !canAct(); acts.append(b);
        twice(b, k, () => act(key, 'lesson', { lesson: l.id, rev: l.rev, decision }, done));
      };
      button(' go', 'Approve', 'approve', 'Approved.'); button('', 'Reject', 'reject', 'Rejected.');
      card.append(acts); if (say(key)) card.append(say(key));
    }
    main.append(card);
  }
}

function counts(snap) {
  const b = snap ? snap.board || [] : [], r = snap ? snap.running || [] : [], l = snap ? snap.lessons || [] : [];
  const needs = b.filter((c) => c.status === 'needs_input' || c.status === 'blocked' || c.live === 'needs_approval').length;
  const set = (id, n, hot) => { const e = document.getElementById(id); e.textContent = n; e.className = 'n' + (hot ? ' hot' : ''); };
  const t = (snap && snap.todo) || {}, open = ['prompts', 'needs', 'items'].reduce((n, k) => n + (t[k] || []).length, 0);
  set('n-todo', open, (t.prompts || []).length + (t.needs || []).length > 0);
  set('n-board', needs || b.length, needs > 0);
  set('n-running', r.filter((p) => p.status === 'running').length, false);
  set('n-lessons', l.length, l.length > 0);
}

function draw() {
  const main = document.getElementById('main');
  // a redraw must not take the keyboard away in the middle of a word
  const f0 = document.activeElement, had = f0 && main.contains(f0) && f0.id ? { id: f0.id, a: f0.selectionStart, b: f0.selectionEnd } : null;
  main.textContent = '';
  drawUsage();
  for (const b of document.querySelectorAll('nav button')) b.classList.toggle('on', b.dataset.tab === tab);
  const snap = data && data.snapshot;
  counts(snap);
  if (!snap) { main.append(el('div', 'empty', 'No snapshot yet. Claude HQ sends one while it is open on the PC (once its phone view keys are set).')); return; }
  ({ todo: drawTodo, board: drawBoard, notes: drawNotes, running: drawRunning, lessons: drawLessons }[tab] || drawTodo)(snap, main);
  main.append(el('footer', null, (snap.app ? 'Claude HQ ' + snap.app + ' · ' : '') + 'refreshes by itself'));
  const again = had && document.getElementById(had.id);
  if (again && !again.disabled) { again.focus({ preventScroll: true }); try { again.setSelectionRange(had.a, had.b); } catch {} }
}

function drawAge() {
  const age = document.getElementById('age'), stale = document.getElementById('stale');
  if (!data) return;
  // ages on the server's clock: (server now - event) at fetch time, plus the time since that fetch
  const sinceFetch = Date.now() - fetchedAt;
  const contact = data.lastContact ? data.now - data.lastContact + sinceFetch : null;
  age.textContent = data.lastContact ? 'updated ' + ago(contact) : 'never updated';
  if (data.changedAt && data.lastContact && data.lastContact - data.changedAt > 60000) age.textContent += ' · last change ' + ago(data.now - data.changedAt + sinceFetch);
  if (contact == null || contact > STALE_MS) {
    stale.style.display = 'block';
    stale.textContent = data.lastContact ? `Claude HQ has not reported for ${ago(contact).replace(' ago', '')}: the PC is probably off or the app is closed. What you see is from then.` : 'Claude HQ has not sent anything yet.';
  } else stale.style.display = 'none';
}

// a refresh that gets no answer is given up after POLL_MAX_MS, or it would hold up every later one
const POLL_MAX_MS = 15000;
let fetchedAt = Date.now(), busy = false;
async function poll() {
  if (busy) return; busy = true;
  const c = new AbortController(), late = setTimeout(() => c.abort(), POLL_MAX_MS);
  try {
    const r = await fetch('data.json', { cache: 'no-store', signal: c.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    data = await r.json(); fetchedAt = Date.now(); skew = pcSkew(data);
    forget(); disarm(data.snapshot || {});
    const key = [data.changedAt, data.pc, data.paired].join();
    if (key !== lastDrawn) { lastDrawn = key; draw(); } else drawUsage();
    drawAge();
    if (tab === 'notes' && data.paired && data.pc && !notes.error && !(notes.open ? notes.text : notes.list)) loadNotes();
  } catch (e) {
    document.getElementById('age').textContent = 'cannot reach the server (' + (e.name === 'AbortError' ? 'no answer' : e.message) + ')';
  } finally { clearTimeout(late); busy = false; }
}

// "done" marks go with their line: once the list no longer has it, or it is open again later
function forget() {
  const s = data.snapshot || {}, t = s.todo || {}, has = new Set([...(t.items || []), ...(t.optional || [])].map((x) => (x.remind ? remindKey(x) : 'tick:' + x.id)).concat((s.lessons || []).map((l) => 'lesson:' + l.id)));
  for (const [k, m] of marks) if (m.state !== 'sent' && !/^(line|pair)/.test(k) && (!has.has(k) || (m.state === 'done' && Date.now() - m.at > 60000))) marks.delete(k);
}
function show(name) {
  project = null; tab = name; try { localStorage.setItem('hq-tab', tab); } catch {}
  if (tab === 'notes') { notes.error = ''; if (data && data.paired && data.pc) loadNotes(); } // always as it is on the PC now
  draw(); window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => show(b.dataset.tab));
document.getElementById('usage').addEventListener('click', (e) => { const on = document.getElementById('usageMore').classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', String(on)); });
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (TABS.includes(h) && h !== tab) show(h); });
// pressed before this page was closed, and no answer seen yet
for (const x of pendingAsks().filter((y) => Date.now() - y.at < PENDING_MS)) {
  marks.set(x.key, { state: 'sent', text: 'Sent to your PC…' });
  answerOf(x.id, Date.now()).then((a) => { setPending(pendingAsks().filter((y) => y.id !== x.id)); settle(x.key, a); });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
setInterval(drawAge, 10000);
poll();
