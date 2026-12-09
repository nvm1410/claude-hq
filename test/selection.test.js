// Deleting a mouse selection in Claude Code's input box (src/inputbox.js), against what Claude Code 2.1.337 really
// draws: test/fixtures/claude-select.json holds the raw output of a live session with, per case, the screen just before
// HQ deleted (the same code passed live on every case) and Claude's cursor walk: where it drew its cursor at each
// character position. The fake Claude below moves along that walk, so wraps, hidden spaces and wide characters
// behave as they really did, and the box's text after the delete is checked exactly.
// Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const S = require('../src/screen');
const IB = require('../src/inputbox');
const FX = require('./fixtures/claude-select.json');

const seg = new Intl.Segmenter();
const chars = (s) => [...seg.segment(s)].map((x) => x.segment);
const LEFT_RUN = /\x1b\[D/g;

async function screenAt(k) {
  const sc = S.createScreen(FX.cols, FX.rows);
  sc.write(FX.data.slice(0, k.at));
  await sc.settle();
  const s = sc.snap({ cells: true });
  sc.dispose();
  return s;
}
// a Claude whose cursor moves over the case's text as the real one did; Backspaces delete for real
function fakeClaude(k, snap, opt = {}) {
  const text = chars(k.text);
  const walk = k.walk;
  assert.strictEqual(walk.length, text.length + 1, `${k.name}: one cursor position per character, and the end`);
  let at = text.length;
  const before = k.name === 'cursor-at-start' || k.name === 'cursor-in-middle-wrapped';
  if (before) at -= (k.name === 'cursor-at-start' ? 16 : 40);
  assert.deepStrictEqual([snap.cursorX, snap.cursorY], walk[at], `${k.name}: the captured cursor is where the walk puts it`);
  const st = { text, at, backspaces: [], reads: 0, sends: [], unmoved: 0, shown: null, sentSinceRead: false };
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
      if (opt.changeAfter && st.reads > opt.changeAfter) s.typed = s.typed.map((t, i) => (i === snap.cursorY ? t + 'x' : t));
      // after a Backspace the screen would be redrawn; the driver never reads then
      const p = opt.cursor ? opt.cursor(st.at, walk) : walk[st.at];
      s.cursorX = p[0]; s.cursorY = p[1];
      // Claude draws nothing when a write changes nothing: the driver must never depend on such a read
      if (st.sentSinceRead && same(st.shown, p)) st.unmoved++;
      st.shown = p; st.sentSinceRead = false;
      return s;
    },
  };
  return st;
}

for (const k of FX.cases) {
  test(`real screen: ${k.name}`, async () => {
    const snap = await screenAt(k);
    const model = IB.boxModel(snap);
    const stops = model.why ? model : IB.selectionStops(model, k.sel);
    if (k.raw === null) {
      assert.ok(stops.why, `${k.name}: must be left alone`);
      assert.strictEqual(stops.why, k.live.why);
      return;
    }
    assert.ok(!stops.why, `${k.name}: ${stops.why}`);
    const st = fakeClaude(k, snap);
    const r = await IB.deleteSelection(st.io, model, stops, { cols: FX.cols });
    assert.ok(r.ok, `${k.name}: ${r.why}`);
    assert.strictEqual(st.text.join(''), k.raw, `${k.name}: the box's text after the delete`);
    assert.strictEqual(r.deleted, k.live.deleted, `${k.name}: as many Backspaces as live`);
    assert.strictEqual(st.unmoved, 0, `${k.name}: every write moved the cursor, so every read saw it processed`);
    // one row, cursor on that row: one write of moves, one of Backspaces
    if (stops.start.y === stops.end.y && snap.cursorY === stops.end.y) assert.ok(r.writes <= 2 + (stops.end.x === snap.cursorX ? 1 : 0), `${k.name}: ${r.writes} writes`);
    // every Backspace went in one batch, after every move
    const last = st.sends[st.sends.length - 1];
    assert.match(last, /^\x7f+$/);
    assert.ok(st.sends.slice(0, -1).every((s) => !s.includes('\x7f')));
  });
}

