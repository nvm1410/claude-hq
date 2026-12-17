// Tabs that are fake Claudes for tests of Remote Control (src/remotes.js): each draws an input box on a real headless
// screen and answers /remote-control the way Claude Code does. f.keys: everything typed into it; f.sent: messages sent
// with Enter; f.prompt(text): a permission prompt in place of the input box, f.answer(): the prompt is gone.
// f.draft(text, at): unsent text in the box, the cursor after its first at letters; a long one goes over several rows.
// delay: HQ's copy of the screen shows what Claude drew that many ms later, as in real life.
// f.before(what, fn): fn runs once, at the moment HQ reads the screen before the key meant for what it shows: 'hint' (the
// Enter after /remote-control), 'panel' (the arrow key), 'selected' (the Enter on "Disconnect this session").
const assert = require('node:assert');
const { createScreen } = require('../../src/screen');
const { createRemotes } = require('../../src/remotes');

const RULE = '─'.repeat(100);
function fakeClaude(r, { connected = false, delay = 0 } = {}) {
  const f = { connected, keys: '', enters: 0, sent: [], atPrompt: '' };
  let box = '', after = ''; // the text before and after the cursor
  let panel = false, up = false, q = ''; // the panel as Claude Code 2.1.346 draws it, opened on "Continue"
  const lines = [];
  const draw = () => {
    const all = box + after, rows = all.match(/.{1,96}/g) || [''], end = lines.length + 2, at = Math.min(Math.floor(box.length / 96), rows.length - 1);
    const hint = all === '/remote-control' ? '❯ /remote-control      ' + (f.connected ? 'Disconnect Remote Control' : 'Control this session from your phone or claude.ai/code') : '';
    const body = q ? [...lines, RULE, ' Do you want to create ' + q + '?', ' ❯ 1. Yes', '   2. No', ' esc to cancel'] : panel ? [...lines, ' Remote Control', (up ? ' ❯' : '  ') + ' Disconnect this session', '   Show QR code', (up ? '  ' : ' ❯') + ' Continue', ' ↑/↓ to navigate · enter to select · esc to close'] : [...lines, RULE, ...rows.map((l, i) => (i ? '  ' : '❯ ') + l), RULE, hint];
    const show = (d) => { if (delay) setTimeout(() => r.screen.write(d), delay); else r.screen.write(d); };
    show('\x1b[2J\x1b[H' + body.join('\r\n') + (panel || q ? '' : `\x1b[${end + at};${3 + box.length - 96 * at}H`));
  };
  f.say = (l) => { lines.push(l); draw(); };
  f.connect = () => { f.connected = true; f.say('/remote-control is active · Continue here, on your phone, or at https://claude.ai/code/x'); };
  f.prompt = (t) => { q = t; draw(); }; f.answer = () => { q = ''; draw(); };
  r.proc = { write(d) {
    f.keys += d;
    if (q) { f.atPrompt += d; return; }
    const m = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(d);
    if (m) box += m[1];
    else if (panel && d === '\x1b[A') up = true;
    else if (panel && d === '\x1b') { panel = false; box = ''; }
    else if (d === '\r') {
      f.enters++;
      if (panel) { panel = false; f.connected = false; f.say('  ⎿  Remote Control disconnected.'); }
      else if (box + after === '/remote-control') { box = after = ''; if (f.connected) { panel = true; up = false; } else return f.connect(); } else if (box + after) { f.sent.push({ text: box + after, connected: f.connected }); box = after = ''; }
    } else if (/^\x7f+$/.test(d)) box = box.slice(0, -d.length); else box += d;
    draw();
  } };
  r.screen = createScreen(110, 30);
  const term = r.screen.term, real = term.write.bind(term);
  let wait = null;
  f.before = (what, fn) => { wait = { what, fn }; };
  term.write = (d, cb) => { // '' with a callback: HQ waits for the screen, and reads it when this returns
    if (d === '' && cb && wait) {
      const rows = r.screen.rows(), has = (re) => rows.some((l) => re.test(l));
      const now = has(/❯ Disconnect this session/) ? 'selected' : has(/Disconnect this session/) ? 'panel' : has(/\/remote-control\s{2,}\S/) ? 'hint' : '';
      if (now === wait.what) { const { fn } = wait; wait = null; fn(); }
    }
    return real(d, cb);
  };
  f.draft = (text, at = text.length) => { box = text.slice(0, at); after = text.slice(at); draw(); };
  f.box = () => box + after; f.panel = () => panel;
  r.ready = true; r.live = 'waiting'; r.queue = [];
  draw();
  return f;
}
async function until(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) assert.fail('timed out: ' + what); await new Promise((r) => setTimeout(r, 50)); }
}
// extra: more of HQ's state; cards: { tab id: board card }
function setup(tabs, extra = {}, cards = {}) {
  const state = { tabs, ...extra }, rt = new Map(), logs = [], started = [];
  const R = (id) => { if (!rt.has(id)) rt.set(id, { proc: null, queue: [] }); return rt.get(id); };
  const remotes = createRemotes({ log: (...a) => logs.push(a.join(' ')), getState: () => state, R, save() {}, changed() {}, push() {},
    card: (t) => cards[t.id] || null, pending: (t) => R(t.id).queue.length,
    startPty: (t) => { started.push(t.id); }, flush() {}, dev: false });
  return { state, R, remotes, logs, started, cards };
}
const tab = (id, role, name) => ({ id, role, name });

module.exports = { fakeClaude, until, setup, tab };
