// Tests for src/close-when-done.js, src/log.js. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../src/close-when-done');
const { createLog, worthLogging, MAX } = require('../src/log');

const T0 = 1e12;
const setup = (busy = true) => { const tab = { id: 'a', name: 'W' }; C.ask(tab, { summary: 's', busy }, T0); return tab; };
const R = (o = {}) => ({ proc: 1, ready: true, live: 'waiting', restAt: T0 + 60_000, background: 0, ...o });
const O = (o = {}) => ({ card: { status: 'done', updatedAt: T0 + 50_000 }, empty: true, now: T0 + 60_000 + C.REST_MS, ...o });

test('a worker is closed once it is done and at rest, not before', () => {
  assert.strictEqual(C.look(setup(), R(), O()), 'close');
  assert.strictEqual(C.look({ id: 'b' }, R(), O()), null, 'nobody asked');
  assert.strictEqual(C.look(setup(), R(), O({ now: T0 + 60_000 + C.REST_MS - 1 })), null);
  for (const r of [{ live: 'working', restAt: 0 }, { live: 'needs_approval', restAt: 0 }, { live: 'paused' }, { live: 'exited' }, { proc: null }, { ready: false }, { background: 1 }]) assert.strictEqual(C.look(setup(), R(r), O()), null, JSON.stringify(r));
});

test('one that waits for the manager, or that the manager writes in, stays open', () => {
  for (const o of [{ prompt: true }, { empty: false }, { typing: true }, { front: true }, { pending: 1 }, { keysRunning: 1 },
    { card: { status: 'needs_input', updatedAt: T0 + 5e4 } }, { card: { status: 'blocked', updatedAt: T0 + 5e4 } }, { card: { status: 'done', needs: 'Send me the price', updatedAt: T0 + 5e4 } }, { card: { status: 'working', updatedAt: T0 + 5e4 } }, { card: null }]) {
    assert.strictEqual(C.look(setup(), R(), O(o)), null, JSON.stringify(o));
    assert.strictEqual(C.look(setup(), R(), O({ ...o, now: T0 + 9e8 })), null, 'and not hours later: ' + JSON.stringify(o));
  }
});

test('a "done" from before the request is not the end of the work: the Team Lead is told once', () => {
  const tab = setup(), old = { card: { status: 'done', updatedAt: T0 - 5 } };
  assert.strictEqual(C.look(tab, R(), O(old)), null);
  const late = O({ ...old, now: T0 + 60_000 + C.OLD_CARD_MS });
  assert.match(C.look(tab, R(), late).tell, /"W" was to be closed when finished\..*stays open/);
  assert.strictEqual(C.look(tab, R(), late), null, 'once');
  assert.strictEqual(C.look(tab, R(), O()), 'close', 'then the card is written: closed after all');
  assert.strictEqual(C.look(setup(false), R(), O(old)), 'close', 'it was at rest and done when asked');
  assert.strictEqual(C.cancel(tab), true); assert.strictEqual(C.look(tab, R(), O()), null); assert.strictEqual(C.cancel(tab), false);
});

test('hq.log: the hooks of every step are left out, two files of a fixed size at most', () => {
  assert.deepStrictEqual(['PreToolUse', 'PostToolUse', 'PostToolBatch', 'SubagentStop'].filter(worthLogging), []);
  for (const e of ['SessionStart', 'UserPromptSubmit', 'Stop', 'Notification', 'PermissionRequest', 'PostToolUseFailure', 'SessionEnd']) assert.ok(worthLogging(e), e);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hq-log-')), 'hq.log'), log = createLog(f, { max: 2000 });
  for (let i = 0; i < 200; i++) log('line', i, 'x'.repeat(40));
  assert.ok(fs.statSync(f).size < 2100 && fs.statSync(f + '.old').size < 2100);
  const all = fs.readFileSync(f + '.old', 'utf8') + fs.readFileSync(f, 'utf8');
  assert.match(all, /line 199 x+\n$/);
  assert.ok(MAX >= 14 * 110_000, 'one file alone holds two weeks');
});

test('the tab in front stays open, and for a moment after the manager left it', () => {
  const tab = setup(), r = R(), at = T0 + 60_000 + C.REST_MS;
  assert.strictEqual(C.look(tab, r, O({ front: true, now: at + 5000 })), null);
  assert.strictEqual(C.look(tab, r, O({ now: at + 7000 })), null, 'they may come right back');
  assert.strictEqual(C.look(tab, r, O({ now: at + 5000 + C.REST_MS })), 'close');
});
test('finished, but kept open by the manager\'s tab or typing: the Team Lead is told once after 30 minutes, and it still closes later', () => {
  const at = T0 + 60_000 + C.REST_MS;
  for (const [o, why] of [[{ front: true }, /its tab is the one in front/], [{ typing: true }, /unlocked it to type/], [{ empty: false }, /its input box is not empty/]]) {
    const tab = setup(), r = R();
    assert.strictEqual(C.look(tab, r, O({ ...o, now: at })), null);
    assert.strictEqual(C.look(tab, r, O({ ...o, now: at + C.KEPT_MS - 1 })), null);
    assert.match(C.look(tab, r, O({ ...o, now: at + C.KEPT_MS })).tell, why);
    assert.strictEqual(C.look(tab, r, O({ ...o, now: at + 9 * C.KEPT_MS })), null, 'once');
    assert.strictEqual(C.look(tab, r, O({ now: at + 10 * C.KEPT_MS })), 'close');
  }
  const t1 = setup(), old = { card: { status: 'done', updatedAt: T0 - 5 }, front: true }; // an older card: that is said instead
  assert.strictEqual(C.look(t1, R(), O({ ...old, now: at + C.OLD_CARD_MS })), null);
  assert.match(C.look(t1, R(), O({ ...old, now: at + C.KEPT_MS })).tell, /its card still says what it said before you asked/);
  assert.strictEqual(C.look(t1, R(), O({ ...old, now: at + 9 * C.KEPT_MS })), null);
  // the 30 minutes count only while it is finished, and start again when it was not kept in between
  const tab = setup(), r = R(), front = (o = {}) => O({ front: true, ...o });
  C.look(tab, r, front({ now: at })); C.look(tab, r, front({ now: at + 1000, prompt: true })); C.look(tab, r, front({ now: at + 2000 }));
  assert.strictEqual(C.look(tab, r, front({ now: at + C.KEPT_MS + 1000 })), null);
  assert.ok(C.look(tab, r, front({ now: at + C.KEPT_MS + 2000 })).tell);
  for (const o of [{ card: { status: 'needs_input', updatedAt: T0 + 5e4 } }, { prompt: true }, { keysRunning: 1 }]) { const t = setup(), x = R(); C.look(t, x, front({ now: at, ...o })); assert.strictEqual(C.look(t, x, front({ now: at + 9 * C.KEPT_MS, ...o })), null, JSON.stringify(o)); }
});
