// Tests for src/roles.js (the Assistant). Run from the repo folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const R = require('../src/roles');
const prompts = require('../src/prompts');

const st = () => ({ tabs: [{ id: 'a1', name: 'Lead', role: 'lead' }, { id: 'b2', name: 'B', role: 'worker', assignedBy: 'a1' }, { id: R.FIRST_ASSISTANT, name: 'Assistant', role: 'worker', assignedBy: 'a1' }] });

test('one Assistant at a time; it no longer reports to the Team Lead; the lead never becomes it', () => {
  const s = st();
  assert.deepStrictEqual(R.setAssistant(s, 'b2', true), { now: 'B', before: null });
  assert.strictEqual(s.tabs[1].assignedBy, null);
  assert.deepStrictEqual(R.setAssistant(s, R.FIRST_ASSISTANT, true), { now: 'Assistant', before: 'B' });
  assert.deepStrictEqual(s.tabs.map((t) => t.role), ['lead', 'worker', 'assistant']);
  assert.strictEqual(R.setAssistant(s, 'a1', true), null);
  assert.strictEqual(R.setAssistant(s, 'b2', false), null); // was not it: the real one stays
  assert.deepStrictEqual(R.setAssistant(s, R.FIRST_ASSISTANT, false), { now: null, before: 'Assistant' });
  assert.ok(!s.tabs.some((t) => t.role === 'assistant'));
});

test('the first Assistant is marked once, and not again after the manager undid it', () => {
  const s = st();
  assert.strictEqual(R.migrate(s), 'Assistant');
  R.setAssistant(s, R.FIRST_ASSISTANT, false);
  assert.strictEqual(R.migrate(s), null);
  assert.ok(!s.tabs.some((t) => t.role === 'assistant'));
  const other = { tabs: [{ id: 'a1', role: 'lead' }] }; // a dev instance or another PC: untouched
  assert.strictEqual(R.migrate(other), null);
  assert.ok(!('assistantMigrated' in other));
});

test('only the Team Lead and the Assistant may add to a note, each with its own mark and instructions', () => {
  assert.deepStrictEqual(['lead', 'assistant', 'worker'].map((role) => R.noteMark({ role })), ['TL', 'AS', null]);
  const a = prompts.system({ role: 'assistant' }, { roots: [] });
  assert.match(a, /personal ASSISTANT/); assert.match(a, /notes_append, which adds lines \(marked AS\)/);
  assert.doesNotMatch(prompts.system({ role: 'worker' }, { roots: [] }), /notes_append|ASSISTANT/);
  assert.match(prompts.mcpInstructions({ role: 'assistant' }), /notes_append/);
  assert.doesNotMatch(prompts.mcpInstructions({ role: 'worker' }), /notes_append/);
});

// Claude Code keeps these names for itself, "in any spelling": SendMessage to "Team Lead" reaches nobody
const reserved = (name) => ['main', 'teamlead', 'user', 'system'].includes(name.toLowerCase().replace(/[^a-z]/g, ''));

test('the lead is started under a name SendMessage can reach, also when its conversation is resumed', () => {
  const lead = { role: 'lead', name: 'Team Lead', sessionId: 's1' };
  assert.ok(!reserved(R.LEAD_SESSION_NAME), R.LEAD_SESSION_NAME);
  assert.deepStrictEqual(R.sessionArgs(lead, false), ['--session-id', 's1', '--name', R.LEAD_SESSION_NAME]);
  assert.deepStrictEqual(R.sessionArgs(lead, true), ['--resume', 's1', '--name', R.LEAD_SESSION_NAME]);
  const worker = { role: 'worker', name: 'Bakery website', sessionId: 's2' };
  assert.deepStrictEqual(R.sessionArgs(worker, false), ['--session-id', 's2', '--name', 'Bakery website']);
  assert.deepStrictEqual(R.sessionArgs(worker, true), ['--resume', 's2']);
});

test('workers and the Assistant are told that name; the lead is not told to write to itself', () => {
  const line = `To write to the Team Lead with SendMessage, use the name "${R.LEAD_SESSION_NAME}"`;
  for (const role of ['worker', 'assistant']) assert.ok(prompts.system({ role }, { roots: [] }).includes(line), role);
  assert.ok(!prompts.system({ role: 'lead' }, { roots: [] }).includes(line));
});
