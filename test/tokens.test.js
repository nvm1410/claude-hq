// Tests for the 0.11.0 token savings: lessons in prompts, read_session's transcript summary, context size and the
// one-line running_list. Made-up data in temp folders. Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLessons } = require('../src/lessons');
const { createRunning } = require('../src/running');
const prompts = require('../src/prompts');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const PROJ = path.resolve(os.tmpdir(), 'proj-tok');

test('prompt lessons: project ones first under one heading, then all sessions, a category line each, newest first, no small cap', () => {
  const L = createLessons(tmp('hq-tok-'));
  const ids = [];
  for (let i = 0; i < 40; i++) {
    const l = L.propose({ title: 'T' + i, text: `Rule number ${i} ${'x'.repeat(120)}.`, scope: i % 4 ? 'all' : 'project', folder: i % 4 ? null : PROJ, source: 'self-review', approved: true }).lesson;
    l.decidedAt = 1000 + i; // made-up approval times: a higher number is newer
    ids.push(l);
  }
  const text = L.promptText({ role: 'worker', cwd: path.join(PROJ, 'sub') });
  const lines = text.split('\n');
  assert.strictEqual(lines[0], `For project ${PROJ}:`);
  assert.strictEqual(lines.filter((s) => s.startsWith('For project')).length, 1); // one heading per folder
  const allAt = lines.indexOf('For all sessions:');
  assert.ok(allAt > 1);
  assert.strictEqual(lines[1], 'Testing:'); // a category line (here the guess for "Rule ...") under each scope heading
  assert.strictEqual(lines[allAt + 1], 'Testing:');
  assert.match(lines[2], /Rule number 36 /); // newest project lesson first
  assert.match(lines[allAt + 2], /Rule number 39 /); // newest all-sessions lesson first
  assert.strictEqual(lines.filter((s) => s.startsWith('- ')).length, 40); // > 4,000 characters, nothing cut
  assert.ok(text.length > 4000);
  assert.doesNotMatch(text, /only project|all sessions\)/); // no scope on every line
  // lessons_read uses the same grouping, with ids
  assert.match(L.readText({ role: 'worker', cwd: PROJ }), /For project .*\nTesting:\n- \[L[0-9a-f]+\] Rule number 36/);
});

test('the brief is the task only; the worker system prompt has the lessons, rules and the tool-output line', () => {
  const tab = { role: 'worker', name: 'W', cwd: PROJ, initialTask: 'Do the thing.' };
  const b = prompts.brief(tab);
  assert.match(b, /Do the thing\./);
  assert.doesNotMatch(b, /Running register|Keys section|Playbook/);
  const sys = prompts.system(tab, { roots: [os.tmpdir()] }, '- a lesson');
  assert.match(sys, /Keep tool output small/);
  assert.match(sys, /Keys section/);
  assert.match(sys, /as of when this conversation began/);
  assert.match(sys, /call hq lessons_read at the start of each later task/);
  assert.doesNotMatch(sys, /no need to call lessons_read/);
  const lead = prompts.system({ role: 'lead', name: 'Team Lead', cwd: os.tmpdir() }, { roots: [os.tmpdir()] }, '');
  assert.match(lead, /Sonnet at medium effort/);
  assert.doesNotMatch(lead, /appends the approved Playbook lessons/);
});

function writeTranscript(dir, id, entries) {
  const p = path.join(dir, id + '.jsonl');
  fs.writeFileSync(p, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return p;
}

test('read_session summary: brief hidden unless asked, long replies clipped keeping the end', () => {
  const transcripts = require('../src/transcripts');
  const dir = tmp('hq-tr-');
  const long = 'START ' + 'y'.repeat(5000) + ' THE END';
  const p = writeTranscript(dir, 'abc', [
    { type: 'user', message: { content: '[Task from the Team Lead in Claude HQ, for your session "W"]\n\nSecret plan.' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: long }] } },
    { type: 'user', message: { content: 'thanks' } },
  ]);
  const out = transcripts.read('abc', p, 10, { clip: 1500 });
  assert.doesNotMatch(out, /Secret plan/);
  assert.match(out, /include_brief/);
  assert.match(out, /START/);
  assert.match(out, /THE END/);
  assert.ok(out.length < 2000, 'clipped: ' + out.length);
  assert.match(transcripts.read('abc', p, 10, { clip: 1500, brief: true }), /Secret plan/);
});

test('context size: the last main-thread usage, ignoring subagents', () => {
  const transcripts = require('../src/transcripts');
  const dir = tmp('hq-tr-');
  const u = (i, cw, cr, o) => ({ input_tokens: i, cache_creation_input_tokens: cw, cache_read_input_tokens: cr, output_tokens: o });
  const p = writeTranscript(dir, 'ctx', [
    { type: 'assistant', message: { id: 'a', usage: u(2, 1000, 50000, 300) } },
    { type: 'assistant', message: { id: 'b', usage: u(2, 2000, 60000, 500) } },
    { type: 'assistant', isSidechain: true, message: { id: 'c', usage: u(1, 1, 1, 1) } },
    { type: 'user', message: { content: 'ok' } },
  ]);
  assert.strictEqual(transcripts.lastContext('ctx', p), 62502);
  // a step with an advisor call: the top level sums all passes; the context is the last main-model pass
  const q = writeTranscript(dir, 'adv', [
    { type: 'assistant', message: { id: 'd', usage: { ...u(4, 18044, 92806, 39), iterations: [
      { type: 'message', ...u(2, 17786, 37510, 26) }, { type: 'advisor_message', ...u(56881, 0, 0, 501) }, { type: 'message', ...u(2, 258, 55296, 13) }] } } },
  ]);
  assert.strictEqual(transcripts.lastContext('adv', q), 2 + 258 + 55296 + 13);
  assert.strictEqual(transcripts.lastContext('none-such-id', path.join(dir, 'missing.jsonl')), null);
});

test('running_list: one line per piece by default, details for an id or detail: true', () => {
  const R = createRunning(tmp('hq-run-'));
  const a = R.upsert({ name: 'Alpha job', kind: 'cron', status: 'running', reason: 'set up', schedule: 'daily 01:30 UTC', where: 'host-a', check: 'look at log', stop: 'crontab -e' }, 'test', { requireReason: true, defaultProject: PROJ }).piece;
  R.upsert({ name: 'Beta bot', kind: 'bot', status: 'paused', reason: 'paused', where: 'host-b' }, 'test', { requireReason: true, defaultProject: PROJ });
  const short = R.listText({});
  assert.match(short, /- \[\w+\] Alpha job — running — daily 01:30 UTC \(proj-tok\)/);
  assert.doesNotMatch(short, /crontab|look at log/);
  assert.match(R.listText({ id: a.id }), /stop: crontab -e/);
  assert.match(R.listText({ detail: true }), /check: look at log/);
  assert.match(R.listText({ id: 'nope' }), /No running piece/);
});
