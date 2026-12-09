// Tests for src/worktree.js (a git worktree gets its main repo's project lessons), with a real temp git repo.
// Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { mainFolder, known } = require('../src/worktree');
const { createLessons } = require('../src/lessons');

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { stdio: 'ignore', windowsHide: true });
let hasGit = true;
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { hasGit = false; }

test('a linked worktree maps to the same place in its main repo; the main repo and other folders map to null', { skip: !hasGit && 'git not found' }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hq-wt-')));
  const main = path.join(root, 'app'), wt = path.join(root, 'app-feature');
  fs.mkdirSync(path.join(main, 'src'), { recursive: true });
  fs.writeFileSync(path.join(main, 'src', 'a.txt'), 'a');
  git(main, 'init', '-q');
  git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'add', '.');
  git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
  git(main, 'worktree', 'add', '-q', wt);
  const norm = (p) => p && path.resolve(p).toLowerCase();
  assert.strictEqual(known(wt), undefined); // nothing looked up yet
  const p = mainFolder(wt);
  assert.ok(p instanceof Promise); // git runs in the background, never blocking the caller
  assert.strictEqual(norm(await p), norm(main));
  assert.strictEqual(norm(known(wt)), norm(main)); // cached per folder
  assert.strictEqual(mainFolder(wt), p);
  assert.strictEqual(norm(await mainFolder(path.join(wt, 'src'))), norm(path.join(main, 'src')));
  assert.strictEqual(await mainFolder(main), null);
  assert.strictEqual(await mainFolder(root), null); // not a repo
  // the main repo's project lessons reach a tab in the worktree (lessonCwd), other projects' lessons do not
  const L = createLessons(fs.mkdtempSync(path.join(os.tmpdir(), 'hq-wtl-')));
  L.propose({ title: 'A', text: 'Main repo rule.', scope: 'project', folder: main, source: 'manager', approved: true });
  L.propose({ title: 'B', text: 'Other project rule.', scope: 'project', folder: path.join(root, 'other'), source: 'manager', approved: true });
  const tab = { role: 'worker', cwd: wt, lessonCwd: known(wt) };
  assert.match(L.promptText(tab), /Main repo rule/);
  assert.doesNotMatch(L.promptText(tab), /Other project rule/);
  assert.match(L.readText(tab), /Main repo rule/);
  assert.doesNotMatch(L.promptText({ role: 'worker', cwd: wt }), /Main repo rule/); // without the mapping: none
});

test('git failing or missing gives null (the plain folder is used)', async () => {
  assert.strictEqual(await mainFolder(os.tmpdir(), () => { throw new Error('git not found'); }), null);
  assert.strictEqual(await mainFolder(os.tmpdir(), () => Promise.reject(new Error('timeout'))), null);
  assert.strictEqual(await mainFolder(os.tmpdir(), async () => ''), null);
});