test('the cursor on a row below the selection: one write of moves (Lefts, Home, Rights), one read, one of Backspaces', async () => {
  const k = FX.cases.find((c) => c.name === 'three-rows'); // the cursor sits at the end of the text, on the third row
  const snap = await screenAt(k);
  const model = IB.boxModel(snap);
  const y = k.sel.start.y;
  assert.ok(snap.cursorY > y);
  const idx = (x) => k.walk.findIndex((p) => p[0] === x && p[1] === y);
  for (const [sx, ex] of [[4, 10], [2, 9], [30, 59]]) {
    const stops = IB.selectionStops(model, { start: { x: sx, y }, end: { x: ex, y } });
    const st = fakeClaude(k, snap);
    const r = await IB.deleteSelection(st.io, model, stops, { cols: FX.cols });
    assert.ok(r.ok, r.why);
    assert.strictEqual(r.way, 'below');
    assert.strictEqual(r.writes, 2, `${sx}-${ex}: moves, then Backspaces`);
    assert.strictEqual(st.reads, 2, 'the screen as it was, then once after the moves');
    const text = chars(k.text);
    const a = idx(stops.start.x), b = idx(stops.end.x);
    assert.strictEqual(st.text.join(''), [...text.slice(0, a), ...text.slice(b)].join(''), `${sx}-${ex}`);
    assert.strictEqual(st.unmoved, 0);
  }
  // a cut word: the break hides nothing, so the Lefts guessed for it go one too far, still on the end's row
  const lw = FX.cases.find((c) => c.name === 'long-word-row-start');
  const lsnap = await screenAt(lw);
  const lmodel = IB.boxModel(lsnap);
  const ly = lw.sel.start.y - 1;
  assert.ok(lsnap.cursorY > ly);
  const lst = fakeClaude(lw, lsnap);
  const lr = await IB.deleteSelection(lst.io, lmodel, IB.selectionStops(lmodel, { start: { x: 10, y: ly }, end: { x: 20, y: ly } }), { cols: FX.cols });
  assert.ok(lr.ok, lr.why);
  assert.strictEqual(lr.way, 'below');
  assert.strictEqual(lr.writes, 2);
  const lt = chars(lw.text);
  assert.strictEqual(lst.text.join(''), [...lt.slice(0, 8), ...lt.slice(18)].join(''));
  // over two rows, the end on the second: the same single write of moves, then the count back to the start
  const two = IB.selectionStops(model, { start: { x: 20, y }, end: { x: 12, y: y + 1 } });
  const st2 = fakeClaude(k, snap);
  const r2 = await IB.deleteSelection(st2.io, model, two, { cols: FX.cols });
  assert.ok(r2.ok, r2.why);
  assert.strictEqual(r2.way, 'below');
  const t = chars(k.text);
  const a2 = idx(20), b2 = k.walk.findIndex((p) => p[0] === 12 && p[1] === y + 1);
  assert.strictEqual(st2.text.join(''), [...t.slice(0, a2), ...t.slice(b2)].join(''));
});

test('the cursor on a row below, a cursor drawn a column off on the end row: stopped before any Backspace', async () => {
  const k = FX.cases.find((c) => c.name === 'three-rows');
  const snap = await screenAt(k);
  const model = IB.boxModel(snap);
  const y = k.sel.start.y;
  const from = k.walk.findIndex((p) => p[0] === 6 && p[1] === y);
  for (const cursor of [shiftedAfter(from, y), shiftedAfter(from)]) {
    const stops = IB.selectionStops(model, { start: { x: 8, y }, end: { x: 14, y } });
    const st = fakeClaude(k, snap, { cursor });
    const r = await IB.deleteSelection(st.io, model, stops, { cols: FX.cols });
    assert.ok(!r.ok, 'stopped');
    assert.strictEqual(st.backspaces.length, 0, r.why);
    assert.strictEqual(st.text.join(''), k.text);
  }
});

