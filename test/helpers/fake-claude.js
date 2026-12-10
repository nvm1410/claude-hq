// A fake Claude Code input box for unit tests of code that moves Claude's cursor with keys (src/inputbox.js).
// It moves along a captured cursor walk: where the REAL Claude Code drew its cursor after each Left/Right over real
// text (wraps, multi-line, wide and accented letters). Capture one with scripts/capture-walk.js before writing such
// code; never invent positions, since Claude's wrapping and widths are not xterm's (after an emoji the columns are
// off by one: xterm draws most emoji one cell wide, Claude Code counts two).
// Keys understood: ESC[D (Left), ESC[C (Right), ESC[H (Home: start of the cursor's visual row), DEL (Backspace).
// read() returns the snapshot with the cursor where the walk puts it, and counts reads taken after a write that did
// not move the cursor (Claude draws nothing then, so code must never wait on such a read).
const seg = new Intl.Segmenter();
const graphemes = (s) => [...seg.segment(s)].map((x) => x.segment);

// text: the box's text as graphemes; walk[i] = [x, y] of the cursor before grapheme i (walk.length = text.length + 1);
// at: the cursor's index now; snap: a screen snapshot (src/screen.js snap) to hand back with the cursor moved;
// changeAfter: after that many reads the cursor's row gains a character (a redraw the code must notice);
// cursor(at, walk): override where the cursor is drawn.
function cursorWalkClaude({ text, walk, at, snap, changeAfter = 0, cursor = null }) {
  if (walk.length !== text.length + 1) throw new Error('the walk needs one cursor position per character, and the end');
  const st = { text: [...text], at, backspaces: [], reads: 0, sends: [], unmoved: 0, shown: null, sentSinceRead: false };
  // Home: to the first character of the cursor's row, as Claude Code 2.1.337 does; a space drawn at a row's start
  // (the next position is drawn there too) belongs to the row above
  const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];
  const rowOf = (u) => (walk[u][0] === 2 && same(walk[u], walk[u + 1]) ? walk[u][1] - 1 : walk[u][1]);
  const home = (u) => { let v = u; while (v > 0 && rowOf(v - 1) === rowOf(u)) v--; return v; };
  st.io = {
    send(keys) {
      st.sends.push(keys); st.sentSinceRead = true;
      let rest = keys;
      while (rest.length) {
        if (rest.startsWith('\x1b[D')) { st.at = Math.max(0, st.at - 1); rest = rest.slice(3); }
        else if (rest.startsWith('\x1b[C')) { st.at = Math.min(st.text.length, st.at + 1); rest = rest.slice(3); }
        else if (rest.startsWith('\x1b[H')) { st.at = home(st.at); rest = rest.slice(3); }
        else if (rest[0] === '\x7f') { st.backspaces.push(st.at); if (st.at > 0) { st.text.splice(st.at - 1, 1); st.at--; } rest = rest.slice(1); }
        else throw new Error('unexpected key ' + JSON.stringify(rest));
      }
    },
    async read() {
      st.reads++;
      const s = { ...snap };
      if (changeAfter && st.reads > changeAfter) s.typed = s.typed.map((t, i) => (i === snap.cursorY ? t + 'x' : t));
      const p = cursor ? cursor(st.at, walk) : walk[st.at];
      s.cursorX = p[0]; s.cursorY = p[1];
      if (st.sentSinceRead && same(st.shown, p)) st.unmoved++;
      st.shown = p; st.sentSinceRead = false;
      return s;
    },
  };
  return st;
}

module.exports = { cursorWalkClaude, graphemes };
