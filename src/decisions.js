// What was decided (since 0.24.0), for the project pages: each question a card asked, once it is off the card, and what
// the manager ticked or removed. Two kinds, never mixed up:
//   - the manager's own clicks (kind ticked, removed): recorded by HQ at the click;
//   - a question (kind question): HQ keeps its text and the date. The answer is what the SESSION wrote about it afterwards
//     (board_update manager_answer): its words, shown as its words, never as the manager's.
// Stored in <data folder>/decisions.json; a version before 0.24.0 never reads it. Nothing here approves anything.
const path = require('path');
const { atomicWrite, loadJson } = require('./fsutil');
const { cleanLine } = require('./safe-text');

const CAP = 500, LATE_MS = 24 * 3600_000; // an answer written this long after the question left still belongs to it
const line = (s, n = 300) => { const t = cleanLine(String(s || '')).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const words = (s) => new Set(String(s || '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
// the same question in other words: at least half of the shorter one's words are in both
function reworded(a, b) {
  const x = words(a), y = words(b), n = Math.min(x.size, y.size);
  return n > 0 && [...x].filter((w) => y.has(w)).length >= n / 2;
}

function createDecisions(dataDir, { log = () => {}, now = Date.now } = {}) {
  const FILE = path.join(dataDir, 'decisions.json');
  let data = { version: 1, next: 1, items: [] };
  const got = loadJson(FILE, { log, isValid: (o) => !!o && Array.isArray(o.items) });
  const locked = got.status === 'unreadable' || (got.status === 'damaged' && !got.bad);
  if (got.status === 'ok') data = { ...data, ...got.data };
  const save = () => { if (!locked) atomicWrite(FILE, JSON.stringify(data, null, 1)); };
  // where: { who: { id, name } or null, folders: [main folders of the session], project: the name a to-do carries }
  function add(kind, text, ref, where) {
    const x = { id: 'D' + data.next++, kind, text: line(text), ref, at: now(), who: null, folders: [], project: '', ...where };
    data.items = [x, ...data.items].slice(0, CAP); save();
    return x;
  }
  // a question left the card of the session `ref`
  const left = (text, ref, where, answer) => { const x = add('question', text, ref, where); if (line(answer)) { x.answer = line(answer); save(); } return x; };
  // the session writes down what the answer was: for its latest question without one. The question, or null
  function answer(ref, text) {
    const x = line(text) && data.items.find((i) => i.kind === 'question' && i.ref === ref && now() - i.at < LATE_MS);
    if (!x || x.answer) return null;
    x.answer = line(text); save();
    return x;
  }
  // the manager took the click back (Undo): it was no decision
  function undo(kind, ref) { const i = data.items.findIndex((x) => x.kind === kind && x.ref === ref); if (i >= 0) { data.items.splice(i, 1); save(); } }
  return { left, answer, undo, click: add, list: () => data.items };
}

module.exports = { createDecisions, reworded };
