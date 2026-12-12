// The Assistant (since 0.13.1): one session that works for the manager directly, not for the Team Lead. The manager
// sets it from a tab's menu. Its card is pinned under the Team Lead's, it may add lines to the manager's open note
// (marked AS), no automatic note about it goes to the Team Lead, and the Team Lead cannot close it. tab.role:
// 'lead' | 'assistant' | 'worker' (kept in state.json).

// make a tab the Assistant, or a plain session again; one Assistant at a time. null: nothing to do
function setAssistant(state, id, on) {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab || tab.role === 'lead' || (tab.role === 'assistant') === !!on) return null;
  const was = state.tabs.find((t) => t.role === 'assistant');
  if (was) was.role = 'worker';
  if (on) { tab.role = 'assistant'; tab.assignedBy = null; }
  return { now: on ? tab.name : null, before: was ? was.name : null };
}

// Once: the session the Team Lead opened as the manager's assistant before this role existed. Any other HQ (a dev
// instance, another PC) has no tab with this id, and once done it never comes back after "Stop being the Assistant".
const FIRST_ASSISTANT = '375ef9d5';
function migrate(state) {
  if (state.assistantMigrated || !(state.tabs || []).some((t) => t && t.id === FIRST_ASSISTANT)) return null;
  state.assistantMigrated = true;
  const r = setAssistant(state, FIRST_ASSISTANT, true);
  return r ? r.now : null;
}

// who may add lines to the manager's open note (notes_append), and the chip each line gets; null: not allowed
function noteMark(tab) { return { lead: 'TL', assistant: 'AS' }[tab.role] || null; }

module.exports = { setAssistant, migrate, noteMark, FIRST_ASSISTANT };
