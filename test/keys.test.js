// Tests for src/keys.js: hiding values in output, and keys_run's job object. Only made-up values; a fake safeStorage
// stands in for Windows DPAPI. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const { createKeys, makeRedactor, decodeOutput, urlParts, quoteArg } = require('../src/keys');

const FAKE = 'fake-SECRET-value-0123456789';
const hide = (value, text, name = 'K') => makeRedactor([{ name, value }]).redact(text);

test('hides a value as written, URL-encoded, base64, hex and wrapped over a line', () => {
  const v = 'abc/def+ghi=jkl mno';
  const forms = [v, encodeURIComponent(v), Buffer.from(v).toString('base64'), Buffer.from(v).toString('hex'), v.slice(0, 7) + '\n' + v.slice(7)];
  for (const f of forms) {
    const r = hide(v, `before ${f} after`);
    assert.strictEqual(r.hidden, 1, f);
    assert.ok(!r.text.includes(f), f);
    assert.match(r.text, /^before .*\[KEY:K\].* after$/s);
  }
});

test('a multi-line value printed with CRLF is hidden once output is normalised', () => {
  const pem = '-----BEGIN FAKE KEY-----\nAAAAfakefakefake\nBBBBfakefakefake\n-----END FAKE KEY-----';
  const out = decodeOutput(Buffer.from('key:\r\n' + pem.replace(/\n/g, '\r\n') + '\r\ndone\r\n'));
  const r = hide(pem, out);
  assert.strictEqual(r.hidden, 1);
  assert.ok(!r.text.includes('fakefakefake'));
  assert.strictEqual(r.text, 'key:\n[KEY:K]\ndone\n');
});

test('UTF-16 output is decoded, with or without a BOM, and its values are hidden', () => {
  const line = `token=${FAKE}\r\n`;
  const withBom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(line, 'utf16le')]);
  const noBom = Buffer.from(line, 'utf16le');
  for (const b of [withBom, noBom]) {
    const t = decodeOutput(b);
    assert.strictEqual(t, `token=${FAKE}\n`);
    assert.strictEqual(hide(FAKE, t).text, 'token=[KEY:K]\n');
  }
  // UTF-16 text after UTF-8 text in the same buffer (stdout and stderr share it): NULs are dropped, the value is found
  const mixed = Buffer.concat([Buffer.from('plain utf8 line with enough text to count\n'.repeat(4)), Buffer.from(FAKE, 'utf16le')]);
  const t = decodeOutput(mixed);
  assert.ok(t.includes(FAKE));
  assert.ok(!hide(FAKE, t).text.includes(FAKE));
});

test('plain UTF-8 (accents, Vietnamese, emoji) decodes unchanged', () => {
  const s = 'café € Tiếng Việt 🙂 ok\n';
  assert.strictEqual(decodeOutput(Buffer.from(s, 'utf8')), s);
});

test('URL-shaped values: the password, long path segments and query values are hidden on their own', () => {
  const rpc = 'https://rpc.example.invalid/v2/fakeApiKey0123456789abcdef';
  const db = 'postgres://user:fakePassw0rd!@db.example.invalid:5432/app';
  const q = 'https://api.example.invalid/feed?chain=base&apikey=fakeQueryKey123456';
  assert.deepStrictEqual(urlParts(rpc), ['fakeApiKey0123456789abcdef']);
  assert.ok(urlParts(db).includes('fakePassw0rd!'));
  assert.ok(urlParts(q).includes('fakeQueryKey123456'));
  assert.ok(!urlParts(q).includes('base'), 'short query values are not hidden');

  let r = hide(rpc, 'Error: request to https://rpc.example.invalid failed; key fakeApiKey0123456789abcdef rejected');
  assert.ok(!r.text.includes('fakeApiKey0123456789abcdef')); assert.strictEqual(r.hidden, 1);
  r = hide(db, 'auth failed for password "fakePassw0rd!"');
  assert.ok(!r.text.includes('fakePassw0rd!'));
  r = hide(q, 'GET /feed?apikey=fakeQueryKey123456 -> 401; chain=base');
  assert.ok(!r.text.includes('fakeQueryKey123456'));
  assert.ok(r.text.includes('chain=base'), 'ordinary short words stay');
  // the whole URL is still one hidden span, not three
  r = hide(rpc, `url=${rpc}.`);
  assert.strictEqual(r.text, 'url=[KEY:K].');
  // not a URL: no parts
  assert.deepStrictEqual(urlParts('just-a-plain-token-value'), []);
});

test('URL-shaped values: a token in the user part is hidden on its own; a short user name is not', () => {
  const git = 'https://fakeGhToken0123456789abcdefXYZ@github.example.invalid/org/repo.git';
  assert.ok(urlParts(git).includes('fakeGhToken0123456789abcdefXYZ'));
  const r = hide(git, "remote: Invalid username or password.\nfatal: Authentication failed for user 'fakeGhToken0123456789abcdefXYZ'");
  assert.ok(!r.text.includes('fakeGhToken0123456789abcdefXYZ'), r.text);
  assert.ok(r.text.includes('Authentication failed for user'));
  assert.ok(!urlParts('postgres://admin:fakePassw0rd!@db.example.invalid/app').includes('admin'), 'a short user name stays visible');
});