test('a selection made right to left is the same selection', async () => {
  const k = FX.cases.find((c) => c.name === 'wrapped-hidden-space');
  const model = IB.boxModel(await screenAt(k));
  const a = IB.selectionStops(model, k.sel);
  const b = IB.selectionStops(model, { start: k.sel.end, end: k.sel.start });
  assert.deepStrictEqual(a, b);
  assert.deepStrictEqual(a.start, { x: 44, y: k.sel.start.y });
  assert.strictEqual(a.cells, 15, '"text that" + "should": the hidden space at the wrap is not drawn');
});

test('the box changing while the cursor moves stops it before any Backspace', async () => {
  const k = FX.cases.find((c) => c.name === 'three-rows');
  const snap = await screenAt(k);
  const model = IB.boxModel(snap);
  const st = fakeClaude(k, snap, { changeAfter: 2 });
  const r = await IB.deleteSelection(st.io, model, IB.selectionStops(model, k.sel), { cols: FX.cols });
  assert.ok(!r.ok);
  assert.match(r.why, /changed/);
  assert.strictEqual(st.backspaces.length, 0);
  assert.strictEqual(st.text.join(''), k.text);
});

test('a cursor drawn somewhere unexpected stops it before any Backspace', async () => {
  const k = FX.cases.find((c) => c.name === 'single-line');
  const snap = await screenAt(k);
  const model = IB.boxModel(snap);
  for (const cursor of [() => [2, 29], () => [7, snap.cursorY]]) {
    const st = fakeClaude(k, snap, { cursor });
    const r = await IB.deleteSelection(st.io, model, IB.selectionStops(model, k.sel), { cols: FX.cols, maxRounds: 6 });
    assert.ok(!r.ok, 'stopped');
    assert.strictEqual(st.backspaces.length, 0);
  }
});

// What an emoji does (Claude Code counts it two cells, HQ's terminal draws one): from that character on, the cursor is
// drawn one column right of its character, and would seem to reach a stop one character early
const shiftedAfter = (from, row) => (at, walk) => (at > from && (row == null || walk[at][1] === row) ? [walk[at][0] + 1, walk[at][1]] : walk[at]);
test('a cursor drawn a column off its character stops it before any Backspace (start, end, last row)', async () => {
  const one = FX.cases.find((c) => c.name === 'single-line'); // "quick " selected: characters 4..9
  const three = FX.cases.find((c) => c.name === 'three-rows'); // ends on the third row
  for (const [k, cursor] of [[one, shiftedAfter(2)], [one, shiftedAfter(6)], [three, shiftedAfter(115, three.sel.end.y)],
    [three, shiftedAfter(10, three.sel.start.y)]]) { // on the end's row; on the start's row
    const snap = await screenAt(k);
    const model = IB.boxModel(snap);
    const st = fakeClaude(k, snap, { cursor });
    const r = await IB.deleteSelection(st.io, model, IB.selectionStops(model, k.sel), { cols: FX.cols });
    assert.ok(!r.ok, `${k.name}: stopped`);
    assert.strictEqual(st.backspaces.length, 0, `${k.name}: ${r.why}`);
  }
});

