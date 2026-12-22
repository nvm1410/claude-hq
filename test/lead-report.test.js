// What the Team Lead is told about a worker's card (src/lead-report.js), and that main.js asks at both moments
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { needsNote, stopNote } = require('../src/lead-report');

const worker = (o = {}) => ({ id: 'a1', name: 'W', role: 'worker', assignedBy: 'lead1', ...o });
const card = (status, needs = '', o = {}) => ({ status, needs, headline: 'Moving the bot', updatedAt: 1, ...o });

test('a working card that asks the manager for something is told once per text', () => {
  const t = worker();
  const n = needsNote(t, card('working', 'Add the Vultr key in Keys'), 'opus');
  assert.match(n, /^\[Claude HQ, automatic\] Worker "W" \(opus\) asks the manager: Add the Vultr key in Keys\. /);
  assert.match(n, /still says working: Moving the bot/);
  assert.strictEqual(needsNote(t, card('working', 'Add the Vultr key in Keys', { updatedAt: 2 }), 'opus'), null);
  assert.strictEqual(needsNote(t, card('working', '  add the Vultr\n key in Keys ', { updatedAt: 3 }), 'opus'), null, 'only spacing or capitals changed');
  assert.match(needsNote(t, card('working', 'Approve the switch?'), 'opus'), /asks the manager: Approve the switch\? Its/);
  assert.strictEqual(needsNote(t, card('working', 'Add the Vultr key in Keys'), 'opus'), null, 'an earlier text again');
  assert.strictEqual(needsNote(JSON.parse(JSON.stringify(t)), card('working', 'Approve the switch?'), 'opus'), null, 'also after a restart');
});

test('no note for an empty text, the Assistant, the lead, or a session the lead did not start', () => {
  for (const x of ['', '  ', undefined, 'None', 'nothing.', 'n/a', '-']) assert.strictEqual(needsNote(worker(), card('working', x), 'x'), null, String(x));
  assert.ok(needsNote(worker(), card('working', 'No key for Vultr yet: add it'), 'x'));
  for (const o of [{ role: 'assistant' }, { role: 'lead' }, { assignedBy: null }]) {
    assert.strictEqual(needsNote(worker(o), card('working', 'x y'), 'x'), null);
    assert.strictEqual(stopNote(worker(o), card('done', 'x y'), 'x'), null);
  }
});

test('never two notes for one card: needs_input, blocked and done are told when the worker stops', () => {
  for (const s of ['needs_input', 'blocked', 'done']) {
    const t = worker(), c = card(s, 'Pick a server');
    assert.strictEqual(needsNote(t, c, 'x'), null, s);
    const note = stopNote(t, c, 'x'); assert.match(note, /\| Needs: Pick a server\./); assert.doesNotMatch(note, /closes it by itself/);
    assert.strictEqual(stopNote(t, c, 'x'), null);
    assert.strictEqual(needsNote(t, card('working', 'Pick a server', { updatedAt: 2 }), 'x'), null, 'the same text afterwards');
  }
  assert.strictEqual(stopNote(worker(), card('working', 'Pick'), 'x'), null);
});

test('main.js asks for a note at every card update and at the end of a turn (src/note-hold.js decides)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const fn = src.slice(src.indexOf('function boardUpdate('), src.indexOf('\n}\n', src.indexOf('function boardUpdate(')));
  assert.match(fn, /delivery\.ask\(tab, 'card'\)/);
  assert.match(src.slice(src.indexOf("case 'Stop':")), /^[\s\S]{0,500}delivery\.turnEnded\(tab\)/);
});

test('the note on a finished worker says when HQ closes it by itself', () => {
  const t = { ...worker(), closeWhenDone: { at: 1 } };
  assert.match(stopNote(t, card('done', ''), 'x'), /closes it by itself in a moment.*don't close it yourself/);
  assert.doesNotMatch(stopNote({ ...worker(), closeWhenDone: { at: 1 } }, card('needs_input', 'x y'), 'x'), /closes it by itself/);
});
