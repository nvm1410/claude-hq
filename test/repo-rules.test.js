// Rules for this repo that used to live as Playbook lessons, enforced. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// every selector of every rule in a stylesheet (inside @media too), whitespace collapsed
function selectors(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [], re = /([^{}]+)\{/g;
  let m;
  while ((m = re.exec(css))) {
    const s = m[1].trim();
    if (s.startsWith('@') || /^(from|to|\d+%)$/.test(s)) continue;
    for (const p of s.split(',')) out.push(p.trim().replace(/\s+/g, ' '));
  }
  return out;
}
// the declarations of every rule whose selector list includes `sel`
function declsFor(css, sel) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [], re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) if (m[1].split(',').map((x) => x.trim().replace(/\s+/g, ' ')).includes(sel)) out.push(m[2]);
  return out.join(';');
}

test('new CSS rules are scoped under their component\'s id (#actbar .act), never a bare class', () => {
  const base = new Set(require('./fixtures/css-unscoped.json').selectors);
  const bad = [...new Set(selectors(read('src/renderer/style.css')).filter((s) => !s.startsWith('#') && !base.has(s)))];
  assert.deepStrictEqual(bad, [], 'scope these under their component id (e.g. "#pbView .x"), and grep src/renderer for the class name first: ' + bad.join(' | '));
});

// text boxes that show the manager's own text (board cards, needs box, Playbook rows, Running rows, Keys): a long
// unbroken string (a 120-character URL) must wrap, never widen the panel. npm run test:ui checks it on screen with
// copies of the real lessons.json and running.json at the narrowest width.
const WRAPPING = ['#cards .card .hl', '#cards .card .sum', '#cards .card .needs', '#cards .card .next', '#cards .card .skipd', '#cards .card .readyl', '#cards .card .rlinks', '#cards .card .limitl', '#limit',
  '#pbView .lesson .ltext', '#pbView .lesson .lwhy', '#pbView .lmeta .lfolder', '.rline .rv', '.rhrow .rhy', '#proj h1', '#proj .ph .sub', '#proj .it .b', '#proj .fl .a', '#prView .more',
  '#todo .ttext', '#todo .twho', '#todo .tq', '#todo .topts', '#todo .tmeta', '#keysView .kname', '#keysView .kprojs', '.modal .mbody', '#phoneBox .pname',
  '#search .sinfo', '#search .sname', '#search .smeta', '#search .ssnip', '#remView .rem .tx', '#remView .m', '#remView .rwarn', '#remView .remform .sum', '#remView .steps code', '#convo .cname', '#convo .cmeta', '#convo .ctext', '#wlock .wtext'];
test('text boxes with the manager\'s text wrap long unbroken strings (overflow-wrap: anywhere)', () => {
  const css = read('src/renderer/style.css');
  for (const sel of WRAPPING) assert.match(declsFor(css, sel), /overflow-wrap:\s*anywhere|word-break:\s*break-(all|word)/, sel);
});

// Every environment variable HQ's main process has reaches every terminal session and keys_run command (startPty
// copies process.env): a secret read from the environment must be deleted from it at once.
test('secrets read from the environment are deleted from process.env in the same file', () => {
  const SECRET = /TOKEN|SECRET|PASSW|PRIVATE|API_?KEY|_URL$/;
  const files = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => 'src/' + f);
  const missing = [];
  for (const f of files) {
    const src = read(f);
    const names = new Set([...src.matchAll(/process\.env(?:\.([A-Z0-9_]+)|\[['"]([A-Za-z0-9_()]+)['"]\])/g)].map((m) => m[1] || m[2]));
    for (const n of names) if (SECRET.test(n) && !new RegExp(`delete process\\.env(\\.${n}\\b|\\[['"]${n}['"]\\])`).test(src)) missing.push(`${f}: ${n}`);
  }
  assert.deepStrictEqual(missing, [], 'read these once at startup, then delete them from process.env');
});

// a terminal ended any other way leaves its session's plugin servers running (src/tree-end.js)
test('terminals are ended only through killPty', () => {
  const s = read('src/main.js');
  assert.strictEqual(s.match(/\b(?:p|pty|proc)\.kill\(/g), null, 'node-pty\'s kill stops Claude in the middle of its last save: closeTerminal (src/tree-end.js)');
  assert.strictEqual(s.match(/closeTerminal\(/g).length, 1, 'only the one inside killPty');
  assert.match(s.slice(s.indexOf('function killPty('), s.indexOf('function killPty(') + 700), /closeTerminal\([\s\S]*endTrees\(/);
});

// the page's scripts have no build step: a syntax error shows only as a missing part of the window
test('every script of the app parses', () => {
  const vm = require('node:vm');
  for (const d of ['src', 'src/renderer', 'scripts']) for (const f of fs.readdirSync(path.join(ROOT, d)).filter((x) => x.endsWith('.js')))
    assert.doesNotThrow(() => new vm.Script(d === 'src/renderer' ? read(d + '/' + f) : '(function(){' + read(d + '/' + f).replace(/^#!.*/, '') + '\n})'), d + '/' + f);
});

// files edited by scripts (Python, heredocs) can pick up a NUL or a stray control character, or mixed line endings
test('source files have no NUL or stray control characters and one kind of line ending', () => {
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (['node_modules', 'dist', 'fixtures'].includes(e.name) ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]);
  const files = [...walk('src'), ...walk('scripts'), ...walk('test'), 'README.md', 'CLAUDE.md', 'package.json']
    .filter((f) => /\.(js|css|html|md|json|ps1)$/.test(f) && fs.existsSync(path.join(ROOT, f)));
  const bad = [];
  for (const f of files) {
    const s = read(f);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/.test(s)) bad.push(f + ': control character');
    const crlf = (s.match(/\r\n/g) || []).length, lf = (s.match(/\n/g) || []).length;
    if (crlf && crlf !== lf) bad.push(`${f}: mixed line endings (${crlf} CRLF, ${lf - crlf} LF)`);
  }
  assert.deepStrictEqual(bad, []);
});
