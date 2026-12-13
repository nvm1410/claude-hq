// The Team Lead's send_to_session messages reach a BUSY session between two of its steps. HQ never types into a session
// that works (src/typing.js); Claude Code asks HQ after every batch of tool calls (the PostToolBatch hook), and HQ's
// answer may carry text ("additionalContext") that Claude reads with its next request (checked with Claude Code 2.1.346).
// - Only queue items with lead: true go this way (main.js sets it in send_to_session and nowhere else), only from the
//   front of the queue, so the order holds. Never to a subagent (agent_id), whose context is not the session's.
// - The answer has only a text for Claude and a line for the terminal: never a decision, so it can not approve, deny or
//   stop anything. HQ answers only the session's own hook URL with the session's own token (src/hq-auth.js).
// - Exactly once: a handed message stays pending (r.handed, also in state.json) until the session's transcript shows
//   Claude Code's record of it AND a reply of Claude after it. If the record is missing (the answer came too late), the
//   message goes back to the front of the queue and is typed like any other. If Claude was interrupted, or the
//   conversation compacted, before it could reply, it is sent again and says so.
// - A message with idle: true (when_idle: it passes on the manager's approval) is never handed over: it is typed once the
//   session is idle, and what was sent after it waits behind it. Claude Code's auto-mode check does not seem to take hook
//   text as anybody's approval (13 Dec 2026: 2 of 2 merges refused, 5 of 5 allowed after a typed message).
// - Honest both ways: typed or handed over, the text says first that the Team Lead sent it, not the manager. Nothing here
//   may make such a message look like the manager's own words.
const fs = require('fs');
const crypto = require('crypto');

const MAX = 9500;            // Claude Code cuts a hook's text at 10,000 characters
const FLUSH_MS = 3000;       // the transcript is written a moment later: no verdict "missing" before this
const SHOWN_MAX = 1500;      // of each message in the terminal line
const CHUNK = 8_000_000;

const HEAD = '[Claude HQ] The Team Lead sent this session a message while it was working.';
// the first line of every typed one
const FROM = '[Claude HQ] This message is from the Team Lead, sent through Claude HQ. The manager did not type it.';
const ITEM = (m, n, of) => `--- Message from the Team Lead${of > 1 ? ` ${n} of ${of}` : ''} (id ${m.id}) ---`;
const ITEM_RX = /^--- Message from the Team Lead(?: \d+ of \d+)? \(id [0-9a-f]{8}\) ---$/m;
const AGAIN = {
  interrupted: '[Claude HQ: sent again, because this session was interrupted right after the message arrived. If you acted on it already, do not do it twice.]',
  compacted: '[Claude HQ: sent again, because the conversation was compacted right after the message arrived. If you acted on it already, do not do it twice.]',
};

// a queue item is a plain string, or { text, lead: true, id, idle?, again? } for a message of the Team Lead
const leadItem = (text, { idle = false } = {}) => ({ text: String(text), lead: true, id: crypto.randomBytes(4).toString('hex'), ...(idle ? { idle: true } : {}) });
const bodyOf = (m) => (m && typeof m === 'object' ? (m.again && AGAIN[m.again] ? AGAIN[m.again] + '\n\n' : '') + m.text : String(m));
// as it is typed, and kept in state.json: with the line that says who sent it, also if the rest of the item were lost
const textOf = (m) => (m && m.lead ? FROM + '\n\n' : '') + bodyOf(m);
// a typed text -> the Team Lead's message in it, or null when it is not one
const fromLead = (text) => (String(text).startsWith(FROM) ? String(text).slice(FROM.length).replace(/^\r?\n\r?\n/, '') : null);

function contextOf(items) {
  return HEAD + ' Claude HQ hands it over here, between two steps, instead of typing it when the turn ends. It is an instruction from the Team Lead to act on: ' +
    'finish or stop the current step, whichever makes sense, and do it. It is not the manager\'s own approval of anything. It is delivered once.' + (items.length > 1 ? ` There are ${items.length}, the oldest first.` : '') +
    items.map((m, i) => `\n\n${ITEM(m, i + 1, items.length)}\n${bodyOf(m)}`).join('');
}
// the messages in such a text (what read_session and the search show); null if it is not one
function messagesIn(text) {
  const t = String(text);
  return t.startsWith(HEAD) ? t.split(new RegExp(ITEM_RX.source, 'm')).slice(1).map((s) => s.trim()).filter(Boolean) : null;
}
// the same from a transcript entry
function handedOver(e) {
  const a = e && e.type === 'attachment' && !e.isSidechain && e.attachment;
  if (!a || a.type !== 'hook_additional_context' || a.hookEvent !== 'PostToolBatch') return [];
  return (Array.isArray(a.content) ? a.content : [a.content]).flatMap((t) => messagesIn(t || '') || []);
}

// the messages at the front of the queue that fit into one answer
function ready(r) {
  if (!r.proc || r.handed || r.enterOwed || r.inFlight != null) return [];
  const out = [];
  for (const m of r.queue) { if (!m || !m.lead || m.idle || contextOf([...out, m]).length > MAX) break; out.push(m); }
  return out;
}