test('over several rows: a cut word (the guess overshoots and comes back), a start near the text start (no guess)', async () => {
  const lw = FX.cases.find((c) => c.name === 'long-word-row-start'); // 78 letters, cut after 56: the break hides nothing
  const three = FX.cases.find((c) => c.name === 'three-rows');
  for (const [k, sel, from, to] of [
    [lw, { start: { x: 50, y: lw.sel.start.y - 1 }, end: { x: 6, y: lw.sel.start.y } }, 48, 60],
    [three, { start: { x: 3, y: three.sel.start.y }, end: { x: 8, y: three.sel.start.y + 2 } }, 1, 118]]) {
    const snap = await screenAt(k);
    const model = IB.boxModel(snap);
    const stops = IB.selectionStops(model, sel);
    const st = fakeClaude(k, snap);
    const r = await IB.deleteSelection(st.io, model, stops, { cols: FX.cols });
    assert.ok(r.ok, `${k.name}: ${r.why}`);
    const text = chars(k.text);
    assert.strictEqual(st.text.join(''), [...text.slice(0, from), ...text.slice(to)].join(''), k.name);
    assert.strictEqual(st.unmoved, 0);
  }
});

test('a cursor starting on a space drawn at a row start (it belongs to the row above) still lands exactly', async () => {
  // spaces at a wrap that do not fit are drawn on the next row's first cell: two positions show the same place
  const k = FX.cases.find((c) => c.name === 'spaces-at-wrap');
  const dup = k.walk.filter((p, i) => k.walk.findIndex((q) => q[0] === p[0] && q[1] === p[1]) !== i);
  assert.ok(dup.length >= 1, 'the capture shows a cursor place used twice');
  const snap = await screenAt(k);
  const model = IB.boxModel(snap);
  const stops = IB.selectionStops(model, k.sel);
  // start the cursor on the hidden space itself
  const st = fakeClaude(k, snap);
  st.at = k.walk.findIndex((p) => p[0] === dup[0][0] && p[1] === dup[0][1]);
  const r = await IB.deleteSelection(st.io, model, stops, { cols: FX.cols });
  assert.ok(r.ok, r.why);
  assert.strictEqual(st.text.join(''), k.raw);
});

test('only plain typed text is edited: grey text, chips, emoji, vim mode, a dialog are left alone', () => {
  const row = (t, dim) => [...t].map((ch, x) => ({ x, w: 1, ch, dim: !!dim && x >= 2 }));
  const snapOf = (lines, cursorY, extra = {}) => ({
    rows: lines, typed: lines, cursorX: 4, cursorY,
    cells: lines.map((l) => row(l, extra.dim)), ...extra,
  });
  const RULE = '─'.repeat(40);
  const ok = IB.boxModel(snapOf([RULE, '❯ fix the tests', RULE], 1));
  assert.ok(!ok.why, ok.why);
  assert.strictEqual(ok.rows[1].endX, 15);
  assert.match(IB.boxModel(snapOf([RULE, '❯ Try "fix lint errors"', RULE], 1, { dim: true })).why, /grey/);
  assert.match(IB.boxModel(snapOf([RULE, '❯ [Pasted text #1 +4 lines] and', RULE], 1)).why, /chip/);
  assert.match(IB.boxModel(snapOf([RULE, '❯ [Image #2] what is this', RULE], 1)).why, /chip/);
  assert.match(IB.boxModel(snapOf([RULE, '❯ ok 👍 thanks', RULE], 1)).why, /emoji/);
  assert.match(IB.boxModel(snapOf([RULE, '❯ a​b', RULE], 1)).why, /cannot place/);
  assert.match(IB.boxModel(snapOf([RULE, '❯ fix it', RULE, '  -- INSERT --'], 1)).why, /vim/);
  assert.match(IB.boxModel(snapOf([RULE, '❯ fix it', RULE], 5)).why, /cursor/);
  assert.match(IB.boxModel(snapOf(['Do you want to proceed?', '❯ 1. Yes', '  2. No'], 1)).why, /no input box/);
});

test('the existing input box readers still work on a snapshot with cells', async () => {
  const k = FX.cases.find((c) => c.name === 'multi-line');
  const snap = await screenAt(k);
  assert.strictEqual(S.inputText(snap), 'line one\nsecond line here');
  assert.ok(S.promptHoldsText(snap, 'line one\nsecond line here'));
});
