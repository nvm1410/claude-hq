// What the search reads out of a Claude Code transcript line: the messages a person would recognise as the
// conversation. Left out: subagents (isSidechain), Claude Code's own notes (isMeta, summaries after a compaction,
// system reminders, command output, task notifications) and raw tool output.
// The format is internal to Claude Code, so everything here is defensive.
const { handedOver, fromLead } = require('./step-delivery');
const BRIEF_RE = /^\[Task from the Team Lead in Claude HQ/;
const HQ_RE = /^\[Claude HQ, automatic\]/;
const SYSTEM_RE = /^<(?:command-|local-command|system-reminder|task-notification|agent-message|artifact-content-authored|user-prompt-submit-hook|bash-(?:input|stdout|stderr))/;

// a typed or pasted message as the person sees it: no reminder blocks, no paste wrappers
function clean(s) {
  return String(s).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<pasted_content\b[^>]*>\r?\n?/g, '').replace(/\r?\n?<\/pasted_content\b[^>]*>/g, '').replace(/\r\n?/g, '\n').trim();
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');

// who: 'user' (the manager, or the Team Lead in a worker: see src/search-worker.js), 'lead' (a brief, or a message HQ typed for it), 'hq' (an
// automatic note), 'session' (another Claude session), 'claude'
function fromPerson(raw, origin) {
  const kind = origin && typeof origin === 'object' ? origin.kind : null;
  if (kind && kind !== 'human' && kind !== 'peer') return null;
  // a reminder can stand in front of what the person typed
  let t = String(raw || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!t || SYSTEM_RE.test(t)) return null;
  const peer = /^<cross-session-message\b[^>]*>([\s\S]*?)(?:<\/cross-session-message>|$)/.exec(t);
  if (peer) { t = clean(peer[1]); return t ? { who: 'session', text: t } : null; }
  if (kind === 'peer') return null; // a subagent's answer
  t = clean(t);
  if (!t || SYSTEM_RE.test(t) || /^\[Request interrupted by user[^\]]*\]$/.test(t)) return null;
  const lead = fromLead(t);
  if (lead !== null) return lead ? { who: 'lead', text: lead } : null;
  return { who: BRIEF_RE.test(t) ? 'lead' : HQ_RE.test(t) ? 'hq' : 'user', text: t };
}

// One transcript entry -> { msgs: [{ who, text, at }], sent: [texts this session typed into others] }
function messagesOf(e) {
  const msgs = [], sent = [];
  if (!e || typeof e !== 'object' || e.isSidechain || e.isMeta || e.isCompactSummary || e.isVisibleInTranscriptOnly) return { msgs, sent };
  const at = Date.parse(e.timestamp) || 0;
  const add = (m) => { if (m) msgs.push({ who: m.who, text: m.text, at }); };
  if (e.type === 'user') {
    const c = e.message && e.message.content;
    add(fromPerson(textOf(c), e.origin));
    // the answers the manager picked in a question dialog arrive as a tool result
    const r = e.toolUseResult, ans = r && typeof r === 'object' && r.answers;
    if (ans && typeof ans === 'object') {
      const t = Object.entries(ans).map(([q, a]) => `${q}\n→ ${Array.isArray(a) ? a.join(', ') : a}`).join('\n');
      if (t) add({ who: 'user', text: t });
    }
  } else if (e.type === 'attachment') {
    // typed while Claude was working: kept as an attachment, not as a message of its own
    const a = e.attachment;
    if (a && a.type === 'queued_command' && a.commandMode === 'prompt') add(fromPerson(textOf(a.prompt), a.origin));
    for (const t of handedOver(e)) add({ who: 'lead', text: t }); // given to a busy session by HQ between two steps
  } else if (e.type === 'assistant') {
    const c = e.message && e.message.content;
    for (const b of Array.isArray(c) ? c : []) {
      if (!b) continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) add({ who: 'claude', text: b.text.replace(/\r\n?/g, '\n').trim() });
      else if (b.type === 'tool_use' && /send_to_session$/.test(b.name || '') && b.input && b.input.message) sent.push(String(b.input.message));
    }
  }
  return { msgs, sent };
}

module.exports = { messagesOf, clean };
