// A headless copy of a session's screen (xterm, no window), fed with everything its claude prints. Claude Code
// redraws only the characters that changed, so its raw output can't be matched; the rendered rows can. HQ reads it
// before typing into a session that only looks idle (src/typing.js): there the input box must be on screen and empty,
// because any question or dialog (approval, AskUserQuestion, plan approval, a menu) replaces the input box.
//
// What Claude Code 2.1.337 really draws (captured from live sessions, test/fixtures/screens.json):
// - the input box is a "❯ " row right under a rule, then one row per wrapped or extra line (indented two spaces),
//   then a rule; the terminal cursor sits inside it;
// - an empty box shows grey example text ('Try "fix lint errors"'), also after Ctrl+U; that text, like the prompt
//   suggestions after a turn, is drawn dim (SGR 2), so dim cells are not text in the box;
// - a question or approval dialog draws its own "❯" (on an option row, never right under a rule) and moves the
//   cursor out of it.
const { Terminal } = require('@xterm/headless');

const SEP = /^─{10,}/;                       // the rules above and below the input box (HQ's tabs draw their name into the top one)
const PROMPT = /^[❯>]/;                      // the input row: "❯ text" (">" in some terminals)
const MORE = /^ {2}|^$/;                     // a further row of the box: wrapped text or another line, indented two spaces
const SPINNER = /…\s*\((?:\d+[hms]\s*)+·/;   // "✽ Burrowing… (17s · ↓ 102 tokens)" while Claude works
const COLLAPSED = /^\[Pasted text #\d+[^\]]*\]$/; // how Claude Code shows a long or multi-line paste

function createScreen(cols, rows) {
  const term = new Terminal({ cols, rows, scrollback: 50, allowProposedApi: true });
  let pending = 0;
  function write(d) { pending++; term.write(d, () => { pending--; }); }
  function resize(c, r) { try { term.resize(c, r); } catch {} }
  function dispose() { try { term.dispose(); } catch {} }
  function rowsNow() {
    const b = term.buffer.active, out = [];
    for (let y = b.baseY; y < b.baseY + term.rows; y++) { const l = b.getLine(y); out.push(l ? l.translateToString(true) : ''); }
    return out;
  }
  // what HQ reads: the rows as drawn, the same rows without dim (grey) cells, and the cursor's row
  function snap() {
    const b = term.buffer.active, all = [], typed = [];
    for (let y = b.baseY; y < b.baseY + term.rows; y++) {
      const l = b.getLine(y);
      if (!l) { all.push(''); typed.push(''); continue; }
      all.push(l.translateToString(true));
      let t = '';
      for (let x = 0; x < term.cols; x++) {
        const c = l.getCell(x);
        if (!c) break;
        if (c.getWidth() === 0) continue; // the right half of a wide character
        t += c.isDim() ? ' '.repeat(c.getWidth()) : (c.getChars() || ' ');
      }
      typed.push(t.trimEnd());
    }
    return { rows: all, typed, cursorY: b.cursorY };
  }
  // wait until everything written so far is parsed (xterm parses asynchronously)
  const settle = () => new Promise((res) => term.write('', res));
  return { write, resize, dispose, rows: rowsNow, snap, settle, busyParsing: () => pending > 0 };
}

// a snapshot from createScreen().snap(), or plain rows (then nothing is dim and the cursor is not checked)
const asSnap = (s) => (Array.isArray(s) ? { rows: s, typed: s, cursorY: null } : s);

// the input box: { top, end } = its first and last row, or null when no input box is on screen (the bottom-most one)
function inputBox(s) {
  const { rows } = asSnap(s);
  let box = null;
  for (let i = 1; i < rows.length; i++) {
    if (!SEP.test(rows[i - 1]) || !PROMPT.test(rows[i])) continue;
    let j = i + 1;
    while (j < rows.length && !SEP.test(rows[j]) && MORE.test(rows[j])) j++;
    if (j < rows.length && SEP.test(rows[j])) box = { top: i, end: j - 1 };
  }
  return box;
}
// the text in the input box (dim example text and suggestions left out; wrapped rows joined with "\n"), or null when
// no input box is on screen (a dialog or question replaced it, or the cursor is not in it)
function inputText(s) {
  const snap = asSnap(s);
  const box = inputBox(snap);
  if (!box) return null;
  if (snap.cursorY != null && (snap.cursorY < box.top || snap.cursorY > box.end)) return null;
  const lines = [];
  for (let y = box.top; y <= box.end; y++) {
    const t = snap.typed[y] || '';
    lines.push((y === box.top ? t.replace(/^[❯>]\s?/, '') : t.replace(/^ {2}/, '')).trimEnd());
  }
  const text = lines.join('\n');
  return text.trim() ? text : '';
}
// Claude is working: its spinner row or the "esc to interrupt" hint is on screen
function working(s) { return asSnap(s).rows.some((l) => /esc to interrupt/i.test(l) || SPINNER.test(l)); }
// safe to paste into: the input box is on screen and empty, and Claude is not working
function atEmptyPrompt(s) { return inputText(s) === '' && !working(s); }
// does the box show this message? Wrapping only moves line breaks, so whitespace is not compared; a long or
// multi-line paste shows as "[Pasted text #1 +4 lines]"
const squash = (t) => String(t).replace(/\s+/g, '');
function showsMessage(text, message) { return COLLAPSED.test(text.trim()) || squash(text) === squash(message); }
// safe to press Enter after a paste: the input box is still on screen and holds the paste (message: what HQ pasted;
// without it, any text that is not dim)
function promptHoldsText(s, message) {
  const t = inputText(s);
  if (t === null || t === '' || working(s)) return false;
  return message == null || showsMessage(t, message);
}

module.exports = { createScreen, inputBox, inputText, working, atEmptyPrompt, promptHoldsText, showsMessage };
