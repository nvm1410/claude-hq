// The documents of a project (since 0.24.0): text, tables, PDFs and pictures that sessions wrote, and the README. HQ
// learns of them from the steps it sees anyway: a file written or changed, a file handed to the manager, and a document a
// command names that has just been made. A file that a script writes without its name in the command is not seen. Only
// paths are kept (<data folder>/project-files.json), never what is in a file. Looked up on the disk while a project's
// page is open; what is gone is not shown.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { atomicWrite, loadItems } = require('./fsutil');

const EXT = 'md|markdown|pdf|csv|png|jpe?g|webp|gif';
const DOC = new RegExp(`\\.(?:${EXT})$`, 'i');
const NAMED = new RegExp(`"([^"\\r\\n]{1,300}?\\.(?:${EXT}))"|'([^'\\r\\n]{1,300}?\\.(?:${EXT}))'|([^\\s"'\`|<>;&()=,]{1,300}\\.(?:${EXT}))(?![\\w.-])`, 'gi');
const SKIP = /(?:^|[\\/])(?:\.[^\\/]+|node_modules|dist|build|vendor|fixtures|tests?|__tests__)[\\/]|[\\/](?:CLAUDE|AGENTS|MEMORY|SKILL|README)\.md$/i;
const CAP = 600, JUST_MS = 2 * 60_000, SHOWN = 12;
const low = (p) => path.resolve(p).toLowerCase();
const inside = (p, dir) => low(p).startsWith(low(dir).replace(/[\\/]$/, '') + path.sep);
const EDITS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];

// the documents a finished step (PostToolUse) names; just: only if the file has just been written
function named(ev, cwd) {
  const i = ev.tool_input || {}, abs = (p) => { const m = /^\/([a-z])\/(.*)$/i.exec(p); const q = m ? `${m[1]}:/${m[2]}` : p; return path.resolve(cwd || '.', q).replace(/^[a-z]:/, (x) => x.toUpperCase()); };
  let l = [], just = false;
  if (EDITS.includes(ev.tool_name)) l = [i.file_path];
  else if (ev.tool_name === 'SendUserFile') l = [i.path, i.file_path, ...(Array.isArray(i.files) ? i.files.map((f) => (f && f.path) || f) : [])];
  else if (['Bash', 'PowerShell'].includes(ev.tool_name)) { just = true; for (const m of String(i.command || '').slice(0, 20_000).matchAll(NAMED)) { l.push(m[1] || m[2] || m[3]); if (l.length >= 20) break; } }
  return { just, paths: [...new Set(l.filter((p) => typeof p === 'string' && DOC.test(p) && !/[*?$%\0]/.test(p)).map(abs))] };
}

// roots(): the code roots. folderOf(path) -> a promise of the project folder (main folder) a path lies in, or null
function createFiles(dataDir, { roots, folderOf, log = () => {}, now = Date.now, stat = fs.promises.stat, temp = os.tmpdir() }) {
  const FILE = path.join(dataDir, 'project-files.json');
  let data = { version: 1, items: [] }, timer = null; // { path, folder: its project's main folder, rel: its place in a worktree or '', at }
  const got = loadItems(FILE, { log, fix: (x) => (typeof x.path === 'string' && x.path && typeof x.folder === 'string' && x.folder ? { ...x, rel: typeof x.rel === 'string' ? x.rel : '' } : null) });
  const { locked } = got;
  if (got.data) data = { ...data, ...got.data };
  const save = () => { clearTimeout(timer); timer = null; if (!locked) atomicWrite(FILE, JSON.stringify(data, null, 1)); };
  if (got.dropped) save();
  const later = () => { if (!timer) { timer = setTimeout(save, 2000); if (timer.unref) timer.unref(); } };
  const shown = new Map(); // main folder, lower case -> [{ path, name, at }]

  // own: the session's own project folders, for a document outside every repository (a folder with reports)
  async function step(ev, cwd, own) {
    const { just, paths } = named(ev, cwd); let news = false;
    for (const p of paths) {
      if (SKIP.test(p) || inside(p, temp)) continue;
      const s = await stat(p).catch(() => null); if (!s || !s.isFile() || (just && now() - s.mtimeMs > JUST_MS)) continue;
      const root = roots().find((r) => inside(p, r)), repo = await folderOf(p), folder = repo || (root ? own[0] : null);
      if (!folder) continue;
      let rel = '';
      if (repo && !inside(p, repo)) for (let d = path.dirname(p); d !== path.dirname(d); d = path.dirname(d)) if (await stat(path.join(d, '.git')).catch(() => null)) { rel = path.relative(d, p); break; }
      const same = (x) => low(x.path) === low(p) || (rel && x.rel === rel && x.folder === folder);
      data.items = [{ path: p, folder, rel, at: now() }, ...data.items.filter((x) => !same(x))].slice(0, CAP); later(); news = true;
    }
    return news;
  }
  // looks at the disk for these main folders; true when what is shown changed
  async function check(folders) {
    let news = false;
    for (const f of folders) {
      const mine = data.items.filter((x) => low(x.folder) === low(f)).slice(0, 60).flatMap((x) => [[x.path, x.rel && path.join(f, x.rel)]]);
      const got = await Promise.all([...mine, [path.join(f, 'README.md')]].map(async ([p, alt]) => {
        for (const q of [p, alt]) { const s = q && await stat(q).catch(() => null); if (s && s.isFile()) return { path: q, name: path.basename(q), at: Math.round(s.mtimeMs) }; }
        return null;
      }));
      const l = got.filter((x, i, a) => x && a.findIndex((y) => y && low(y.path) === low(x.path)) === i).sort((a, b) => b.at - a.at);
      if (JSON.stringify(l) !== JSON.stringify(shown.get(low(f)) || [])) news = true;
      shown.set(low(f), l);
    }
    return news;
  }
  const list = (folders) => folders.flatMap((f) => shown.get(low(f)) || []).sort((a, b) => b.at - a.at).slice(0, SHOWN);
  return { step, check, list, save };
}

module.exports = { createFiles, named };