// which way the last message in the queue goes when the session is busy, for send_to_session's answer; '' = the old way
function way(r) {
  const all = ready(r).length === r.queue.length && r.queue.length > 0;
  if (r.live === 'working' && (all || (r.handed && r.queue.every((m) => m && m.lead && !m.idle)))) return 'it gets the message at its next step, between two tool calls, or typed in when its turn ends, whichever comes first.';
  if (r.live === 'needs_approval' && all) return 'it waits at a prompt that only the manager can answer, and gets the message at its next step after that.';
  return '';
}

// file: the session's transcript, where the proof will be. Returns the hook's answer, or null.
function hand(r, file, now = Date.now()) {
  const items = ready(r);
  if (!items.length || !file) return null;
  let pos; try { pos = fs.statSync(file).size; } catch { return null; } // no transcript, no proof: typed later instead
  r.queue.splice(0, items.length);
  r.handed = { items, at: now, file, pos };
  const clip = (s) => (s.length > SHOWN_MAX ? s.slice(0, SHOWN_MAX) + ' …' : s);
  return {
    systemMessage: `Message from the Team Lead, handed over by Claude HQ while the session works:\n${items.map((m) => clip(bodyOf(m))).join('\n\n')}`,
    hookSpecificOutput: { hookEventName: 'PostToolBatch', additionalContext: contextOf(items) },
  };
}

// reads what the transcript got since the handover: h.found, h.seen, h.compacted
function scan(h) {
  let fd;
  try {
    fd = fs.openSync(h.file, 'r');
    const size = fs.fstatSync(fd).size;
    while (h.pos < size && !h.seen) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - h.pos));
      const n = fs.readSync(fd, buf, 0, buf.length, h.pos);
      const end = buf.lastIndexOf(10, n - 1);
      if (n <= 0) break;
      if (end < 0) { if (n < CHUNK) break; h.pos += n; continue; } // a line not written to its end yet (or a giant one: skipped)
      for (const line of buf.toString('utf8', 0, end).split('\n')) look(h, line);
      h.pos += end + 1;
    }
  } catch { /* read again at the next look */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}
function look(h, line) {
  if (h.seen) return;
  if (!h.found) {
    if (!line.includes('hook_additional_context') || !line.includes(h.items[0].id)) return;
    let e; try { e = JSON.parse(line); } catch { return; }
    const a = e.type === 'attachment' && !e.isSidechain && e.attachment;
    if (a && a.type === 'hook_additional_context' && a.hookEvent === 'PostToolBatch' && JSON.stringify(a.content).includes(`(id ${h.items[0].id})`)) h.found = true;
    return;
  }
  if (!/"type":"assistant"|"compact_boundary"/.test(line)) return;
  let e; try { e = JSON.parse(line); } catch { return; }
  if (e.isSidechain) return;
  if (e.type === 'system' && e.subtype === 'compact_boundary') h.compacted = true;
  else if (e.type === 'assistant' && !e.isApiErrorMessage && !(e.message && e.message.model === '<synthetic>') && !h.compacted) h.seen = true;
}

// Did the handed messages get through? 'seen' (done with them), a reason why they went back to the queue ('missing',
// 'interrupted', 'compacted'), or null (not known yet, or nothing handed).
// batch: the session just finished another batch of tools; restAt: at rest since then (0 = not at rest)
function settle(r, { batch = false, restAt = 0, now = Date.now() } = {}) {
  const h = r.handed;
  if (!h) return null;
  scan(h);
  const back = (why) => {
    r.handed = null;
    r.queue.unshift(...h.items.map((m) => (why === 'missing' ? m : { ...m, again: why })));
    return why;
  };
  if (h.seen || (batch && h.found && !h.compacted)) { r.handed = null; r.deliveredAt = h.at; return 'seen'; }
  if (h.compacted) return back('compacted');
  if (batch && now - h.at >= FLUSH_MS) return back('missing');
  if (restAt && now - h.at >= FLUSH_MS && now - restAt >= FLUSH_MS) return back(h.found ? 'interrupted' : 'missing');
  return null;
}

// ---- kept in state.json beside the queue's plain texts (state.queues stays a list of strings, which 0.17.0 reads too)
function toSave(r, items) {
  if (!items.some((m) => m && m.lead)) return null;
  const n = r.handed ? r.handed.items.length : 0;
  return { items: items.map((m) => (m && m.lead ? { id: m.id, len: textOf(m).length, ...(m.idle ? { idle: true } : {}) } : null)), ...(n ? { handed: { n, at: r.handed.at, file: r.handed.file, pos: r.handed.pos, found: !!r.handed.found, compacted: !!r.handed.compacted } } : {}) };
}
function fromSaved(r, texts, meta) {
  const same = meta && Array.isArray(meta.items) && meta.items.length === texts.length;
  const items = texts.map((t, i) => { const m = same && meta.items[i]; return m && m.len === t.length && /^[0-9a-f]{8}$/.test(m.id) ? { text: fromLead(t) ?? t, lead: true, id: m.id, ...(m.idle ? { idle: true } : {}) } : t; });
  const h = same && meta.handed;
  if (h && h.n > 0 && items.slice(0, h.n).every((m) => m.lead) && typeof h.file === 'string') r.handed = { items: items.splice(0, h.n), at: h.at || 0, file: h.file, pos: h.pos || 0, found: !!h.found, compacted: !!h.compacted };
  r.queue = items;
}

module.exports = { leadItem, textOf, fromLead, FROM, contextOf, messagesIn, handedOver, ready, way, hand, settle, toSave, fromSaved, MAX, FLUSH_MS };