test('a value cut at the edge of kept output does not show its start or end', () => {
  const R = makeRedactor([{ name: 'K', value: FAKE }]);
  assert.strictEqual(R.cutEdge('output ends with ' + FAKE.slice(0, 10), true).text, 'output ends with [KEY:K?]');
  assert.strictEqual(R.cutEdge(FAKE.slice(-10) + ' and more', false).text, '[KEY:K?] and more');
});

test('quoteArg quotes like Node does for spawn', () => {
  assert.strictEqual(quoteArg('plain'), 'plain');
  assert.strictEqual(quoteArg(''), '""');
  assert.strictEqual(quoteArg('a b'), '"a b"');
  assert.strictEqual(quoteArg('say "hi"'), '"say \\"hi\\""');
  assert.strictEqual(quoteArg('dir\\ "x"'), '"dir\\ \\"x\\""');
  assert.strictEqual(quoteArg('ends with \\'), '"ends with \\\\"');
});

// ---------------------------------------------------------------- keys_run, for real (Windows only)
const fakeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('enc:' + s, 'utf8'),
  decryptString: (b) => Buffer.from(b).toString('utf8').slice(4),
};
const pings = () => (execSync('tasklist /FI "IMAGENAME eq PING.EXE" /FO CSV /NH').toString().match(/PING\.EXE/gi) || []).length;
const win = process.platform === 'win32';

test('a value saved untrimmed (before 0.11.0) is still hidden, with or without its spaces', () => {
  const r = hide(`  ${FAKE}\n`, `got ${FAKE} here`);
  assert.strictEqual(r.text, 'got [KEY:K] here');
});

test('keys: values are trimmed on save', { skip: !win }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-keys-'));
  const K = createKeys(dir, () => {}, fakeStorage);
  await K.set({ name: 'HQ_TEST_KEY', value: `  ${FAKE}\r\n` });
  const enc = JSON.parse(fs.readFileSync(path.join(dir, 'keys.json'), 'utf8')).keys[0].enc;
  assert.strictEqual(fakeStorage.decryptString(Buffer.from(enc, 'base64')), FAKE);
});

test('keys_run: hides the value, and stops what the command left running (start /b, Start-Process)', { skip: !win, timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-keys-'));
  const K = createKeys(dir, () => {}, fakeStorage);
  await K.set({ name: 'HQ_TEST_KEY', value: FAKE });
  const tab = { id: 'test0001', name: 'test', cwd: dir };
  const before = pings();
  // cmd: a detached ping and a printed value
  let out = await K.run(tab, { keys: ['HQ_TEST_KEY'], command: 'start "" /b ping -n 30 127.0.0.9 >nul & node -e "console.log(process.env.HQ_TEST_KEY)" & cd & exit /b 125' });
  assert.match(out, /Exit code 125/, 'a command\'s own exit code 125 is not taken for a job failure');
  assert.ok(out.toLowerCase().includes(dir.toLowerCase()), 'runs in the session\'s folder');
  assert.ok(out.includes('[KEY:HQ_TEST_KEY]'), out);
  assert.ok(!out.includes(FAKE));
  // powershell: Start-Process (a separate process, not a child pipe)
  out = await K.run(tab, { keys: ['HQ_TEST_KEY'], shell: 'powershell', command: "Start-Process ping -ArgumentList '-n','30','127.0.0.9' -WindowStyle Hidden; Write-Output ('v=' + $env:HQ_TEST_KEY)" });
  assert.match(out, /Exit code 0/);
  assert.ok(out.includes('v=[KEY:HQ_TEST_KEY]'), out);
  await new Promise((r) => setTimeout(r, 500));
  assert.strictEqual(pings(), before, 'no ping.exe left running');
});

test('keys_run: a timed-out command is stopped with everything it started', { skip: !win, timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-keys-'));
  const K = createKeys(dir, () => {}, fakeStorage);
  await K.set({ name: 'HQ_TEST_KEY', value: FAKE });
  const before = pings();
  const out = await K.run({ id: 'test0002', name: 'test', cwd: dir }, { keys: ['HQ_TEST_KEY'], timeout_seconds: 2, command: 'start "" /b ping -n 30 127.0.0.8 >nul & ping -n 30 127.0.0.7 >nul' });
  assert.match(out, /Timed out/);
  await new Promise((r) => setTimeout(r, 1000));
  assert.strictEqual(pings(), before);
});

test('keys_run: bash gets the command as one argument (quotes and backslashes intact)', { skip: !win, timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-keys-'));
  const K = createKeys(dir, () => {}, fakeStorage);
  await K.set({ name: 'HQ_TEST_KEY', value: FAKE });
  let out;
  try { out = await K.run({ id: 'test0003', name: 'test', cwd: dir }, { keys: ['HQ_TEST_KEY'], shell: 'bash', command: `printf '%s|' "a b" 'c"d' 'e\\f'; echo "$HQ_TEST_KEY"` }); }
  catch (e) { if (/Git Bash was not found/.test(e.message)) return t.skip('no Git Bash'); throw e; }
  assert.ok(out.includes('a b|c"d|e\\f|[KEY:HQ_TEST_KEY]'), out);
});
