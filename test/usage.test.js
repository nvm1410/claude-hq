// Tests for the plan usage meter: src/usage.js (parse Claude Code's get_usage answer, what the top bar shows) and
// src/usage-read.js (talking to a `claude -p` over stream-json), with the answer captured live from Claude Code
// 2.1.337 (test/fixtures/usage-answer.json) and a fake claude process. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const Usage = require('../src/usage');
const { readUsage, answerIn, hide, ARGS } = require('../src/usage-read');
const fixture = require('./fixtures/usage-answer.json');

const live = fixture.response.response;
const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime(); // local time, as the meter shows it
const NOW = at(2026, 12, 10, 14, 0);
const iso = (t) => new Date(t).toISOString();
const lim = (kind, percent, resets, extra = {}) => ({ kind, group: 'x', percent, percent_precise: null, severity: 'normal', resets_at: resets == null ? null : iso(resets), scope: null, is_active: true, ...extra });
const answer = (limits, more = {}) => ({ subscription_type: 'max', rate_limits_available: true, rate_limits: { limits }, ...more });
const ok = (data, ago = 60e3) => ({ at: NOW - ago, data, error: null, reading: false, lastTry: NOW - ago });

test('the live answer: weekly all-models and the per-model weekly row, no 5-hour row', () => {
  const d = Usage.parse(live);
  assert.strictEqual(d.plan, 'max');
  assert.strictEqual(d.available, true);
  assert.deepStrictEqual(d.limits.map((r) => [r.key, r.short, r.label, r.percent, r.precise]),
    [['weekly_all', 'Week', 'Week (all models)', 36, 35.1], ['weekly_scoped:Fable', 'Fable', 'Week (Fable)', 24, 23.2]]);
  assert.strictEqual(d.limits[0].resetsAt, Date.parse('2026-12-15T23:00:00.131Z'));
  assert.strictEqual(d.extra, null); // extra usage is off
});

test('limits[] rows are classified on kind, never on a label; the 5-hour row comes first', () => {
  const d = Usage.parse(answer([
    lim('weekly_scoped', 50, NOW + 3 * 864e5, { scope: { model: { display_name: 'Opus' } } }),
    lim('weekly_all', 31, NOW + 4 * 864e5),
    lim('session', 42, NOW + 2 * 3600e3),
    lim('monthly_thing', 5, null),
    null, { kind: 'session' /* no percent */ },
  ]));
  assert.deepStrictEqual(d.limits.map((r) => r.short), ['5h', 'Week', 'Monthly', 'Opus']);
  assert.deepStrictEqual(d.limits.map((r) => r.label), ['5-hour session', 'Week (all models)', 'Monthly thing', 'Week (Opus)']);
});

test('an older answer without limits[] falls back to five_hour / seven_day / per-model fields', () => {
  const d = Usage.parse({ rate_limits_available: true, rate_limits: {
    five_hour: { utilization: 42, resets_at: iso(NOW + 3600e3) }, seven_day: { utilization: 31, resets_at: iso(NOW + 864e5) },
    seven_day_opus: { utilization: 81, resets_at: iso(NOW + 864e5) }, seven_day_sonnet: null,
    model_scoped: [{ display_name: 'Fable', utilization: 12, resets_at: iso(NOW + 864e5) }] } });
  assert.deepStrictEqual(d.limits.map((r) => [r.short, r.percent]), [['5h', 42], ['Week', 31], ['Fable', 12], ['Opus', 81]]);
});

test('plan limits not available (API key, Bedrock, Vertex) and junk answers', () => {
  const d = Usage.parse({ subscription_type: null, rate_limits_available: false, rate_limits: null });
  assert.strictEqual(d.available, false);
  const v = Usage.view(ok(d), NOW);
  assert.strictEqual(v.state, 'unavailable');
  assert.strictEqual(Usage.barText(v), 'Usage —');
  assert.match(v.title, /do not apply/);
  assert.throws(() => Usage.parse(null));
  assert.throws(() => Usage.parse('x'));
  // labels from the server are cut and cleaned (no control characters into the page or the log)
  const odd = Usage.parse(answer([lim('weekly_scoped', 3, NOW + 864e5, { scope: { model: { display_name: 'A\u001b[31mB' + 'x'.repeat(80) } } })]));
  assert.ok(!/[\u0000-\u001f]/.test(odd.limits[0].label) && odd.limits[0].short.length <= 40);
});

