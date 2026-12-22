// Tests for src/session-find.js, with made-up sessions. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const { findOpen, findClosed, findToRead, closedLine } = require('../src/session-find');

const T = (id, name) => ({ id, name, cwd: 'D:\\x' });
const C = (id, name, closedAt = 1e12) => ({ tab: T(id, name), closedAt, summary: 'did it' });
const open = [T('aa01', 'Shop - fix login'), T('aa02', 'Shop - new menu'), T('aa03', 'Blog')];
const closed = [C('bb01', 'Shop - prices'), C('bb02', 'Blog'), C('bb03', 'Report'), C('bb04', 'Report', 2e12), C('bb05', 'Shop')];

test('open sessions: a full name, an id, or a part that fits exactly one', () => {
  assert.strictEqual(findOpen(open, ' BLOG ').id, 'aa03');
  assert.strictEqual(findOpen(open, 'login').id, 'aa01');
  assert.strictEqual(findOpen(open, 'aa02').id, 'aa02');
  assert.throws(() => findOpen(open, 'shop'), /matches 2 sessions/);
  assert.strictEqual(findOpen(open, 'prices'), null, 'never a closed one: this is what writing and closing use');
  assert.strictEqual(findOpen(open, ''), null);
});

test('for reading: closed ones too; an open one first, a full name before a part of one, a repeated name asks for the id', () => {
  const r = (x) => findToRead(open, closed, x);
  assert.strictEqual(r('Blog').tab.id, 'aa03');
  assert.strictEqual(r('prices').closed.tab.id, 'bb01');
  assert.strictEqual(r('Shop').closed.tab.id, 'bb05');
  assert.strictEqual(r('menu').tab.id, 'aa02');
  assert.strictEqual(r('bb02').closed.tab.id, 'bb02');
  assert.strictEqual(r('nothing'), null);
  assert.throws(() => r('report'), /matches 2 closed sessions \(Report \(id bb03, .*Use the id\./);
  assert.strictEqual(r('bb04').closed.closedAt, 2e12);
  assert.strictEqual(findClosed(closed, 'login'), null);
});

test('a closed line is never taken for an open session by the install script', () => {
  const line = closedLine(closed[0], ', sonnet');
  assert.match(line, /^- Shop - prices \(closed 2001-09-09 01:46 UTC, id bb01\), folder D:\\x, sonnet: did it$/);
  assert.doesNotMatch(line, /\[id /); // scripts/install.js, parseSessions
});
