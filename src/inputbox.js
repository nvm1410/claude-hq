// Claude Code's input box as drawn on a terminal screen: shared by the main process (src/screen.js, the headless copy
// HQ reads before typing into a session) and the tab window (src/renderer/app.js, deleting text selected with the
// mouse). Plain functions over an xterm buffer, no require: loaded with require() in main and as a <script> (window.
// InputBox) in the renderer.
//
// What Claude Code 2.1.337 really draws (captured from live sessions, test/fixtures/claude-screens.json):
// - the input box is a "❯ " row right under a rule, then one row per wrapped or extra line (indented two spaces),
//   then a rule; the terminal cursor sits inside it, where Claude's own cursor is;
// - an empty box shows grey example text ('Try "fix lint errors"'), also after Ctrl+U; that text, like the prompt
//   suggestions after a turn, is drawn dim (SGR 2), so dim cells are not text in the box;
// - a question or approval dialog draws its own "❯" (on an option row, never right under a rule) and moves the
//   cursor out of it.
// How its cursor moves (test/fixtures/claude-select.json): Left/Right and Backspace each move over or delete one
// character as drawn in one cell (a wide CJK character or emoji, a Vietnamese letter with combining marks all count
// as one). Text wraps at word ends: the space at a wrap is not drawn but is still a character the cursor stops on
// (shown after the row's last character); a word longer than the row is cut with nothing in between; several spaces
// at a wrap can be stops that are drawn on the next row's first cell. A Shift+Enter line break is one character.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InputBox = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const SEP = /^─{10,}/;                       // the rules above and below the input box (HQ's tabs draw their name into the top one)
  const PROMPT = /^[❯>]/;                      // the input row: "❯ text" (">" in some terminals)
  const MORE = /^ {2}|^$/;                     // a further row of the box: wrapped text or another line, indented two spaces
  const SPINNER = /…\s*\((?:\d+[hms]\s*)+·/;   // "✽ Burrowing… (17s · ↓ 102 tokens)" while Claude works
  const COLLAPSED = /^\[Pasted text #\d+[^\]]*\]$/; // how Claude Code shows a long or multi-line paste
  const CHIP = /\[(?:Pasted text|Image) #\d+/; // a paste or image shown as one token in the box
  const VIM = /^\s*-- (?:INSERT|NORMAL|VISUAL)/; // Claude Code's vim mode line under the box
  // emoji and their joiners: HQ's terminals (xterm, Unicode 6 widths) draw most emoji one cell wide where Claude Code
  // counts two, so after one Claude's cursor is drawn a column off its character, by as many emoji as came before it
  // on the row. Cursor positions can't be trusted then, so HQ leaves such a box alone
  const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[‍️\u{1f3fb}-\u{1f3ff}]/u;
  const FORMAT = /[\p{Cf}\p{Cc}]/u;
  const SEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null;
  const TEXT_X = 2;                           // where the box's text starts on each row ("❯ " or two spaces)

  // what HQ reads from a terminal (headless or the tab's own): the rows as drawn, the same rows without dim (grey)
  // cells, the cursor, and with { cells: true } every row's cells ({ x, w, ch, dim }, wide characters once)
  function snapOf(term, opt) {
    const b = term.buffer.active, all = [], typed = [], cells = [];
    const want = !!(opt && opt.cells);
    for (let y = b.baseY; y < b.baseY + term.rows; y++) {
      const l = b.getLine(y);
      if (!l) { all.push(''); typed.push(''); cells.push([]); continue; }
      all.push(l.translateToString(true));
      let t = '';
      const row = [];
      for (let x = 0; x < term.cols; x++) {
        const c = l.getCell(x);
        if (!c) break;
        const w = c.getWidth();
        if (w === 0) continue; // the right half of a wide character
        const dim = !!c.isDim();
        t += dim ? ' '.repeat(w) : (c.getChars() || ' ');
        if (want) row.push({ x, w, ch: c.getChars() || ' ', dim });
      }
      typed.push(t.trimEnd());
      cells.push(row);
    }
    const s = { rows: all, typed, cursorY: b.cursorY, cursorX: b.cursorX };
    if (want) s.cells = cells;
    return s;
  }

  // a snapshot from snapOf(), or plain rows (then nothing is dim and the cursor is not checked)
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
  // the same for HQ's own paste into a box that was empty just before: an emoji shifts what is drawn after it, and a
  // long text can be taller than the box, so part of the message or its first letters are enough
  const letters = (t) => String(t).replace(/[^\p{L}\p{N}]+/gu, '');
  function looksLikeMessage(text, message) {
    if (showsMessage(text, message)) return true;
    const a = letters(text), b = letters(message);
    return a ? b.includes(a) || a.slice(0, 10) === b.slice(0, 10) : !b;
  }
  // safe to press Enter after a paste: the input box is still on screen and holds the paste (message: what HQ pasted;
  // without it, any text that is not dim)
  function promptHoldsText(s, message) {
    const t = inputText(s);
    if (t === null || t === '' || working(s)) return false;
    return message == null || showsMessage(t, message);
  }

  // ---- deleting a mouse selection in the box ----
  // The selection is the terminal's own (Claude Code never sees it), so HQ moves Claude's cursor with Left/Right to the
  // selection's end and sends one Backspace per character. Where a character sits is read from the screen, never
  // assumed: the cursor is moved, the screen is read again, and only a cursor seen exactly at the selection's start and
  // then at its end counts. The number of Right presses between the two is the number of Backspaces.

  // the box's text cells per row, or { why } when the box is not plain typed text HQ can edit safely.
  // Needs a snapshot with cells. rows[y] = { cells: [{ x, w, ch }], endX } (endX: the column after the last character)
  function boxModel(snap) {
    const box = inputBox(snap);
    if (!box) return { why: 'no input box on screen' };
    if (snap.cursorY == null || snap.cursorY < box.top || snap.cursorY > box.end) return { why: 'cursor not in the box' };
    if (!snap.cells) return { why: 'no cells' };
    if (snap.rows.slice(box.end + 1).some((l) => VIM.test(l))) return { why: 'vim mode' };
    const rows = {};
    let any = false;
    for (let y = box.top; y <= box.end; y++) {
      if (CHIP.test(snap.typed[y] || '')) return { why: 'a paste or image chip in the box' };
      const all = (snap.cells[y] || []).filter((c) => c.x >= TEXT_X);
      if (all.some((c) => c.dim && c.ch.trim())) return { why: 'grey text in the box' };
      if (all.some((c) => EMOJI.test(c.ch))) return { why: 'an emoji in the box' };
      // a cell must be one character for Claude too: an invisible format character (zero-width space, direction
      // mark) drawn into its neighbour's cell is a stop of its own for Claude's cursor
      if (all.some((c) => FORMAT.test(c.ch) || !SEG || [...SEG.segment(c.ch)].length !== 1)) return { why: 'a character HQ cannot place' };
      let last = -1;
      all.forEach((c, i) => { if (c.ch.trim()) last = i; });
      const cells = all.slice(0, last + 1).map((c) => ({ x: c.x, w: c.w, ch: c.ch }));
      if (cells.length) any = true;
      rows[y] = { cells, endX: cells.length ? cells[cells.length - 1].x + cells[cells.length - 1].w : TEXT_X };
    }
    if (!any) return { why: 'the box is empty' };
    return { top: box.top, end: box.end, rows, sig: snap.typed.slice(box.top, box.end + 1).join('\n') };
  }

  // a cursor stop on row y at or before column x: the cell that holds column x (a wide character's right half counts
  // as the character), or the row's end
  function stopAt(row, x) {
    for (const c of row.cells) if (x < c.x + c.w) return c.x;
    return row.endX;
  }
  // The selection (screen rows, 0-based, end exclusive: the column after its last cell) as two cursor stops, or { why }.
  // The prompt and indent columns count as the row's start, anything right of a row's text as its end. A selection
  // that ends at the very start of a row takes the line break before it, as in a text editor. Nothing outside the box.
  function selectionStops(model, sel) {
    let a = sel.start, b = sel.end;
    if (b.y < a.y || (b.y === a.y && b.x < a.x)) [a, b] = [b, a];
    if (a.y < model.top || b.y > model.end) return { why: 'selection outside the input box' };
    const ra = model.rows[a.y], rb = model.rows[b.y];
    let start = { x: a.x <= TEXT_X ? TEXT_X : stopAt(ra, a.x), y: a.y };
    // a start right of a row's text, on a row with more rows below: the next row's start (the hidden break is kept)
    if (start.x >= ra.endX && a.y < b.y) start = { x: TEXT_X, y: a.y + 1 };
    let end = { x: b.x <= TEXT_X ? TEXT_X : stopAt(rb, b.x - 1), y: b.y };
    if (b.x > TEXT_X) { // the stop after the last selected cell
      const c = rb.cells.find((k) => k.x === end.x);
      end.x = c ? c.x + c.w : rb.endX;
    }
    if (start.y > end.y || (start.y === end.y && start.x >= end.x)) return { why: 'nothing selected in the text' };
    // the characters drawn between the two stops: the least number of Backspaces this can take
    let cells = 0;
    for (let y = start.y; y <= end.y; y++) {
      for (const c of model.rows[y].cells) {
        if ((y > start.y || c.x >= start.x) && (y < end.y || c.x < end.x)) cells++;
      }
    }
    return { start, end, cells, rowsCrossed: end.y - start.y };
  }

  // stops on row y up to a cursor that may sit right of the text (stops drawn in the blank part: spaces at a wrap)
  function indexOn(model, y, x) {
    const row = model.rows[y];
    if (!row) return null;
    const i = row.cells.findIndex((c) => c.x === x);
    if (i >= 0) return i;
    if (x >= row.endX) return row.cells.length + (x - row.endX);
    return null; // inside a wide character: not a stop
  }
  // Right presses (negative: Left) from cursor c to stop t, counting a row break as nothing: the true number is never
  // smaller (a break is zero or more characters), so this never moves past t
  function pressesTo(model, c, t) {
    const ic = indexOn(model, c.y, c.x), it = indexOn(model, t.y, t.x);
    if (ic == null || it == null) return null;
    if (c.y === t.y) return it - ic;
    const len = (y) => model.rows[y].cells.length;
    if (c.y < t.y) {
      let n = Math.max(0, len(c.y) - ic);
      for (let y = c.y + 1; y < t.y; y++) n += len(y);
      return n + it;
    }
    let n = ic;
    for (let y = t.y + 1; y < c.y; y++) n += len(y);
    return -(n + Math.max(0, len(t.y) - it));
  }
  const LEFT = '\x1b[D', RIGHT = '\x1b[C', HOME = '\x1b[H', BACKSPACE = '\x7f';
  // Delete the selected stops. io: send(keys) (one pty write), read() -> Promise<snapshot with cells> once Claude has
  // redrawn after the last send. Resolves to { ok: true, deleted, writes } or { ok: false, why, sent } (sent: whether
  // any key went to Claude; only cursor moves are ever sent before every check has passed).
  // Claude Code handles a whole write of keys before it redraws once, and draws nothing when nothing changed, so every
  // write here is chosen to move the cursor: a read then shows the cursor after the whole write, never a stale one.
  // Home goes to the first character drawn on the cursor's row (from a space drawn at a row's start that belongs to
  // the row above, to that row's start); Right then moves one character drawn per press. So "Home + one Right per
  // character drawn before the selection's end" puts the cursor exactly on the end, and seeing it there proves every
  // character before it on the row is where it is drawn (a character drawn narrower than Claude counts it, as with an
  // emoji, would leave the cursor a column off). A selection on one row then takes as many Backspaces as characters
  // drawn in it. Over several rows a break may hide characters (the space at a wrap, a line break, or none for a cut
  // word), so the Lefts from the end back to the start are counted, and "Home + Right per character drawn before the
  // start + that count", in one write, must land exactly on the end again.
  async function deleteSelection(io, model, stops, opt) {
    const maxRounds = (opt && opt.maxRounds) || 8;
    let sent = false, writes = 0;
    const fail = (why) => ({ ok: false, why, sent });
    const send = (keys) => { io.send(keys); sent = true; writes++; };
    const arrows = (n) => (n > 0 ? RIGHT : LEFT).repeat(Math.abs(n));
    const here = (s) => ({ x: s.cursorX, y: s.cursorY });
    const same = (p, q) => p.x === q.x && p.y === q.y;
    const unchanged = (s) => { const m = boxModel(s); return !m.why && m.top === model.top && m.sig === model.sig; };
    const at = (p) => `(${p.x},${p.y})`;
    const before = (p) => model.rows[p.y].cells.filter((c) => c.x < p.x).length;
    const { start, end } = stops;
    let cur;
    const look = async () => { const s = await io.read(); if (!unchanged(s)) return null; cur = here(s); return cur; };
    if (!(await look())) return fail('the box changed');
    if (!model.rows[end.y].cells.length) return fail('an empty row at the selection edge');
    const k = before(end);
    let landed = false, way = 'row';
    // 0. the cursor on a row below the end's (usual: it sits at the end of the text, the selection is higher up): the
    // Lefts up to the end's row, Home and the Rights all go in one write. Counting a row break as nothing, the Lefts
    // stop at the end or after it, never before; one more per break (most hide one character: a wrap's space, a line
    // break) is added only when more characters are drawn before the end on its row, so even if no break hides
    // anything they stop on the end's row, past its first character. Home then goes to the start of the end's row (also
    // from a space drawn at the next row's start, which belongs to the end's row) or of a row below it, and Rights from
    // a row below only move on, away from the end. So a cursor seen exactly on the end can only have come from the end's
    // row start plus one Right per character drawn before it: the same proof as step 2. Anywhere else: steps 1 and 2.
    if (cur.y > end.y) {
      let n = pressesTo(model, cur, end);
      if (n == null) return fail('the cursor is not on a character');
      if (k > cur.y - end.y) n -= cur.y - end.y;
      if (n === 0) n = -1; // from the next row's start: one Left, still on the end's row or the space at its end
      send(arrows(n) + HOME + arrows(k));
      if (!(await look())) return fail('the box changed');
      landed = same(cur, end); way = 'below';
    }
    if (!landed) {
      // 1. onto the end's row (the cursor is usually there already: at the end of the text)
      for (let round = 0; cur.y !== end.y; round++) {
        if (round >= maxRounds) return fail('the cursor did not get to the row');
        let n = pressesTo(model, cur, end);
        if (n == null) return fail('the cursor is not on a character');
        if (n === 0) n = cur.y < end.y ? 1 : -1;
        send(arrows(n));
        if (!(await look())) return fail('the box changed');
      }
      // 2. the end: Home, then one Right per character drawn before it
      const lead = cur.x === TEXT_X && cur.y > model.top ? RIGHT : ''; // off a space at the row's start that belongs above
      if (!same(cur, end)) send(lead + HOME + arrows(k));
      else if (k) { way = 'at end'; send(HOME); if (!(await look())) return fail('the box changed'); if (!same(cur, { x: TEXT_X, y: end.y })) return fail(`row start: the cursor is at ${at(cur)}`); send(arrows(k)); }
      else { way = 'at end'; send(RIGHT); if (!(await look())) return fail('the box changed'); send(HOME); } // already on the row's first character
      if (!(await look())) return fail('the box changed');
      if (!same(cur, end)) return fail(`end: the cursor is at ${at(cur)}, not ${at(end)}`);
    }
    let count = stops.cells;
    if (start.y !== end.y) {
      // 3. back to the start, counting the Lefts. Most breaks hide one character (a wrap's space, a line break), so one
      // per break is guessed; a cut word hides none, and the cursor may then go a little past the start and come back.
      // A Left that does nothing at the text's very start would spoil the count, so the guess is only made when more
      // characters are drawn before the start than there are breaks; otherwise the Lefts never pass the start.
      let drawnBefore = before(start);
      for (let y = model.top; y < start.y; y++) drawnBefore += model.rows[y].cells.length;
      // (a start at a row's start is only reached from the right: coming back from the left, a space drawn there that
      // belongs to the row above would look the same)
      const guess = drawnBefore > stops.rowsCrossed && !(start.x === TEXT_X && start.y > model.top);
      let lefts = 0, n = -(stops.cells + (guess ? stops.rowsCrossed : 0));
      for (let round = 0; ; round++) {
        if (round >= maxRounds) return fail('the cursor did not get back to the start');
        if (n === 0) n = -1;
        if (n > 0 && !guess) return fail('the cursor went past the start');
        send(arrows(n)); lefts -= n;
        if (!(await look())) return fail('the box changed');
        if (same(cur, start)) break;
        n = pressesTo(model, cur, start);
        if (n == null) return fail('the cursor is not on a character');
      }
      count = lefts;
      const cols = (opt && opt.cols) || 500;
      if (count < stops.cells || count > stops.cells + stops.rowsCrossed * cols) return fail(`counted ${count} characters for ${stops.cells} drawn`);
      // 4. back to the end from the start's row start: Home, one Right per character drawn before the start, then the
      // count. Landing exactly on the end proves the start's row is drawn where Claude counts it and the count is right
      send(HOME + arrows(before(start) + count));
      if (!(await look())) return fail('the box changed');
      if (!same(cur, end)) return fail(`end, again: the cursor is at ${at(cur)}, not ${at(end)}`);
    }
    send(BACKSPACE.repeat(count));
    return { ok: true, deleted: count, writes, way };
  }

  return { snapOf, inputBox, inputText, working, atEmptyPrompt, promptHoldsText, showsMessage, looksLikeMessage,
    boxModel, selectionStops, pressesTo, deleteSelection, keys: { LEFT, RIGHT, HOME, BACKSPACE } };
}));
