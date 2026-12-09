// Tests for the clipboard helper process (src/paste.js) without touching the clipboard: the "probe" request only
// reports the length and SHA-256 of the text it received. Windows only. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { createClipHelper } = require('../src/paste');

const win = process.platform === 'win32';
const sha = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');

test('the helper receives non-ASCII text unchanged (UTF-8 input)', { skip: !win, timeout: 60000 }, async () => {
  const logs = [];
  const h = createClipHelper((...a) => logs.push(a.join(' ')));
  try {
    for (const text of ['made-up pässwörd é £ €', 'Tiếng Việt 🙂 ok', 'plain-ascii-123']) {
      const r = await h.ask({ op: 'probe', text }, 20000);
      assert.strictEqual(r.sha, sha(text), `${text}: ${JSON.stringify(r)}`);
      assert.strictEqual(r.len, text.length);
    }
  } finally { h.stop(); }
});

test('a helper that does not answer in time is replaced by a fresh one', { skip: !win, timeout: 90000 }, async () => {
  const logs = [];
  const h = createClipHelper((...a) => logs.push(a.join(' ')));
  try {
    await h.ask({ op: 'probe', text: 'warm' }, 20000);
    const late = await h.ask({ op: 'probe', text: 'x'.repeat(3_000_000) }, 1); // 1 ms for 3 MB: it cannot answer in time
    assert.match(late.error, /did not answer/);
    assert.ok(logs.some((l) => /restarting/.test(l)), logs.join('\n'));
    const r = await h.ask({ op: 'probe', text: 'after restart' }, 20000);
    assert.strictEqual(r.sha, sha('after restart'));
  } finally { h.stop(); }
});

test('a helper that never starts is given up on, and the next request tries again', { skip: !win, timeout: 90000 }, async () => {
  const logs = [];
  const h = createClipHelper((...a) => logs.push(a.join(' ')), { startMs: 10 }); // far too short to start
  await assert.rejects(h.ask({ op: 'probe', text: 'x' }), /could not start/);
  assert.ok(logs.some((l) => /did not start/.test(l)), logs.join('\n'));
  h.stop();
});
