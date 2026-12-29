// Projects (since 0.24.0): one or more folders the manager thinks of as one thing. HQ makes one for each main folder a
// session works in: a git worktree belongs to its main folder (src/worktree.js). HQ also sees in which folders a session
// changes files (its Write and Edit steps), so one that works on two projects shows on both. The Team Lead can join
// folders, take one out again and change the name (hq project_update). What a project's page shows is worked out from the
// boards, lists and registers there are: src/project-view.js.
// Stored in <data folder>/projects.json; a version before 0.24.0 never reads it.
const fs = require('fs');
const path = require('path');
const { atomicWrite, loadItems, texts } = require('./fsutil');
const { cleanLine } = require('./safe-text');

const NAME_MAX = 60, SEEN_CAP = 1000, SAVE_MS = 2000;
const low = (p) => path.resolve(p).toLowerCase();
const inside = (p, dir) => low(p) === low(dir) || low(p).startsWith(low(dir).replace(/[\\/]$/, '') + path.sep);

// roots(): the code roots; mainFolder(dir): src/worktree.js, a promise of the main folder or null
function createProjects(dataDir, { roots, mainFolder, log = () => {}, onChange = () => {}, now = Date.now, exists = fs.existsSync }) {
  const FILE = path.join(dataDir, 'projects.json');
  // items: { id, name, named: by whom, aka: [names it had], folders: [path], lastAt }. seen: { "<folder, lower case>": its main folder }
  let data = { version: 1, next: 1, items: [], seen: {} };
  const got = loadItems(FILE, { log, fix: (x) => (typeof x.id === 'string' && typeof x.name === 'string' && x.name && texts(x.folders).length ? { ...x, aka: texts(x.aka), folders: texts(x.folders), lastAt: Number(x.lastAt) || 0 } : null) });
  const { locked } = got;
  if (got.data) data = { ...data, ...got.data, seen: Object.fromEntries(Object.entries(got.data.seen || {}).filter(([, v]) => typeof v === 'string' && v)) };
  data.next = Math.max(Number(data.next) || 1, ...data.items.map((x) => (Number(x.id.slice(1)) || 0) + 1));
  let timer = null;
  function save() {
    clearTimeout(timer); timer = null;
    if (!locked) atomicWrite(FILE, JSON.stringify(data, null, 1));
  }
  if (got.dropped) save();
  const later = () => { if (!timer) { timer = setTimeout(save, SAVE_MS); if (timer.unref) timer.unref(); } };

  // the main folder of a path, or null when it is no project of its own: a code root itself, or a place outside
  // everything known (temp folders, the user folder). dir: a folder; a session's own folder counts wherever it is (own)
  async function resolve(dir, own = false) {
    const k = low(dir);
    if (data.seen[k]) return data.seen[k];
    const root = roots().find((r) => inside(dir, r));
    if (root && low(root) === k) return null;
    if (!root && !own) { const p = data.items.find((x) => x.folders.some((f) => inside(dir, f))); return p ? p.folders.find((f) => inside(dir, f)) : null; }
    // the nearest folder with .git below the root, else the first folder below the root
    const first = root ? path.join(root, path.relative(root, dir).split(path.sep)[0]) : path.resolve(dir);
    let top = null;
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
      if (exists(path.join(d, '.git'))) { top = d; break; }
      if (low(d) === low(first) || d === path.dirname(d)) break;
    }
    const at = top || first, main = (top && await mainFolder(top)) || at;
    const all = data.items.flatMap((x) => x.folders);
    const known = all.find((f) => low(f) === low(main)) || (!root && !top && all.find((f) => inside(dir, f))); // as it is written already; or a folder inside one
    if (!known && !exists(main)) return null; // it is gone from the disk and nothing is known about it
    const keys = Object.keys(data.seen);
    if (keys.length >= SEEN_CAP) for (const x of keys.slice(0, SEEN_CAP / 10)) delete data.seen[x];
    data.seen[k] = known || main; later();
    return data.seen[k];
  }
  const ofFolder = (f) => data.items.find((x) => x.folders.some((y) => low(y) === low(f))) || null;
  // somebody works in this main folder: its project, made when there is none
  function used(folder, at = now()) {
    let p = ofFolder(folder);
    if (!p) { p = { id: 'P' + data.next++, name: path.basename(folder) || folder, aka: [], folders: [folder], lastAt: at }; data.items.push(p); log('projects: new,', p.id); later(); onChange(); }
    else if (at > (p.lastAt || 0)) { const news = at - (p.lastAt || 0) > 30_000; p.lastAt = at; later(); if (news) onChange(); }
    return p;
  }
  // a session's folder; a file it changed. Resolves to the main folder or null
  async function cwd(tab, at) { const f = await resolve(tab.cwd, true); if (f) used(f, at); return f; }
  const repo = async (p) => { const f = await resolve(path.dirname(p)); return f && exists(path.join(f, '.git')) ? f : null; };
  // a file it changed: only a repository counts, or a folder with documents would show every session
  async function file(p, at) { const f = await repo(p); if (f) used(f, at); return f; }
  // what is known already, without waiting: the main folders of a session (its own first, then where it changed files)
  const own = (dir) => data.seen[low(dir)] || null;
  const foldersOf = (tab) => [...new Set([own(tab.cwd), ...Object.keys(tab.touched || {})].filter(Boolean))];

  const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  function find(ref) {
    const r = String(ref || '').trim(); if (!r) return null;
    const by = data.items.find((x) => x.id.toLowerCase() === r.toLowerCase()) || (path.isAbsolute(r) && ofFolder(r));
    if (by) return by;
    const hit = data.items.filter((x) => [x.name, ...x.aka].some((n) => norm(n) === norm(r)));
    if (hit.length > 1) throw new Error(`"${r}" is the name of ${hit.length} projects: use the id (${hit.map((x) => x.id).join(', ')}).`);
    return hit[0] || data.items.find((x) => x.folders.some((f) => norm(path.basename(f)) === norm(r))) || null;
  }
  // a = { project, name, add_folder, remove_folder } -> what was done
  async function update(a, by) {
    const p = find(a.project); if (!p) throw new Error(`No project "${a.project}". Projects: ${data.items.map((x) => `${x.name} (${x.id})`).join(', ') || 'none yet'}.`);
    const did = [];
    let add = null, out = null;
    if (a.add_folder) {
      if (!path.isAbsolute(a.add_folder)) throw new Error('add_folder must be a full path.');
      add = await resolve(a.add_folder, true); if (!add) throw new Error('add_folder must be an existing folder below the code root, not the root itself.');
    }
    if (a.remove_folder) {
      out = p.folders.find((f) => low(f) === (path.isAbsolute(a.remove_folder) ? low(a.remove_folder) : '')); if (!out) throw new Error(`${p.name} has no folder "${a.remove_folder}". Its folders: ${p.folders.join(', ')}.`);
      if (p.folders.length === 1) throw new Error('A project keeps at least one folder.');
    }
    const name = a.name == null ? '' : cleanLine(String(a.name)).trim().slice(0, NAME_MAX);
    if (a.name != null && !name) throw new Error('name is empty.');
    if (name && data.items.some((x) => x !== p && norm(x.name) === norm(name))) throw new Error(`Another project has the name "${name}" already. To make them one, add its folder with add_folder.`);
    if (!add && !out && !name) throw new Error('Say what to change: name, add_folder or remove_folder.');
    if (add && ofFolder(add) !== p) {
      const from = ofFolder(add);
      if (from) { from.folders = from.folders.filter((f) => low(f) !== low(add)); p.lastAt = Math.max(p.lastAt || 0, from.lastAt || 0); if (!from.folders.length) { data.items = data.items.filter((x) => x !== from); p.aka = [...new Set([...p.aka, from.name, ...from.aka])]; } }
      p.folders.push(add); did.push(`${path.basename(add)} belongs to ${p.name} now`);
    }
    if (out) { p.folders = p.folders.filter((f) => f !== out); p.aka = p.aka.filter((n) => norm(n) !== norm(path.basename(out))); const lastAt = p.lastAt; used(out, lastAt); did.push(`${path.basename(out)} is a project of its own again`); }
    if (name && name !== p.name) { p.aka = [...new Set([p.name, ...p.aka])].filter((n) => n !== name); p.name = name; p.named = by; did.push(`the name is "${name}" now`); }
    save(); onChange();
    return { p, did: did.join('; ') || 'nothing was different' };
  }
  const listText = () => data.items.slice().sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)).map((p) => `${p.id} ${p.name}: ${p.folders.join(', ')}`).join('\n') || 'No projects yet.';
  return { cwd, file, repo, own, foldersOf, used, find, update, listText, snapshot: () => data.items, seen: () => data.seen, save: () => { if (timer) save(); } };
}

module.exports = { createProjects };
