// What a conversation holds of the Playbook already, so lessons_read does not give the same text twice (since 0.23.0).
// Kept on the tab: tab.lessonsHad = { sid, prompt: { lesson id: mark }, read: { lesson id: mark } } (mark: src/lessons.js).
// - prompt: the lessons in full in its system prompt. A resumed conversation keeps the prompt it began with, so this is
//   written when a conversation begins and never when one is resumed.
// - read: given in full by lessons_read since. A compacted conversation loses those texts (never its system prompt).
// Whenever HQ is not sure (a conversation from before 0.23.0, after /clear, a helper agent), nothing counts as held and
// lessons_read gives every lesson: a lesson read twice costs little, one that is lost can cost a lot.
const had = (tab) => (tab.lessonsHad && tab.lessonsHad.sid === tab.sessionId ? tab.lessonsHad : null);
function begins(tab, held) { tab.lessonsHad = { sid: tab.sessionId, prompt: held, read: {} }; }
function wasRead(tab, lessons, mark) {
  if (!had(tab)) tab.lessonsHad = { sid: tab.sessionId, prompt: {}, read: {} };
  for (const l of lessons) tab.lessonsHad.read[l.id] = mark(l);
}
// every hook of the session. r.lessonsAgent: the lessons_read call on its way comes from a helper agent, which has
// neither the session's system prompt nor its conversation
function hook(tab, r, ev) {
  if (ev.hook_event_name === 'PreToolUse' && /lessons_read$/.test(ev.tool_name || '')) r.lessonsAgent = !!ev.agent_id;
  if (ev.hook_event_name === 'SessionStart' && ev.source === 'compact' && had(tab)) tab.lessonsHad.read = {};
}

module.exports = { had, begins, wasRead, hook };
