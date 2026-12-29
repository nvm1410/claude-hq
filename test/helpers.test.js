// Tests for the shared test helpers (test/helpers/*). Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const { screenOf, createDriver } = require('./helpers/pty-screen');
const { cursorWalkClaude, graphemes } = require('./helpers/fake-claude');

test('screenOf reads what Claude drew, not the raw bytes (spaces drawn as cursor-right moves)', async () => {
  const s = await screenOf('> hello\x1b[1Cworld', 40, 4);
  assert.strictEqual(s.rows[0], '> hello world');
  assert.ok(!/hello world/.test('> hello\x1b[1Cworld')); // a regex on the bytes would miss it
});

// a fake pty that redraws in two chunks a few ms apart for a key that moves something, and draws nothing otherwise
function fakePty() {
  const subs = [];
  let x = 0;
  return {
    onData(cb) { subs.push(cb); return { dispose() {} }; },
    write(k) {
      if (k === 'noop') return;
      x++;
      setTimeout(() => subs.forEach((f) => f('\x1b[1;1H')), 3);
      setTimeout(() => subs.forEach((f) => f(`\x1b[1;${x + 1}H`)), 60); // well after the first: a read that does not wait for quiet always meets it
    },
  };
}

test('createDriver: one write, read after the whole redraw plus quiet; a write that draws nothing says so', async () => {
  // more quiet than the default 15 ms: on a busy PC the two chunks came further apart than that
  const d = createDriver(fakePty(), { cols: 20, rows: 3, quietMs: 200, timeoutMs: 400 });
  const a = await d.step('right');
  assert.strictEqual(a.drawn, true);
  assert.strictEqual(a.snap.cursorX, 1); // after the second chunk, not the first (column 0)
  const b = await d.step('noop');
  assert.strictEqual(b.drawn, false);
  assert.ok(d.raw().includes('\x1b[1;2H'));
  d.dispose();
});

test('cursorWalkClaude moves along a captured walk; Home goes to the start of the visual row', async () => {
  const text = graphemes('abcdé');
  const walk = [[2, 0], [3, 0], [4, 0], [2, 1], [3, 1], [4, 1]]; // wraps after "abc"
  const st = cursorWalkClaude({ text, walk, at: 5, snap: { typed: ['', ''], cursorX: 4, cursorY: 1 } });
  st.io.send('\x1b[D');
  assert.deepStrictEqual([(await st.io.read()).cursorX, st.at], [3, 4]);
  st.io.send('\x1b[H');
  assert.strictEqual(st.at, 3);
  await st.io.read();
  st.io.send('\x1b[H'); // already there: Claude would draw nothing
  await st.io.read();
  assert.strictEqual(st.unmoved, 1);
  assert.throws(() => cursorWalkClaude({ text, walk: walk.slice(1), at: 0, snap: {} }), /one cursor position per character/);
});