test('the bar: 5h and week with reset times, colours at 80 and 95', () => {
  const d = Usage.parse(answer([lim('session', 42, at(2026, 12, 10, 16, 0)), lim('weekly_all', 31, at(2026, 12, 14, 6, 0))]));
  const v = Usage.view(ok(d), NOW);
  assert.strictEqual(v.state, 'ok');
  assert.strictEqual(Usage.barText(v), '5h 42% · 16:00 | Week 31% · Mon');
  assert.deepStrictEqual(v.items.map((i) => i.level), ['ok', 'ok']);
  assert.strictEqual(v.level, 'ok');
  assert.deepStrictEqual([79, 80, 94, 95, 100].map(Usage.level), ['ok', 'warn', 'warn', 'crit', 'crit']);
  const hot = Usage.view(ok(Usage.parse(answer([lim('session', 96, NOW + 3600e3), lim('weekly_all', 85, NOW + 864e5 * 3)]))), NOW);
  assert.deepStrictEqual(hot.items.map((i) => i.level), ['crit', 'warn']);
  assert.strictEqual(hot.level, 'crit');
});

test('a per-model weekly limit joins the bar only once it reaches 80 %; the details list every limit', () => {
  const rows = (opus) => answer([lim('session', 10, NOW + 3600e3), lim('weekly_all', 20, NOW + 864e5 * 2),
    lim('weekly_scoped', opus, NOW + 864e5 * 2, { scope: { model: { display_name: 'Opus' } } })]);
  const calm = Usage.view(ok(Usage.parse(rows(50))), NOW);
  assert.deepStrictEqual(calm.items.map((i) => i.short), ['5h', 'Week']);
  assert.strictEqual(calm.rows.length, 3);
  assert.match(calm.lines.join('\n'), /Week \(Opus\): 50% used · resets /);
  const near = Usage.view(ok(Usage.parse(rows(88))), NOW);
  assert.deepStrictEqual(near.items.map((i) => [i.short, i.level]), [['5h', 'ok'], ['Week', 'ok'], ['Opus', 'warn']]);
});

test('the live answer shows "Week" in the bar, both weekly rows in the details, and says the 5-hour window is not reported', () => {
  const now = Date.parse('2026-12-10T07:20:00Z');
  const v = Usage.view({ at: now - 120e3, data: Usage.parse(live), error: null }, now);
  assert.deepStrictEqual(v.items.map((i) => i.short), ['Week']);
  assert.strictEqual(v.items[0].text, '35%'); // as /usage says it ("35% used"), not the server's rounded-up 36
  assert.deepStrictEqual(v.rows.map((r) => [r.label, r.pct]), [['Week (all models)', '35.1%'], ['Week (Fable)', '23.2%']]);
  assert.ok(v.notes.includes('5-hour session: not reported right now.'));
  assert.match(v.title, /Last read \d\d:\d\d \(2 min ago\)\. Plan: max\./);
});

test('exact reset times in local time, and how far away they are', () => {
  assert.strictEqual(Usage.resetLong(at(2026, 12, 10, 18, 5), NOW), 'today 18:05');
  assert.strictEqual(Usage.resetLong(at(2026, 12, 15, 6, 0), NOW), 'Tue 15 Dec, 06:00');
  assert.strictEqual(Usage.resetShort(at(2026, 12, 11, 9, 30), NOW), '09:30'); // within a day: the time
  assert.strictEqual(Usage.resetShort(at(2026, 12, 15, 6, 0), NOW), 'Tue'); // later: the weekday
  assert.strictEqual(Usage.span(42 * 60e3), '42 min');
  assert.strictEqual(Usage.span(3 * 3600e3 + 5 * 60e3), '3 h 5 min');
  assert.strictEqual(Usage.span(5 * 864e5 + 18 * 3600e3), '5 d 18 h');
  assert.strictEqual(Usage.span(10e3), 'under a minute');
  const v = Usage.view(ok(Usage.parse(answer([lim('session', 42, at(2026, 12, 10, 16, 30))]))), NOW);
  assert.strictEqual(v.rows[0].reset, 'resets today 16:30 (in 2 h 30 min)');
});

test('missing: nothing read yet, reading, or the first read failed: "—" and the reason, never a number', () => {
  const none = Usage.view(null, NOW);
  assert.strictEqual(none.state, 'missing');
  assert.strictEqual(Usage.barText(none), 'Usage —');
  assert.match(none.title, /No usage reading yet/);
  assert.match(Usage.view({ reading: true }, NOW).title, /Reading usage from Claude Code/);
  const failed = Usage.view({ at: null, data: null, error: 'Claude Code did not answer within 30 s', lastTry: NOW - 60e3 }, NOW);
  assert.strictEqual(failed.state, 'error');
  assert.strictEqual(Usage.barText(failed), 'Usage —');
  assert.match(failed.title, /Last try 13:59: Claude Code did not answer within 30 s/);
  const empty = Usage.view(ok(Usage.parse(answer([]))), NOW);
  assert.strictEqual(empty.state, 'missing');
  assert.match(empty.title, /reported no plan limits/);
});

