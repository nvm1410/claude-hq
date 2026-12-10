// Reading and driving a Claude Code terminal the way HQ must (CLAUDE.md "Claude Code's terminal"):
// - never match text with a regex on raw pty bytes: Claude redraws only the characters that changed, draws spaces as
//   cursor-right moves (ESC[1C), draws its prompt as ">" or "❯" and writes the session name into the input box's rule.
//   Replay the bytes through a headless xterm screen (src/screen.js, @xterm/headless) and read the rows.
// - drive the input box with ONE pty write per step that visibly moves the cursor, then read the screen once after
//   Claude's redraw plus 15 ms of quiet. Claude redraws once per write and draws nothing when nothing changed, and a
//   read taken mid-redraw can show the cursor elsewhere.
const { createScreen } = require('../../src/screen');

// the screen as Claude drew it from these raw bytes
async function screenOf(bytes, cols, rows) {
  const sc = createScreen(cols, rows);
  sc.write(bytes);
  await sc.settle();
  const out = { rows: sc.rows(), snap: sc.snap({ cells: true }) };
  sc.dispose();
  return out;
}

// pty: anything with write(data) and onData(cb) (a node-pty process, or a fake). Every byte it prints goes to a
// headless screen, kept in `raw` too (save it as a fixture).
function createDriver(pty, { cols, rows, quietMs = 15, timeoutMs = 1500 } = {}) {
  const screen = createScreen(cols, rows);
  let raw = '', lastData = 0, dataSeq = 0;
  const sub = pty.onData((d) => { raw += d; lastData = Date.now(); dataSeq++; screen.write(d); });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // wait until output started after `seq` and then stayed quiet for quietMs; drawn=false if nothing came at all
  async function quietAfter(seq) {
    const t0 = Date.now();
    while (dataSeq === seq && Date.now() - t0 < timeoutMs) await sleep(2);
    if (dataSeq === seq) return false;
    while (Date.now() - lastData < quietMs) await sleep(2);
    await screen.settle();
    return true;
  }
  return {
    // one write, then the screen after Claude's redraw: { drawn, snap }
    async step(keys) {
      const seq = dataSeq;
      pty.write(keys);
      const drawn = await quietAfter(seq);
      return { drawn, snap: screen.snap({ cells: true }) };
    },
    // the screen once output has been quiet for `ms` (e.g. after start-up)
    async settle(ms = 500) { while (Date.now() - lastData < ms) await sleep(20); await screen.settle(); return screen.snap({ cells: true }); },
    rows: () => screen.rows(),
    raw: () => raw,
    dispose() { try { sub && sub.dispose && sub.dispose(); } catch {} screen.dispose(); },
  };
}

module.exports = { screenOf, createDriver };
