// A headless copy of a session's screen (xterm, no window), fed with everything its claude prints. Claude Code
// redraws only the characters that changed, so its raw output can't be matched; the rendered rows can. HQ reads it
// before typing into a session that only looks idle (src/typing.js): there the input box must be on screen and empty,
// because any question or dialog (approval, AskUserQuestion, plan approval, a menu) replaces the input box.
// How the input box is read (what Claude Code really draws) is in src/inputbox.js, shared with the tab window.
const { Terminal } = require('@xterm/headless');
const IB = require('./inputbox');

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
  // what HQ reads: the rows as drawn, the same rows without dim (grey) cells, and the cursor (opt.cells: every cell too)
  const snap = (opt) => IB.snapOf(term, opt);
  // wait until everything written so far is parsed (xterm parses asynchronously)
  const settle = () => new Promise((res) => term.write('', res));
  return { term, write, resize, dispose, rows: rowsNow, snap, settle, busyParsing: () => pending > 0 };
}

module.exports = { createScreen, inputBox: IB.inputBox, inputText: IB.inputText, working: IB.working,
  atEmptyPrompt: IB.atEmptyPrompt, promptHoldsText: IB.promptHoldsText, showsMessage: IB.showsMessage, looksLikeMessage: IB.looksLikeMessage };
