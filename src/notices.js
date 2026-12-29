// Which Windows notifications a session causes. The manager wants few of them: a worker that finished, needs input or is
// blocked makes none (the Team Lead gets a note, the board and the to-do list show it). A question only the manager can
// answer (a permission, trust this folder) makes one for any session, and only one while it stays on the screen.
const crypto = require('crypto');
const { readPrompt } = require('./prompt-watch');
const { inputText } = require('./inputbox');

// the sessions that work for the manager directly: theirs still say "finished" and "needs you"
const forManager = (tab) => tab.role === 'lead' || tab.role === 'assistant';

// what a PermissionRequest asks about, short; '' for anything that does not say it
const askKey = (ev) => (ev && ev.tool_name ? crypto.createHash('sha1').update(JSON.stringify([ev.tool_name, ev.tool_input])).digest('hex') : '');

// The session needs an approval: is a notification due? r.asked = the question the manager was notified about.
function due(r, key = '', now = Date.now()) {
  if (r.asked && (!key || (key === r.asked.key && !r.asked.answered))) return false;
  r.asked = { key, text: '', gone: 0 };
  r.noticedAt = now;
  return true;
}
// That question has its answer: the manager pressed a key that answers, or its step ran (ev, its result). The same one asked
// again right after it is a new one; look() below needs up to 4 s to see that the first is gone.
function answered(r, ev = null) {
  if (r.asked && (!ev || (r.asked.key && askKey(ev) === r.asked.key))) r.asked.answered = true;
}
// A question found on the screen, which no hook told about (Claude Code's first run): due too, but not while the manager is
// at work in that tab, going from one step of a question to the next. So it is asked at every look (2 s): the second question
// of a start, left open, is due a minute after their last key. One that has stood there since an earlier look (fresh: false)
// only when they typed after the last notification: a question whose text changes by itself must not make one each time.
const AT_WORK_MS = 60_000;
function seen(r, { fresh = true, now = Date.now() } = {}) {
  const typed = r.lastManagerInput || 0;
  return now - typed > AT_WORK_MS && (fresh || typed > (r.noticedAt || 0)) && due(r, '', now);
}
// Every 2 s: is that question still on the screen? Read there and not from the hooks: a helper agent's step sends one
// while the question stays open. Gone on two looks in a row, or another question in its place: the next one is new.
function look(r, snap) {
  const a = r.asked;
  if (!a || !snap) return;
  const p = readPrompt(snap.rows);
  if (p) {
    a.gone = 0;
    const text = p.text.replace(/\s+/g, ''); // another window width breaks the lines elsewhere
    if (!a.text) a.text = text; else if (a.text !== text) r.asked = null;
  } else if (inputText(snap) === null && r.live === 'needs_approval') a.gone = 0; // something HQ can't read as a list of answers
  else if (++a.gone >= 2) r.asked = null;
}

module.exports = { forManager, askKey, due, answered, seen, look };
