// What the Team Lead is told about a worker's board card (main.js sends it). Two notes, each once:
// - the worker stopped with its card on done, needs_input or blocked (stopNote, at the end of its turn);
// - its card asks the manager for something while the status is another one (needsNote, as soon as the card says so):
//   the manager sees it in the to-do list, and the lead would not hear of it otherwise.
// What was told is kept on the tab (lastReported, toldNeeds), so it also holds across a restart and a reopen.
// src/note-hold.js decides when: not while messages for the worker still wait.
const { isReady } = require('./ready');
const STOPPED = { done: 'has finished', needs_input: 'needs input', blocked: 'is blocked' };
const TOLD_MAX = 20;

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const NOTHING = /^(?:-+|n\/a|no|none|nothing(?: (?:for now|right now|yet))?)[.!]?$/i;

// the Assistant works for the manager directly, also when the lead opened it
const reports = (tab) => !!tab && tab.role !== 'lead' && tab.role !== 'assistant' && !!tab.assignedBy;

const asksManager = (card) => { const t = squash(card && card.needs); return !!t && !NOTHING.test(t); };
const wasTold = (tab, text) => { const k = squash(text).toLowerCase(); return !!k && Array.isArray(tab.toldNeeds) && tab.toldNeeds.includes(k); };
// true the first time for a text
function told(tab, text) {
  const k = squash(text).toLowerCase(), list = Array.isArray(tab.toldNeeds) ? tab.toldNeeds : [];
  if (!k || list.includes(k)) return false;
  tab.toldNeeds = [k, ...list].slice(0, TOLD_MAX);
  return true;
}

function needsNote(tab, card, run) {
  if (!reports(tab) || !card || STOPPED[card.status]) return null; // those are told by stopNote, with the same text
  const text = squash(card.needs);
  if (!asksManager(card) || !told(tab, text)) return null;
  return `[Claude HQ, automatic] Worker "${tab.name}" (${run}) asks the manager: ${text}${/[.!?]$/.test(text) ? '' : '.'} Its card still says ${card.status}: ${card.headline}. The manager sees this in their to-do list; step in only if you can answer or help.`;
}

function stopNote(tab, card, run) {
  if (!reports(tab) || !card || !STOPPED[card.status]) return null;
  const key = card.status + '|' + card.updatedAt;
  if (tab.lastReported === key) return null;
  tab.lastReported = key;
  told(tab, card.needs); // a later "working" card that keeps the text says nothing new
  if (isReady(card)) return `[Claude HQ, automatic] Worker "${tab.name}" (${run}) says its work is ready for review: ${card.headline} | With the manager's yes: ${card.ready.yes}${card.ready.links.length ? ' | ' + card.ready.links.map((l) => l.url).join(' ') : ''} This is a request, not an approval: nothing goes live before the manager says yes. Check it against the brief first (read_session if needed); if it is not ready, send the worker back to it.`;
  return `[Claude HQ, automatic] Worker "${tab.name}" (${run}) ${STOPPED[card.status]}: ${card.headline}${card.needs ? ' | Needs: ' + card.needs : ''}.${card.status === 'done' ? ' Check it against the brief (read_session if needed), propose a lesson for any real gap, and check running_list if it changed anything that keeps running.' : ''}${card.status === 'done' && tab.closeWhenDone ? ' Claude HQ closes it by itself in a moment, as you asked: don\'t close it yourself (read_session reads it afterwards too).' : ''} If this finishes the manager's request, report briefly.`;
}

module.exports = { reports, needsNote, stopNote, asksManager, wasTold, STOPPED };
