// A git worktree (e.g. D:\Code\app-feature, made with `git worktree add`) belongs to its main repo (D:\Code\app):
// Playbook lessons for the main repo's folder must reach a session working in the worktree too.
// mainFolder(cwd) gives the same place inside the main working tree, or null when cwd is not inside a linked worktree,
// git is missing or fails, or the repo is bare. Run once per tab (at its start); git gets 3 seconds.
const path = require('path');
const { execFileSync } = require('child_process');

function git(cwd, args, run) {
  return String(run('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })).trim();
}
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function mainFolder(cwd, run = execFileSync) {
  try {
    const top = git(cwd, ['rev-parse', '--show-toplevel'], run);
    const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], run);
    if (!top || !common || path.basename(common).toLowerCase() !== '.git') return null; // bare or unusual layout
    const mainTop = path.dirname(path.resolve(common));
    if (same(mainTop, top)) return null; // the main working tree itself, not a linked worktree
    return path.join(mainTop, path.relative(path.resolve(top), path.resolve(cwd)));
  } catch { return null; }
}

module.exports = { mainFolder };
