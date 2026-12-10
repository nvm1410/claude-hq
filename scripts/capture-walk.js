// node scripts/capture-walk.js "<text>" [--cols 60] [--rows 30] [--out test/fixtures/walk-<name>.json]
// Captures Claude Code's cursor walk over real text: starts an interactive `claude` in a pty (in this repo's folder,
// which is trusted; nothing is sent, so it costs no tokens), types the text into its input box (\n = a new line,
// typed as ESC+Enter), then presses Left once per character and records where Claude drew its cursor after each
// press. walk[i] = [x, y] of the cursor before character i; walk[text length] = at the end. Feed the result to
// test/helpers/fake-claude.js. Use it before writing code that moves Claude's cursor or maps screen columns to it:
// wraps, multi-line text, wide and accented letters and emoji all move differently from what xterm suggests.
// Every step is one pty write read after Claude's redraw plus 15 ms of quiet (test/helpers/pty-screen.js).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const pty = require('@lydell/node-pty');
const { findClaude } = require('../src/claude-bin');
const { createDriver } = require('../test/helpers/pty-screen');
const { graphemes } = require('../test/helpers/fake-claude');
const { cleanEnv, REPO } = require('./dev-lib');

async function main() {
  const argv = process.argv.slice(2);
  const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const text = argv.find((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'));
  if (!text) throw new Error('usage: capture-walk "<text>" [--cols 60] [--rows 30] [--out file.json]');
  const cols = Number(opt('--cols', 60)), rows = Number(opt('--rows', 30));
  const claude = findClaude();
  if (!claude.file) throw new Error('claude not found');
  const version = execFileSync(claude.file, ['--version'], { encoding: 'utf8' }).trim();
  const env = cleanEnv(); env.COLORTERM = 'truecolor';
  const p = pty.spawn(claude.file, [], { name: 'xterm-256color', cols, rows, cwd: REPO, env, useConpty: true });
  const d = createDriver(p, { cols, rows });
  try {
    await new Promise((r) => setTimeout(r, 4000));
    await d.settle(800);
    const chars = graphemes(text.replace(/\\n/g, '\n'));
    for (const ch of chars) await d.step(ch === '\n' ? '\x1b\r' : ch);
    const end = await d.settle(300);
    const walk = new Array(chars.length + 1);
    walk[chars.length] = [end.cursorX, end.cursorY];
    for (let i = chars.length - 1; i >= 0; i--) {
      const s = await d.step('\x1b[D');
      walk[i] = [s.snap.cursorX, s.snap.cursorY];
    }
    const result = { claudeCode: version, cols, rows, text: chars.join(''), walk, screen: d.rows() };
    const out = opt('--out', null);
    if (out) { fs.writeFileSync(path.resolve(out), JSON.stringify(result, null, 1)); console.log('saved', out); }
    else console.log(JSON.stringify({ ...result, screen: undefined }));
  } finally {
    try { p.write('\x15'); p.kill(); } catch {}
    d.dispose();
  }
}
main().catch((e) => { console.error('capture-walk: ' + e.message); process.exit(1); });
