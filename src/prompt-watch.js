// Sessions that wait at a Claude Code prompt only the manager can answer (trust this folder, a permission, a question),
// with the prompt's text as read from the session's own screen (src/screen.js). Read only: HQ shows it and leads the
// manager there; it never answers, pre-accepts or skips a prompt, and nothing here writes to a session.
const { inputText } = require('./inputbox');

const RULE = /^\s*[╭┌]?[─━▔═]{10,}/;         // the line above a dialog
const FIRST = /^\s*[│┃]?\s*[❯>]?\s*1\.\s+\S/; // its first numbered answer
const OPTION = /^\s*[│┃]?\s*[❯>]?\s*(\d{1,2})\.\s+(\S.*?)\s*[│┃]?\s*$/;
const PICKED = /^(\s*[│┃]?\s*)[❯>]\s+\S/;     // the answer the arrow is on, in a list without numbers (trust this folder)
const CONFIRM = /\benter to (?:confirm|select|continue)\b/i;
const TEXT_MAX = 700;

// an answer list without numbers: the arrow's row and the rows right above and below it that start in the same column,
// with "enter to confirm" under them. { first, last } or null
function plainList(rows) {
  const foot = rows.findLastIndex((l) => CONFIRM.test(l));
  let at = foot - 1;
  while (at >= 0 && !PICKED.test(rows[at])) at--;
  if (foot < 0 || at < 0) return null;
  const col = rows[at].match(PICKED)[1].length + 2, same = (l) => !!l && l.length > col && !l.slice(0, col).trim().replace(/[│┃]/g, '') && l[col] !== ' ';
  let first = at, last = at;
  while (first > 0 && same(rows[first - 1])) first--;
  while (last + 1 < foot && same(rows[last + 1])) last++;
  return { first, last };
}

// where the answers begin: { first, plain }, or null when no prompt with answers to choose from is on screen
function answers(rows) {
  let first = -1;
  rows.forEach((l, i) => { if (FIRST.test(l)) first = i; });
  if (first >= 0 && rows.some((l, i) => i >= first && /^\s*[│┃]?\s*[❯>]\s*\d{1,2}\.\s/.test(l))) return { first, plain: null };
  const plain = plainList(rows);
  return plain && { first: plain.first, plain };
}
// the answers' rows, up to the blank row or rule under the last one: what is typed into an answer shows there, a status
// line further down does not
function answerRows(rows) {
  const a = answers(rows);
  if (!a) return [];
  let end = a.plain ? a.plain.last : rows.findLastIndex((l) => OPTION.test(l));
  while (end + 1 < rows.length && rows[end + 1].trim() && !RULE.test(rows[end + 1])) end++;
  return rows.slice(a.first, end + 1);
}

// rows as drawn -> { text, options } or null when no prompt with answers to choose from is on screen
function readPrompt(rows) {
  const a = answers(rows);
  if (!a) return null;
  const { first, plain } = a;
  let top = first - 1;
  while (top >= 0 && !RULE.test(rows[top])) top--;
  const strip = (l) => l.replace(/^\s*[│┃]\s?/, '').replace(/\s*[│┃]\s*$/, '').trim();
  let text = rows.slice(top + 1, first).map(strip).filter((l) => l && !/^[╌┄─\-·]{5,}$/.test(l));
  if (top < 0) text = text.slice(-10); // a dialog taller than the screen: its last lines, with the question
  const ask = text[text.length - 1] || '';
  let body = text.join('\n').trim();
  if (body.length > TEXT_MAX) body = body.slice(0, TEXT_MAX - ask.length).trimEnd() + '\n…\n' + ask.slice(0, TEXT_MAX); // the question is at the end
  const options = plain ? rows.slice(plain.first, plain.last + 1).map((l) => strip(l).replace(/^[❯>]\s+/, '')) : [];
  if (!plain) for (let i = first; i < rows.length; i++) {
    const m = rows[i].match(OPTION);
    if (m) options.push(`${m[1]}. ${m[2]}`);
  }
  return { text: body, options: options.slice(0, 8) };
}

// A prompt answered in the Claude app (Remote Control): no key came through HQ, and a "No" sends no hook, so the session
// would stay "needs approval" for good. The input box back on two looks in a row says it (one look is not enough: the
// hook can come a moment before its prompt is drawn). Call it at every look; it only reads.
function answeredElsewhere(r, snap) {
  const back = !!r && !!r.proc && !!r.ready && r.live === 'needs_approval' && !!snap && inputText(snap) !== null;
  const twice = back && !!r.answeredSeen;
  if (r) r.answeredSeen = back;
  return twice;
}

// Does the session wait for the manager? r: its runtime record, snap: its screen now. null, or { text, options }.
// A hook says so for permissions (live "needs_approval"); some questions send none, and leave it "working" or
// "starting" with nothing printed for QUIET_MS. A menu the manager opened in an idle session is not one.
const QUIET_MS = 4000;
function waitingPrompt(r, snap, now = Date.now()) {
  if (!r || !r.proc || !snap) return null;
  if (inputText(snap) !== null) return null; // the input box is there: answered already
  const p = readPrompt(snap.rows);
  if (r.live === 'needs_approval') return p && (p.text || p.options.length) ? p : { text: snap.rows.map((l) => l.trim()).filter(Boolean).slice(-6).join('\n').slice(-TEXT_MAX), options: [] };
  if ((r.live === 'working' || r.live === 'starting') && p && now - (r.lastOut || 0) >= QUIET_MS) return p;
  return null;
}

// one line for the note to the Team Lead: quoted, because a prompt shows text from commands and files
function promptLine(p, max = 300) {
  const t = p.text.replace(/\s+/g, ' ').replace(/"/g, '\'').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

module.exports = { readPrompt, answerRows, waitingPrompt, answeredElsewhere, promptLine, QUIET_MS };
