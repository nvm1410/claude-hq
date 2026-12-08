// Claude HQ phone view: polls /data.json and draws the Board, the Running register and the lessons waiting for a
// decision. View-only. Every string from the snapshot is put in with textContent (never as HTML).
'use strict';
const POLL_MS = 20000;
const STALE_MS = 5 * 60 * 1000; // Claude HQ sends a heartbeat at least every 2 minutes while it is open
let data = null, skew = 0, lastDrawn = null, tab = 'board';
try { tab = localStorage.getItem('hq-tab') || 'board'; } catch {}
if (['#board', '#running', '#lessons'].includes(location.hash)) tab = location.hash.slice(1); // e.g. a bookmark to Running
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
const LIVE = { working: 'working', waiting: 'waiting', needs_approval: 'approve in terminal', paused: 'paused', starting: 'starting', exited: 'stopped' }; // as in Claude HQ

function expander(key, summaryNode, bodyNodes, cls) {
  const d = el('details', cls);
  if (open.has(key)) d.open = true;
  d.addEventListener('toggle', () => { d.open ? open.add(key) : open.delete(key); });
  d.append(summaryNode, ...bodyNodes);
  return d;
}

function drawBoard(snap, main) {
  const cards = (snap.board || []).slice();
  const rank = (c) => (c.status === 'needs_input' || c.status === 'blocked' || c.live === 'needs_approval' ? 0 : c.closed ? 3 : c.status === 'done' ? 2 : 1);
  cards.sort((a, b) => rank(a) - rank(b) || (a.role === 'lead' ? -1 : b.role === 'lead' ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!cards.length) main.append(el('div', 'empty', 'No sessions on the board.'));
  for (const c of cards) {
    const need = c.status === 'needs_input' || c.status === 'blocked';
    const card = el('div', 'card' + (need ? ' need' : ''));
    const row = el('div', 'row');
    row.append(el('span', 'name', c.name || '(no name)'));
    if (c.status) row.append(el('span', 'pill ' + c.status, LABEL[c.status] || c.status));
    row.append(el('span', 'live ' + (c.live || ''), c.closed ? 'closed' : LIVE[c.live] || c.live || ''));
    card.append(row);
    card.append(el('div', 'head', c.headline || (c.closed ? 'Closed' : 'No card yet')));
    if (c.needs) card.append(el('div', 'needs', c.needs));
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
    if (l.why) { const d = el('div', 'kv'); d.append(el('b', null, 'Why: '), document.createTextNode(l.why)); more.push(d); }
    if (l.flagNote) { const d = el('div', 'kv'); d.append(el('b', null, 'Team Lead: '), document.createTextNode(l.flagNote)); more.push(d); }
    more.push(el('div', 'meta', [l.scope === 'all' ? 'all sessions' : 'only ' + (l.folder || 'one project'), l.from ? 'from ' + l.from : '', l.createdAt ? ago(since(l.createdAt)) : ''].filter(Boolean).join(' · ')));
    card.append(...more);
    main.append(card);
  }
  if (list.length) main.append(el('footer', null, 'Approve or reject lessons in Claude HQ on the PC.'));
}

function counts(snap) {
  const b = snap ? snap.board || [] : [], r = snap ? snap.running || [] : [], l = snap ? snap.lessons || [] : [];
  const needs = b.filter((c) => c.status === 'needs_input' || c.status === 'blocked' || c.live === 'needs_approval').length;
  const set = (id, n, hot) => { const e = document.getElementById(id); e.textContent = n; e.className = 'n' + (hot ? ' hot' : ''); };
  set('n-board', needs || b.length, needs > 0);
  set('n-running', r.filter((p) => p.status === 'running').length, false);
  set('n-lessons', l.length, l.length > 0);
}

function draw() {
  const main = document.getElementById('main');
  main.textContent = '';
  for (const b of document.querySelectorAll('nav button')) b.classList.toggle('on', b.dataset.tab === tab);
  const snap = data && data.snapshot;
  counts(snap);
  if (!snap) { main.append(el('div', 'empty', 'No snapshot yet. Claude HQ sends one while it is open on the PC (once its phone view keys are set).')); return; }
  ({ board: drawBoard, running: drawRunning, lessons: drawLessons }[tab] || drawBoard)(snap, main);
  const f = el('footer', null, (snap.app ? 'Claude HQ ' + snap.app + ' · ' : '') + 'view only · refreshes by itself');
  main.append(f);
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

let fetchedAt = Date.now(), busy = false;
async function poll() {
  if (busy) return; busy = true;
  try {
    const r = await fetch('data.json', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    data = await r.json(); fetchedAt = Date.now(); skew = pcSkew(data);
    const key = String(data.changedAt);
    if (key !== lastDrawn) { lastDrawn = key; draw(); }
    drawAge();
  } catch (e) {
    document.getElementById('age').textContent = 'cannot reach the server (' + e.message + ')';
  } finally { busy = false; }
}

for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => {
  tab = b.dataset.tab; try { localStorage.setItem('hq-tab', tab); } catch {}
  draw(); window.scrollTo(0, 0);
});
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (['board', 'running', 'lessons'].includes(h) && h !== tab) { tab = h; draw(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
setInterval(drawAge, 10000);
poll();
