// A git worktree (e.g. D:\Code\app-feature, made with `git worktree add`) belongs to its main repo (D:\Code\app):
// Playbook lessons for the main repo's folder must reach a session working in the worktree too.
// mainFolder(cwd) resolves to the same place inside the main working tree, or null when cwd is not inside a linked
// worktree, git is missing or fails, or the repo is bare. git runs asynchronously (never blocking the main thread),
// at most 3 seconds per call, and once per folder: known(cwd) gives a finished answer without waiting.
const path = require('path');
const { execFile } = require('child_process');

function execGit(cmd, args, opts) {
  return new Promise((resolve, reject) => execFile(cmd, args, opts, (e, out) => (e ? reject(e) : resolve(out))));
}
async function git(cwd, args, run) {
  return String(await run('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 3000, windowsHide: true })).trim();
}
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

async function lookup(cwd, run) {
  try {
    const [top, common] = await Promise.all([
      git(cwd, ['rev-parse', '--show-toplevel'], run),
      git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], run),
    ]);
    if (!top || !common || path.basename(common).toLowerCase() !== '.git') return null; // bare or unusual layout
    const mainTop = path.dirname(path.resolve(common));
    if (same(mainTop, top)) return null; // the main working tree itself, not a linked worktree
    return path.join(mainTop, path.relative(path.resolve(top), path.resolve(cwd)));
  } catch { return null; }
}

const cache = new Map(); // folder (lower case) -> { promise, done, value }
function mainFolder(cwd, run = execGit) {
  if (run !== execGit) return lookup(cwd, run); // tests pass their own runner: no cache
  const k = path.resolve(cwd).toLowerCase();
  if (!cache.has(k)) {
    const e = { done: false, value: null };
    e.promise = lookup(cwd, run).then((v) => { e.done = true; e.value = v; return v; });
    cache.set(k, e);
  }
  return cache.get(k).promise;
}
// the answer if the lookup for this folder has finished, else undefined
function known(cwd) {
  const e = cache.get(path.resolve(cwd).toLowerCase());
  return e && e.done ? e.value : undefined;
}

module.exports = { mainFolder, known };
