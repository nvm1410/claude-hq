// Tests for src/closing.js (the X hides HQ to the tray; a real quit asks while sessions are busy). Run: node --test
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/closing');

test('the X hides to the tray, minimizes without a tray icon, and closes only during a real quit', () => {
  assert.strictEqual(C.closeAction({ quitting: false, tray: true, dev: false }), 'hide');
  assert.strictEqual(C.closeAction({ quitting: false, tray: false, dev: false }), 'minimize');
  assert.strictEqual(C.closeAction({ quitting: false, tray: false, dev: true }), 'hide'); // a test window never shows up on the taskbar
  assert.strictEqual(C.closeAction({ quitting: true, tray: true, dev: false }), 'close');
});

test('a quit waits until the sessions are gone, but not for ever', async () => {
  const clock = () => { const c = { t: 1000, now: () => c.t, sleep: async (ms) => { c.t += ms; } }; return c; };
  const c = clock(), end = { 11: 1170, 12: 1600 };
  assert.deepStrictEqual(await C.waitGone([11, 12], { ...c, alive: (p) => c.t < end[p] }), []);
  assert.ok(c.t >= 1600 && c.t <= 1650);
  const d = clock();
  assert.deepStrictEqual(await C.waitGone([11, 12], { ...d, alive: (p) => p === 12 }), [12]);
  assert.ok(d.t >= 7000 && d.t <= 7100);
  assert.deepStrictEqual(await C.waitGone([], { sleep: () => assert.fail('nothing to wait for') }), []);
});

test('a quit saves before it ends the sessions', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const q = src.slice(src.indexOf("app.on('before-quit'"));
  const save = q.indexOf('saveAll();', q.indexOf("log('quitting: saving')")), kill = q.indexOf('.map(killPty)');
  assert.ok(save > 0 && kill > 0 && save < kill);
});

test('a quit asks for sessions at work, at a prompt, or idle while their card waits on something', () => {
  const b = C.quitBusy([
    { name: 'Lead', live: 'working', boardStatus: 'idle' },
    { name: 'Prompt', live: 'needs_approval', boardStatus: 'working' },
    { name: 'Wake-up', live: 'waiting', boardStatus: 'working' },
    { name: 'Finished', live: 'waiting', boardStatus: 'done' },
    { name: 'Asks you', live: 'waiting', boardStatus: 'needs_input' },
    { name: 'Paused', live: 'paused', boardStatus: 'working' }, // not running: a quit changes nothing for it
  ]);
  assert.deepStrictEqual(b, { active: ['Lead', 'Prompt'], waiting: ['Wake-up'] });
  const t = C.quitText(b).body;
  assert.match(t, /Working now: Lead, Prompt\. Waiting on something: Wake-up\./);
  assert.match(C.quitText({ active: Array.from({ length: 11 }, (_, i) => 'S' + i), waiting: [] }).body, /S7 and 3 more\./);
});
