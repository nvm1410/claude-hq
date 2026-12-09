// Is a "project" folder really a folder of projects? A project lesson applies to its folder and every folder under
// it (src/lessons.js appliesTo), so a lesson for D:\Code reaches every session like an "all sessions" one. Such a
// folder is refused for a project-scoped proposal, and a lesson the Team Lead approved for one gets the manager's
// "check" badge like an all-sessions lesson.
const fs = require('fs');
const path = require('path');

// what makes a folder a project of its own
const MARKERS = ['.git', 'package.json', 'CLAUDE.md', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', 'pubspec.yaml', 'pom.xml', 'build.gradle'];
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'vendor', 'packages', 'apps', 'libs']);

const norm = (p) => { const r = path.resolve(String(p)).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? r.toLowerCase() : r; };
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
function isProject(dir) { return MARKERS.some((m) => exists(path.join(dir, m))); }
function under(child, parent) { const c = norm(child), p = norm(parent); return c === p || c.startsWith(p + path.sep); }

// '' when the folder is one project; otherwise why it is wider than that
function wideFolder(folder, roots = [], home = '') {
  if (!folder) return '';
  const f = path.resolve(folder);
  if (path.parse(f).root.replace(/[\\/]+$/, '').toLowerCase() === f.replace(/[\\/]+$/, '').toLowerCase()) return 'a drive root';
  if (home && norm(home) === norm(f)) return 'your home folder';
  for (const r of roots) if (r && under(r, f)) return norm(r) === norm(f) ? 'a code root' : 'a folder holding a code root';
  let subs = [];
  try { subs = fs.readdirSync(f, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP.has(d.name.toLowerCase())); } catch { return ''; }
  // a folder that is no project itself but holds one, or a project holding two or more repos of their own
  // (a repo with frontend/ and backend/ inside is still one project)
  const projects = subs.filter((d) => isProject(path.join(f, d.name))).length;
  const repos = subs.filter((d) => exists(path.join(f, d.name, '.git'))).length;
  if ((projects >= 1 && !isProject(f)) || repos >= 2) return `a folder holding other projects (${Math.max(projects, repos)})`;
  return '';
}

module.exports = { wideFolder, isProject };
