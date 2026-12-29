// What the project list and a project's page show (since 0.24.0), worked out from what HQ has already: board cards, open
// prompts, the to-do list, open and closed sessions, the Running register, the Playbook and the usage log of Keys.
// Nothing is written here. The page (src/renderer/projects.js) and the phone (forPhone) only draw it.
const path = require('path');
const { isLater } = require('./todos');

const QUIET_MS = 14 * 86400_000;  // no work for this long, and nothing open: folded in the list
const DONE_MS = 30 * 86400_000, MAX = 12;
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const low = (p) => String(p).toLowerCase().replace(/[\\/]+/g, '\\').replace(/\\$/, '');
const inside = (p, dir) => low(p) === low(dir) || low(p).startsWith(low(dir) + '\\');
const cut = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// what a name or a path that somebody typed belongs to: a path by its folder, a name by the project's names and folders
function matcher(projects) {
  const dirs = projects.flatMap((p) => p.folders.map((f) => [f, p])).sort((a, b) => b[0].length - a[0].length), names = new Map();
  const add = (n, p) => { const k = norm(n); if (k) names.set(k, names.has(k) && names.get(k) !== p ? null : p); };
  for (const p of projects) for (const f of p.folders) add(path.win32.basename(f), p);
  for (const p of projects) for (const n of p.aka || []) if (!names.has(norm(n))) add(n, p);
  for (const p of projects) names.set(norm(p.name), p); // the name on the screen wins
  return (s) => { const t = String(s || '').trim(); if (!t) return null; if (/^[a-z]:[\\/]/i.test(t)) { const d = dirs.find(([f]) => inside(t, f)); return d ? d[1] : null; } return names.get(norm(t)) || null; };
}
// "Bakery website - order form" on the page of its own project is "order form"
function taskName(name, p) {
  const m = /^(.+?)\s[-–—]\s(.+)$/.exec(name); if (!m) return name;
  const mine = [p.name, ...(p.aka || []), ...p.folders.map((f) => path.win32.basename(f))].map(norm);
  return mine.includes(norm(m[1])) ? m[2][0].toUpperCase() + m[2].slice(1) : name;
}

