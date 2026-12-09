// A headless copy of a session's screen (xterm, no window), fed with everything its claude prints. Claude Code
// redraws only the characters that changed, so its raw output can't be matched; the rendered rows can. HQ reads it
// before typing into a session that only looks idle (src/typing.js): there the input box must be on screen and empty,
// because any question or dialog (approval, AskUserQuestion, plan approval, a menu) replaces the input box.
const { Terminal } = require('@xterm/headless');

const SEP = /^─{10,}/;                       // the rules above and below the input box (HQ's tabs draw their name into the top one)
const PROMPT = /^[❯>]/;                      // the input row: "❯ text" (">" in some terminals)
const SPINNER = /…\s*\((?:\d+[hms]\s*)+·/;   // "✽ Burrowing… (17s · ↓ 102 tokens)" while Claude works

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
  // wait until everything written so far is parsed (xterm parses asynchronously)
  const settle = () => new Promise((res) => term.write('', res));
  return { write, resize, dispose, rows: rowsNow, settle, busyParsing: () => pending > 0 };
}

// the text in the input box, or null when no input box is on screen (a dialog or question replaced it)
function inputText(rows) {
  for (let i = rows.length - 2; i > 0; i--) {
    if (SEP.test(rows[i - 1]) && SEP.test(rows[i + 1]) && PROMPT.test(rows[i])) return rows[i].replace(/^[❯>]\s?/, '').trimEnd();
  }
  return null;
}
// Claude is working: its spinner row or the "esc to interrupt" hint is on screen
function working(rows) { return rows.some((l) => /esc to interrupt/i.test(l) || SPINNER.test(l)); }
// safe to paste into: the input box is on screen and empty, and Claude is not working
function atEmptyPrompt(rows) { return inputText(rows) === '' && !working(rows); }
// safe to press Enter after a paste: the input box is still on screen and holds something (the paste)
function promptHoldsText(rows) { const t = inputText(rows); return t !== null && t !== '' && !working(rows); }

module.exports = { createScreen, inputText, working, atEmptyPrompt, promptHoldsText };
