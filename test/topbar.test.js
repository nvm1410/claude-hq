// The top row: which controls are in it, and that src/renderer/topbar.js shortens step by step, only as far as needed.
// How it looks on screen: npm run test:top.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8');
const html = read('index.html');
const ids = (s) => [...s.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);

test('the general controls are in the top row, before everything else; the tab row holds only the tabs and +', () => {
  const i = html.indexOf('<header id="topbar">');
  assert.ok(i > 0, 'there is a top row');
  assert.ok(i < html.indexOf('<nav id="actbar">'));
  assert.deepStrictEqual(ids(html.slice(i, html.indexOf('</header>'))), ['topbar', 'searchBar', 'usage', 'rcs', 'rcSwitch', 'rcAssistant', 'rcWorkers', 'todoBtn']);
  assert.deepStrictEqual(ids(html.slice(html.indexOf('<div id="tabbar">'), html.indexOf('<div id="terms">'))), ['tabbar', 'tabs', 'newTab']);
  assert.match(html.slice(html.indexOf('<aside id="board">')), /^<aside id="board">\s*<div class="pane-head"><span>Board/);
});

// a stand-in for a row: its text is as wide as `full` minus what each step saves
function load(saves) {
  const made = (full) => {
    const on = new Set();
    const el = { textContent: 'a', clientWidth: 0, full, reads: 0, querySelectorAll: () => [], classList: { add: (c) => on.add(c), remove: (...c) => c.forEach((x) => on.delete(x)) }, on,
      get scrollWidth() { el.reads++; return Math.max(el.clientWidth, el.full - [...on].reduce((n, c) => n + (saves[c] || 0), 0)); } };
    return el;
  };
  const bar = made(800), head = made(300), w = {};
  const sizes = new Map();
  vm.runInNewContext(read('topbar.js'), { window: w, $: (s) => (s === '#topbar' ? bar : head), ResizeObserver: class { constructor(f) { this.f = f; } observe(el) { sizes.set(el, this.f); } } });
  return { w, bar, head, resize: (el, px) => { el.clientWidth = px; sizes.get(el)(); } };
}

test('shortens in order, one step at a time, and takes it back when there is room again', () => {
  const t = load({ nokey: 100, short: 100, noreset: 100, tight: 100, icon: 50 });
  t.w.fitTopbar(); assert.strictEqual(t.bar.reads, 0, 'nothing before the window has a size');
  for (const [px, want] of [[900, ''], [800, ''], [799, 'nokey'], [700, 'nokey'], [650, 'nokey short'], [520, 'nokey short noreset'], [400, 'nokey short noreset tight'], [350, 'nokey short noreset tight icon'], [900, '']]) {
    t.resize(t.bar, px);
    assert.strictEqual([...t.bar.on].join(' '), want, px + ' px');
  }
});

test('measures again when a text changed, and not when nothing did', () => {
  const t = load({ nokey: 100, fewl: 80 });
  t.resize(t.bar, 800); t.resize(t.head, 300);
  const n = t.bar.reads;
  t.w.fitTopbar(); assert.strictEqual(t.bar.reads, n, 'a state push that changed nothing costs no layout');
  t.bar.textContent = 'Click again to turn off'; t.bar.full = 850; t.w.fitTopbar();
  assert.deepStrictEqual([...t.bar.on], ['nokey']);
  t.head.textContent = '12 lessons flagged for you'; t.head.full = 350; t.w.fitBoardHead();
  assert.deepStrictEqual([...t.head.on], ['fewl']);
});
