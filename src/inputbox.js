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
  // a stop at the start of a row below the first can be shown for more than one character (spaces at a wrap that do
  // not fit are drawn there): reaching it is checked by one Right and one Left
  const ambiguous = (model, p) => p.x === TEXT_X && p.y > model.top;

  const LEFT = '\x1b[D', RIGHT = '\x1b[C', BACKSPACE = '\x7f';
  // Delete the selected stops. io: send(keys), read() -> Promise<snapshot with cells> after Claude has redrawn.
  // Resolves to { ok: true, deleted } or { ok: false, why, sent } (sent: whether any key went to Claude; only cursor
  // moves are ever sent before every check has passed).
  async function deleteSelection(io, model, stops, opt) {
    const maxRounds = (opt && opt.maxRounds) || 12;
    let net = 0, sent = false;
    const fail = (why) => ({ ok: false, why, sent });
    const press = (n) => { if (!n) return; io.send((n > 0 ? RIGHT : LEFT).repeat(Math.abs(n))); net += n; sent = true; };
    const here = (s) => ({ x: s.cursorX, y: s.cursorY });
    const same = (p, q) => p.x === q.x && p.y === q.y;
    const unchanged = (s) => { const m = boxModel(s); return !m.why && m.top === model.top && m.sig === model.sig; };
    // move the cursor to stop t; forward: only Right presses may be needed (counting from the start)
    async function goTo(t, forward) {
      for (let round = 0; round < maxRounds; round++) {
        const s = await io.read();
        if (!unchanged(s)) return 'the box changed';
        const c = here(s);
        if (same(c, t)) {
          if (!ambiguous(model, t)) return null;
          const cell = model.rows[t.y].cells[0];
          if (!cell) return 'an empty row at the selection edge';
          press(1);
          const s2 = await io.read();
          if (!unchanged(s2)) return 'the box changed';
          const c2 = here(s2);
          if (same(c2, { x: cell.x + cell.w, y: t.y })) {
            press(-1);
            const s3 = await io.read();
            if (!unchanged(s3)) return 'the box changed';
            return same(here(s3), t) ? null : 'the cursor did not come back';
          }
          if (same(c2, t)) continue; // it was on a space drawn there; now one further, check again
          return 'the cursor jumped';
        }
        let n = pressesTo(model, c, t);
        if (n == null) return 'the cursor is not on a character';
        if (n === 0) n = (c.y < t.y || (c.y === t.y && c.x < t.x)) ? 1 : -1;
        if (forward && n < 0) return 'the cursor went past the end';
        press(n);
      }
      return 'the cursor did not get there';
    }
    // A character Claude counts wider than the terminal draws it (as with emoji) shifts Claude's cursor right of its
    // character for the rest of that row, and the cursor would "reach" a stop one character early. So the Right
    // presses from the row's start to each end of the selection must equal the characters drawn there.
    const before = (p) => model.rows[p.y].cells.filter((c) => c.x < p.x).length;
    const rowStart = (p) => ({ x: TEXT_X, y: p.y });
    let why;
    if (before(stops.start)) {
      why = await goTo(rowStart(stops.start), false);
      if (why) return fail('start of row: ' + why);
      net = 0;
    }
    why = await goTo(stops.start, before(stops.start) > 0);
    if (why) return fail('start: ' + why);
    if (before(stops.start) && net !== before(stops.start)) return fail(`start: ${net} characters to it, ${before(stops.start)} drawn`);
    net = 0;
    why = await goTo(stops.end, true);
    if (why) return fail('end: ' + why);
    const count = net;
    if (stops.end.y > stops.start.y && before(stops.end)) {
      why = await goTo(rowStart(stops.end), false);
      if (why) return fail('start of the last row: ' + why);
      if (count - net !== before(stops.end)) return fail(`end: ${count - net} characters to it, ${before(stops.end)} drawn`);
      why = await goTo(stops.end, true);
      if (why) return fail('end, again: ' + why);
      if (net !== count) return fail('end: not the same way back');
    }
    if (count < stops.cells) return fail(`counted ${count} characters, but ${stops.cells} are drawn`);
    const cols = (opt && opt.cols) || 500;
    if (count > stops.cells + stops.rowsCrossed * cols) return fail(`counted ${count} characters for ${stops.cells} drawn`);
    const s = await io.read();
    if (!unchanged(s) || !same(here(s), stops.end)) return fail('moved before deleting');
    io.send(BACKSPACE.repeat(count));
    return { ok: true, deleted: count };
  }

  return { snapOf, inputBox, inputText, working, atEmptyPrompt, promptHoldsText, showsMessage,
    boxModel, selectionStops, pressesTo, deleteSelection, keys: { LEFT, RIGHT, BACKSPACE } };
}));