const PR_DONE_MS = 30 * 86400_000, DEC_MAX = 20;
const prState = (p) => (p.state === 'open' ? [p.draft ? 'draft' : '', p.checks || (p.draft ? '' : 'open')].filter(Boolean).join(' · ') : p.state);
// prs(folders) -> what GitHub said (github.js ofRepos), decisions: the list of decisions.js, files(folders) -> project-files.js
// s: { projects, folders(tab) -> its main folders, main(dir) -> main folder or null, tabs [{ id, name, role, live, keys, limit, cwd }],
//   card(id) -> the card as shown, prompts [{ tabId, since }], todos, closed [{ id, name, cwd, card, closedAt, summary, cleared, folders }], running, lessons, keys }
function build(s, now = Date.now()) {
  const of = matcher(s.projects), empty = () => ({ waits: [], work: [], idle: [], finished: [], running: [], lessons: [], keys: [], prs: null, decisions: [], files: [] });
  const pages = new Map(s.projects.map((p) => [p, { id: p.id, name: p.name, folders: p.folders, lastAt: p.lastAt || 0, ...empty() }]));
  const none = { id: '', name: 'No project', folders: [], lastAt: 0, ...empty() };
  const placesOf = (x) => { const l = [...new Set(s.folders(x).map((f) => of(f)).filter(Boolean))]; return l.length ? l : []; };
  const each = (ps, f) => { if (!ps.length) f(none, null); else for (const p of ps) f(pages.get(p), p); };

  for (const t of s.tabs) {
    if (t.role === 'lead' || t.role === 'assistant') continue; // they work for every project
    const c = s.card(t.id) || {}, ps = placesOf(t), pr = s.prompts.find((x) => x.tabId === t.id);
    const busy = ['working', 'starting'].includes(t.live) || t.keys > 0;
    each(ps, (g, p) => {
      const name = p ? taskName(t.name, p) : t.name, also = ps.filter((x) => x !== p).map((x) => x.name), at = c.updatedAt || 0;
      if (at > g.lastAt) g.lastAt = at;
      if (pr) g.waits.push({ k: 'prompt', text: 'Waits for your answer in its terminal', who: t.name, tab: t.id, at: pr.since });
      if (c.ready) g.waits.push({ k: 'ready', text: c.headline || name, yes: c.ready.yes, links: c.ready.links, facts: c.ready.facts || '', who: t.name, tab: t.id, at });
      else if (c.needs || c.status === 'blocked') g.waits.push({ k: 'question', text: c.needs || 'Blocked' + (c.headline ? ': ' + c.headline : ''), who: t.name, tab: t.id, at });
      if (!p) return; // without a project only what waits for the manager is worth a line
      const row = { name, tab: t.id, text: c.headline || '', also, progress: typeof c.progress === 'number' ? c.progress : null, at };
      if (busy || t.limit) g.work.push({ ...row, ...(t.limit ? { limit: { until: t.limit.until, auto: !!t.limit.auto } } : {}) });
      else if (c.status === 'done') g.finished.push({ name, tab: t.id, text: c.headline || '', at });
      else if (!pr && !c.ready && !c.needs && c.status !== 'blocked') g.idle.push(row);
    });
  }
  for (const x of s.closed) {
    const c = x.card || {}, ready = !x.cleared && c.ready;
    each(placesOf(x), (g, p) => {
      if (ready) g.waits.push({ k: 'ready', text: c.headline || x.name, yes: ready.yes, links: ready.links, facts: ready.facts || '', who: x.name, closed: x.id, at: c.updatedAt || x.closedAt });
      if (!p) return;
      if (x.closedAt > g.lastAt) g.lastAt = x.closedAt;
      if (!ready && now - x.closedAt < DONE_MS) g.finished.push({ name: taskName(x.name, p), closed: x.id, text: cut(x.summary || c.headline, 200), at: x.closedAt });
    });
  }
  for (const i of s.todos) {
    if (isLater(i)) continue;
    let p = of(i.project);
    if (!p && i.session) { const who = [...s.tabs, ...s.closed].find((x) => x.id === i.session.id), l = who ? placesOf(who) : []; if (l.length === 1) p = l[0]; }
    (p ? pages.get(p) : none).waits.push({ k: 'todo', text: i.text, todo: i.id, optional: !!i.optional, project: p ? '' : i.project || '', at: i.createdAt });
  }
  const put = (p, list, v) => { if (p) pages.get(p)[list].push(v); };
  for (const r of s.running) if (!['stopped', 'cancelled'].includes(r.status)) put(of(r.project), 'running', { id: r.id, name: r.name, status: r.status, text: cut([r.short || r.schedule, r.cost].filter(Boolean).join(' · '), 60) });
  for (const l of s.lessons) if (l.scope === 'project' && ['approved', 'proposed'].includes(l.status)) put(of(l.folder), 'lessons', { id: l.id, title: l.title || cut(l.text, 80), pending: l.status === 'proposed' });
  for (const k of s.keys) for (const p of new Set((k.usage || []).filter((u) => u.cwd && !u.refused).map((u) => of(s.main(u.cwd) || u.cwd)).filter(Boolean))) put(p, 'keys', { name: k.name });

  // a decision belongs to the session's projects at that time, or to the one its to-do names
  for (const d of s.decisions || []) {
    const p = of(d.project), ps = p ? [p] : [...new Set((d.folders || []).map(of).filter(Boolean))];
    for (const x of ps) { const g = pages.get(x); if (g.decisions.length < DEC_MAX) g.decisions.push({ kind: d.kind, text: d.text, answer: d.answer || '', who: (d.who && d.who.name) || '', at: d.at }); }
  }
  for (const p of s.projects) {
    const g = pages.get(p), r = s.prs && s.prs(p.folders);
    if (s.files) g.files = s.files(p.folders);
    if (!r) continue;
    const rows = r.list.filter((x) => x.state === 'open' || now - (x.endedAt || 0) < PR_DONE_MS).map((x) => ({ number: x.number, title: x.title, url: x.url, open: x.state === 'open', text: prState(x), at: x.state === 'open' ? null : x.endedAt }));
    rows.sort((a, b) => b.open - a.open || (b.at || 0) - (a.at || 0) || b.number - a.number);
    if (rows.length || r.why) g.prs = { open: rows.filter((x) => x.open).length, rows, at: r.at, why: r.why };
  }

  const RANK = { prompt: 0, question: 0, ready: 1, todo: 2 }, newest = (a, b) => (b.at || 0) - (a.at || 0);
  const all = [...pages.values(), none];
  for (const g of all) {
    g.waits.sort((a, b) => RANK[a.k] + (a.optional ? 1 : 0) - RANK[b.k] - (b.optional ? 1 : 0) || newest(a, b));
    g.work.sort(newest); g.idle.sort(newest); g.finished = g.finished.sort(newest).slice(0, MAX);
    g.running.sort((a, b) => (a.status === 'running') - (b.status === 'running')); // what is not simply running first
    g.asks = g.waits.filter((w) => w.k !== 'ready' && !w.optional).length; g.ready = g.waits.filter((w) => w.k === 'ready').length;
    g.quiet = !g.asks && !g.ready && !g.work.length && now - g.lastAt > QUIET_MS;
  }
  const level = (g) => (g.asks ? 0 : g.ready ? 1 : g.work.length ? 2 : 3);
  const list = all.filter((g) => g !== none).sort((a, b) => level(a) - level(b) || b.lastAt - a.lastAt || (a.name < b.name ? -1 : 1));
  return none.waits.length ? [...list, none] : list;
}

// For the phone page: no key names, no file names, no folders' paths, no texts of prompts (its snapshot can be read without pairing)
function forPhone(list) {
  return list.map((g) => ({ id: g.id, name: g.name, folders: g.folders.length, lastAt: g.lastAt, asks: g.asks, ready: g.ready, quiet: g.quiet,
    waits: g.waits.map((w) => ({ k: w.k, text: w.text, yes: w.yes || '', facts: w.facts || '', links: (w.links || []).map((l) => l.label), who: w.who || '', optional: !!w.optional, project: w.project || '', at: w.at || null })),
    work: g.work.map((w) => ({ name: w.name, text: w.text, also: w.also, progress: w.progress, limit: !!w.limit })), idle: g.idle.map((w) => ({ name: w.name, text: w.text })),
    finished: g.finished.map((w) => ({ name: w.name, at: w.at })), running: g.running.map((r) => ({ name: r.name, status: r.status, text: r.text })), lessons: g.lessons.map((l) => ({ title: l.title, pending: l.pending })),
    prs: g.prs && g.prs.at ? { open: g.prs.open, at: g.prs.at, rows: g.prs.rows.map((r) => ({ number: r.number, title: r.title, text: r.text, at: r.at })) } : null, decisions: g.decisions.map((d) => ({ kind: d.kind, text: d.text, answer: d.answer, at: d.at })) }));
}

module.exports = { build, forPhone, matcher, taskName, QUIET_MS };
