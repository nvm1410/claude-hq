// Tests for src/remote-switch.js (presses on the Remote switch) with a fake clock. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const { createSwitch, CONFIRM_MS, GAP_MS } = require('../src/remote-switch');

function rig(on = false) {
  const t = { now: 1_000_000, on, lines: [], timers: [], sets: [] };
  t.sw = createSwitch({
    log: (...a) => t.lines.push(a.join(' ')),
    getOn: () => t.on,
    setOn: (v) => { t.sets.push(v); t.on = v; },
    onChange: () => {},
    now: () => t.now,
    timer: (fn, ms) => t.timers.push({ fn, at: t.now + ms }),
  });
  t.wait = (ms) => { t.now += ms; for (const x of t.timers.splice(0)) { if (x.at <= t.now) x.fn(); else t.timers.push(x); } };
  return t;
}
const mouse = { how: 'pointer', pointerType: 'mouse', detail: 1, isTrusted: true };
const touch = { how: 'pointer', pointerType: 'touch', detail: 1, isTrusted: true };
const uia = { how: 'programmatic', pointerType: '', detail: 0, isTrusted: true };

test('one press turns it on', () => {
  const t = rig(false);
  assert.match(t.sw.press(mouse), /turn on/);
  assert.deepStrictEqual(t.sets, [true]);
});

test('one press while on does not turn it off; the confirmation runs out', () => {
  const t = rig(true);
  assert.match(t.sw.press(touch), /asks to confirm/);
  assert.ok(t.sw.isArmed());
  t.wait(CONFIRM_MS + 100);
  assert.ok(!t.sw.isArmed());
  assert.deepStrictEqual(t.sets, []);
  assert.ok(t.lines.some((l) => /not confirmed, stays on/.test(l)));
  // a press after it ran out asks again, it does not turn off
  assert.match(t.sw.press(mouse), /asks to confirm/);
  assert.deepStrictEqual(t.sets, []);
});

test('two presses 0.5-4 s apart turn it off, also by UI Automation', () => {
  for (const p of [mouse, uia]) {
    const t = rig(true);
    t.sw.press(p); t.wait(800);
    assert.match(t.sw.press(p), /turn off \(confirmed\)/);
    assert.deepStrictEqual(t.sets, [false]);
  }
});

test('a double click, double tap or bouncing pen (one burst) does not turn it off', () => {
  const t = rig(true);
  t.sw.press(touch); t.wait(120);
  assert.match(t.sw.press(touch), /ignored .*one burst/);
  assert.deepStrictEqual(t.sets, []);
  // the confirmation still waits for a real second press
  t.wait(1000);
  assert.match(t.sw.press(mouse), /turn off/);
});

test('a held key repeating never counts', () => {
  const t = rig(true);
  t.sw.press({ how: 'keyboard', detail: 0, key: 'Enter', isTrusted: true }); t.wait(700);
  assert.match(t.sw.press({ how: 'keyboard', detail: 0, key: 'Enter', repeat: true, isTrusted: true }), /ignored .*repeating/);
  assert.deepStrictEqual(t.sets, []);
});

test('presses in the first 3 s after resume, unlock or a frozen process are ignored; idle return is only logged', () => {
  for (const ev of ['resume', 'unlock-screen']) {
    const t = rig(false);
    t.sw.power(ev); t.wait(1000);
    assert.match(t.sw.press(touch), new RegExp('ignored \\(within 3 s of ' + ev));
    t.wait(2500);
    assert.match(t.sw.press(touch), /turn on/);
  }
  // the sampler or the press itself sees a clock gap (sleep / modern standby froze the process)
  const t = rig(false);
  t.sw.sample(0); t.wait(GAP_MS + 60_000);
  assert.match(t.sw.press(touch), /ignored \(within 3 s of clock-gap/);
  assert.ok(t.lines.some((l) => /^power: clock-gap/.test(l)));
  // a return after a long time without input: logged, but the press works
  const u = rig(false);
  for (let i = 0; i < 5; i++) { u.sw.sample(400 + i); u.wait(1000); }
  u.sw.sample(0);
  assert.ok(u.lines.some((l) => /input again after 404 s/.test(l)));
  assert.match(u.sw.press(mouse), /turn on/);
});

test('a power event drops a pending confirmation', () => {
  const t = rig(true);
  t.sw.press(mouse); t.wait(500);
  t.sw.power('lock-screen');
  assert.ok(!t.sw.isArmed());
  t.wait(500);
  assert.match(t.sw.press(mouse), /asks to confirm/);
  assert.deepStrictEqual(t.sets, []);
});

test('a press while the system is still idle is flagged as not from real input', () => {
  const lines = [];
  let idleS = 600;
  const sw = createSwitch({ log: (...a) => lines.push(a.join(' ')), getOn: () => true, setOn: () => {}, onChange: () => {}, idleNow: () => idleS, timer: () => {} });
  sw.press(mouse);
  assert.ok(/600 s at the press \(no real input just now/.test(lines.pop()));
  idleS = 0;
  sw.press(mouse);
  const l = lines.find((x) => x.startsWith('remote switch: press'));
  assert.ok(/, 0 s at the press;/.test(l), l);
});

test('every press is logged with its source', () => {
  const t = rig(true);
  t.sw.power('resume'); t.wait(12_000); t.sw.sample(7);
  t.sw.press({ ...touch, x: 1200, y: 14, px: 1051, py: 18, hasFocus: true, visible: 'visible' });
  const l = t.lines.find((x) => x.startsWith('remote switch: press'));
  for (const part of ['pointer pointerType=touch detail=1 trusted=true', 'at screen 1200,14 page 1051,18', 'windowFocus=true', '12.0 s after resume', 'idle before 7 s', 'session unlocked', 'switch on']) {
    assert.ok(l.includes(part), `${part} missing in: ${l}`);
  }
});