test('stale: a reading older than 15 minutes is not shown as a number; the hover says what it said and why', () => {
  const d = Usage.parse(answer([lim('session', 42, NOW + 3600e3), lim('weekly_all', 31, NOW + 864e5)]));
  const fresh = Usage.view(ok(d, Usage.STALE_MS - 1000), NOW);
  assert.strictEqual(fresh.state, 'ok');
  const old = Usage.view({ ...ok(d, Usage.STALE_MS + 1000), error: 'Claude Code stopped (exit 1) without an answer', lastTry: NOW - 30e3 }, NOW);
  assert.strictEqual(old.state, 'stale');
  assert.strictEqual(Usage.barText(old), 'Usage —');
  assert.doesNotMatch(Usage.barText(old), /42|31/);
  assert.match(old.title, /over 15 minutes old/);
  assert.match(old.title, /It said: 5-hour session 42%, Week \(all models\) 31%\./);
  assert.match(old.title, /Claude Code stopped \(exit 1\)/);
});

test('a window whose reset time has passed shows "—" until the next reading (its old number is wrong now)', () => {
  const d = Usage.parse(answer([lim('session', 97, NOW - 60e3), lim('weekly_all', 31, NOW + 23 * 3600e3)]));
  const v = Usage.view(ok(d, 10 * 60e3), NOW);
  assert.strictEqual(Usage.barText(v), '5h — | Week 31% · 13:00');
  assert.strictEqual(v.items[0].level, 'none');
  assert.strictEqual(v.level, 'ok'); // the passed 97 % does not paint the bar red
  assert.match(v.rows[0].reset, /^reset today 13:59; waiting for the next reading$/);
  // main reads again just after the next reset still ahead
  assert.strictEqual(Usage.nextReset(d, NOW), NOW + 23 * 3600e3);
  assert.strictEqual(Usage.nextReset(null, NOW), null);
});

// ---------------------------------------------------------------- src/usage-read.js with a fake claude process
function fakeClaude(script) {
  const calls = [];
  const spawnFn = (file, args, opts) => {
    const p = new EventEmitter();
    p.stdin = new PassThrough(); p.stdout = new PassThrough(); p.stderr = new PassThrough();
    p.killed = false; p.kill = () => { p.killed = true; };
    let input = '';
    p.stdin.on('data', (d) => { input += d; const line = input.split('\n')[0]; if (input.includes('\n')) script(p, JSON.parse(line)); });
    calls.push({ file, args, opts, p });
    return p;
  };
  return { spawnFn, calls };
}

test('reader: sends get_usage with skip_behaviors and takes the matching control_response', async () => {
  const { spawnFn, calls } = fakeClaude((p, req) => {
    assert.strictEqual(req.type, 'control_request');
    assert.deepStrictEqual(req.request, { subtype: 'get_usage', skip_behaviors: true });
    p.stdout.write('{"type":"system","subtype":"init"}\nnot json\n');
    p.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'other', response: {} } }) + '\n');
    const mine = JSON.stringify({ ...fixture, response: { ...fixture.response, request_id: req.request_id } });
    p.stdout.write(mine.slice(0, 50)); setTimeout(() => p.stdout.write(mine.slice(50) + '\n'), 5); // split across chunks
  });
  const got = await readUsage({ file: 'claude.exe', pre: ['x.js'], cwd: 'C:/probe', env: { A: '1' }, spawnFn });
  assert.strictEqual(got.subscription_type, 'max');
  assert.deepStrictEqual(calls[0].args, ['x.js', ...ARGS]);
  assert.ok(ARGS.includes('--no-session-persistence') && ARGS.includes('--strict-mcp-config'));
  assert.deepStrictEqual([calls[0].opts.cwd, calls[0].opts.windowsHide], ['C:/probe', true]);
});

test('reader: an error answer, an early exit and a timeout reject with a short reason, never a token', async () => {
  const errOut = fakeClaude((p, req) => p.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: req.request_id, error: 'OAuth token sk-ant-oat01-ABCDEFGHIJKLMNOP expired' } }) + '\n'));
  await assert.rejects(readUsage({ file: 'c', spawnFn: errOut.spawnFn }), (e) => /expired/.test(e.message) && !/ABCDEFGHIJ/.test(e.message));
  const quits = fakeClaude((p) => { p.stderr.write('boom\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz0123\n'); p.emit('exit', 1); });
  await assert.rejects(readUsage({ file: 'c', spawnFn: quits.spawnFn }), (e) => /exit 1/.test(e.message) && /\[hidden\]/.test(e.message) && !/abcdefghijklmn/.test(e.message));
  const silent = fakeClaude(() => {});
  await assert.rejects(readUsage({ file: 'c', spawnFn: silent.spawnFn, timeoutMs: 50 }), /did not answer within/);
  await assert.rejects(readUsage({ file: null }), /not found/);
  assert.strictEqual(answerIn('{"type":"control_response"}', 'x'), null);
  assert.strictEqual(hide('a\u0000b'), 'a b');
});
