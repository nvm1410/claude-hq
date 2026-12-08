// Playbook: lessons the team learns from the manager's feedback and from its own reviews.
// Stored in <userData>/lessons.json; approved ones are also mirrored to <userData>/playbook.md for reading.
// Nothing applies on its own: a lesson reaches sessions only after the Team Lead (lessons_decide) or the manager approves it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATUSES = ['proposed', 'approved', 'rejected', 'retired', 'merged'];
const PROMPT_CAP = 4000; // characters of lessons put into a system prompt or brief (they travel as process arguments)

function norm(p) { return path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase(); }

// Short titles (since 0.7.0) for what the manager sees in the Playbook: one line per lesson. Sessions give one with
// propose_lesson; a lesson without one (the manager's own, older ones) gets its first words. The full text is what
// sessions read (lessons_read, briefs, system prompts), unchanged.
const TITLE_MAX = 80;
function autoTitle(text) {
  const w = String(text || '').replace(/[*`_]/g, '').split(/\s+/).filter(Boolean);
  const s = w.slice(0, 8).join(' ').replace(/[,;:.]+$/, '');
  return w.length > 8 ? s + '…' : s;
}
function cleanTitle(t) { return String(t || '').replace(/\s+/g, ' ').trim().replace(/[.]+$/, '').slice(0, TITLE_MAX); }
// titles written for the lessons approved before titles existed (applied once, to lessons that have none)
const TITLE_SEED = {
  Lf8ac15: 'Check Electron APIs in electron.d.ts first',
  Lc2999a: 'Save and restore the clipboard around tests',
  L0be9d3: 'Deep: give new elements their own class',
  Lc8774e: 'Deep: test page changes on round trips',
  L17a036: 'Deep: Netlify function tests go in utils/',
  L8182e8: 'Clean git status after every commit',
  L848a8b: 'Scope new CSS under the component id',
  L5af9db: 'Never print, copy or save secret values',
  L9f6d0e: 'Backslash scripts: Write tool, not heredocs',
  L58b39e: 'HQ_DEV test instance: restart, coordinates, log',
  L42243b: 'Test image paste with an on-request image',
  Laa1466: 'Test each site before saying it blocks bots',
  L822804: 'Capture raw terminal bytes before matching',
};

function createLessons(dataDir, log = () => {}) {
  const FILE = path.join(dataDir, 'lessons.json');
  const MD = path.join(dataDir, 'playbook.md');
  let data = { lessons: [] };
  try { data = Object.assign(data, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch {}
  let seeded = 0;
  for (const l of data.lessons) if (!l.title && TITLE_SEED[l.id]) { l.title = TITLE_SEED[l.id]; seeded++; }

  function save() {
    try {
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, FILE);
      const ap = data.lessons.filter(l => l.status === 'approved');
      const md = ['# Claude HQ Playbook', '', 'Approved lessons (by the manager, or by the Team Lead where noted). Claude HQ keeps this file in sync with lessons.json; edit lessons in the app.', '']
        .concat(ap.map(l => `- ${l.text}  _(${scopeLabel(l)}; ${sourceLabel(l)}${l.from ? ', from ' + l.from : ''}; approved ${day(l.decidedAt)}${l.decidedBy && l.decidedBy !== 'manager' ? ' by ' + l.decidedBy : ''})_`));
      fs.writeFileSync(MD, md.join('\n') + '\n');
    } catch (e) { log('lessons save', e.message); }
  }
  function day(t) { return t ? new Date(t).toISOString().slice(0, 10) : '?'; }
  function byId(id) { return data.lessons.find(l => l.id === id); }

  function propose(p) {
    const text = String(p.text || '').trim().replace(/\s+/g, ' ');
    if (!text) throw new Error('The lesson is empty.');
    if (text.length > 600) throw new Error('Keep a lesson to one or two sentences (under 600 characters).');
    const scope = p.scope === 'project' ? 'project' : 'all';
    if (scope === 'project' && !p.folder) throw new Error('A project lesson needs a folder.');
    const folder = scope === 'project' ? path.resolve(p.folder) : null;
    const same = data.lessons.find(l => (l.status === 'proposed' || l.status === 'approved') && l.text.toLowerCase() === text.toLowerCase() && l.scope === scope && (l.folder || '') === (folder || ''));
    if (same) return { lesson: same, duplicate: true };
    const replaces = Array.isArray(p.replaces) ? p.replaces.filter(id => byId(id)) : [];
    const lesson = {
      id: 'L' + crypto.randomBytes(3).toString('hex'),
      title: cleanTitle(p.title) || autoTitle(text),
      text, scope, folder,
      status: p.approved ? 'approved' : 'proposed',
      source: p.source || 'manager', from: p.from || '', why: p.why ? String(p.why).trim().slice(0, 600) : '',
      context: p.context ? String(p.context).slice(0, 300) : '',
      replaces, createdAt: Date.now(), decidedAt: p.approved ? Date.now() : null,
    };
    data.lessons.push(lesson);
    save();
    return { lesson, duplicate: false };
  }
  function update(id, patch) {
    const l = byId(id); if (!l) return null;
    if (typeof patch.text === 'string' && patch.text.trim()) l.text = patch.text.trim().replace(/\s+/g, ' ');
    if (typeof patch.title === 'string') l.title = cleanTitle(patch.title) || autoTitle(l.text);
    if (patch.scope === 'all') { l.scope = 'all'; l.folder = null; }
    if (patch.scope === 'project' && patch.folder) { l.scope = 'project'; l.folder = path.resolve(patch.folder); }
    l.editedAt = Date.now();
    save(); return l;
  }
  // who decides: 'manager' (the Playbook buttons) or 'Team Lead' (lessons_decide); kept on the lesson so the
  // manager can see and undo the lead's decisions
  function setStatus(id, status, by = 'manager', note = '') {
    const l = byId(id); if (!l || !STATUSES.includes(status)) return null;
    l.status = status; l.decidedAt = Date.now();
    l.decidedBy = status === 'proposed' ? null : by;
    l.decisionNote = status === 'proposed' ? '' : String(note || '').trim().slice(0, 600);
    l.flagged = false; // any decision (or bringing it back) clears a flag; flagNote stays for the record
    // approving a merge retires the lessons it replaces
    if (status === 'approved') for (const rid of l.replaces || []) { const r = byId(rid); if (r && r.status === 'approved') { r.status = 'merged'; r.mergedInto = l.id; r.decidedAt = Date.now(); } }
    save(); return l;
  }

  // the Team Lead's decision on a proposed lesson. flag = leave it pending, marked for the manager.
  function decide(id, decision, by, note) {
    const l = byId(id);
    if (!l) throw new Error('No lesson has id ' + id + '. Call lessons_pending.');
    if (l.status !== 'proposed') throw new Error(`Lesson ${id} is already ${l.status}${l.decidedBy ? ' (by ' + l.decidedBy + ')' : ''}. Only pending lessons can be decided.`);
    if (l.flagged) throw new Error(`Lesson ${id} is flagged for the manager; only the manager decides it now.`);
    note = String(note || '').trim();
    if (decision === 'flag') {
      if (!note) throw new Error('Give a note: why the manager should decide this one.');
      l.flagged = true; l.flagNote = note.slice(0, 600); l.flaggedBy = by; l.flaggedAt = Date.now();
      save(); return l;
    }
    if (decision === 'reject') {
      if (!note) throw new Error('Give a reason for rejecting it (e.g. a duplicate of L123abc, or wrong).');
      if (/^manager/.test(l.source)) throw new Error("This lesson came from the manager's own 👍/👎 feedback: approve it or flag it, do not reject it.");
      return setStatus(id, 'rejected', by, note);
    }
    if (decision === 'approve') {
      // a merge retires lessons that are already approved, so it overrides earlier decisions: the manager's call
      if ((l.replaces || []).some(rid => byId(rid))) throw new Error(`Lesson ${id} merges and replaces approved lessons (${l.replaces.join(', ')}). Flag it for the manager instead of approving it.`);
      return setStatus(id, 'approved', by, note);
    }
    throw new Error('decision must be approve, reject or flag.');
  }
  function pendingText() {
    const p = data.lessons.filter(l => l.status === 'proposed');
    if (!p.length) return 'No lessons are waiting for a decision.';
    const src = (l) => sourceLabel(l) + (l.from ? ', proposed by ' + l.from : '');
    const one = (l) => [
      `- [${l.id}] (${l.scope === 'all' ? 'all sessions' : 'only project ' + l.folder}) ${l.text}`,
      `  why: ${l.why || '(none given)'}`,
      `  from: ${src(l)}, ${day(l.createdAt)}`,
      l.context ? `  on: ${l.context}` : '',
      l.replaces && l.replaces.length ? `  replaces: ${l.replaces.join(', ')}` : '',
      l.flagged ? `  FLAGGED for the manager by ${l.flaggedBy}: ${l.flagNote} (only the manager decides it)` : '',
    ].filter(Boolean).join('\n');
    const open = p.filter(l => !l.flagged), fl = p.filter(l => l.flagged);
    let s = `Lessons waiting for a decision: ${open.length}` + (fl.length ? `, plus ${fl.length} flagged for the manager` : '') + '.\n' + open.map(one).join('\n');
    if (fl.length) s += '\n\nFlagged (the manager decides these):\n' + fl.map(one).join('\n');
    return s;
  }

  function appliesTo(l, cwd) {
    if (l.status !== 'approved') return false;
    if (l.scope === 'all') return true;
    if (!cwd || !l.folder) return false;
    const c = norm(cwd), f = norm(l.folder);
    return c === f || c.startsWith(f + path.sep);
  }
  function scopeLabel(l) { return l.scope === 'all' ? 'all sessions' : 'only project ' + (l.folder ? path.basename(l.folder) : '?'); }
  function sourceLabel(l) {
    return { 'manager-up': 'manager 👍', 'manager-down': 'manager 👎', manager: 'manager', 'self-review': 'worker self-review', 'lead-review': 'lead review' }[l.source] || l.source;
  }
  function line(l, withIds) { return `- ${withIds ? `[${l.id}] ` : ''}(${l.scope === 'all' ? 'all sessions' : 'only project ' + l.folder}) ${l.text}`; }

  // the lessons a session should see: for a worker, the ones for its folder; for the lead, all of them
  function forSession(tab) {
    const ap = data.lessons.filter(l => l.status === 'approved');
    return tab.role === 'lead' ? ap : ap.filter(l => appliesTo(l, tab.cwd));
  }
  function promptText(tab, cwdOverride) {
    const list = cwdOverride ? data.lessons.filter(l => appliesTo(l, cwdOverride)) : forSession(tab);
    if (!list.length) return '';
    const out = []; let n = 0;
    for (const l of list) { const s = line(l, false); if (n + s.length > PROMPT_CAP) break; out.push(s); n += s.length + 1; }
    const more = list.length - out.length;
    return out.join('\n') + (more > 0 ? `\n- …and ${more} more: call hq lessons_read to see them all.` : '');
  }
  function readText(tab) {
    const list = forSession(tab);
    const pending = data.lessons.filter(l => l.status === 'proposed').length;
    const head = tab.role === 'lead'
      ? `Approved Playbook lessons (${list.length}, all projects). Apply them yourself, and pass the ones that fit into your briefs (Claude HQ also adds the ones for the worker's folder to every brief).`
      : `Approved Playbook lessons that apply to you (${list.length}). Follow them.`;
    let s = head + '\n' + (list.map(l => line(l, true)).join('\n') || '(none yet)');
    s += tab.role === 'lead'
      ? `\n\nProposed and waiting for a decision: ${pending} (they do not apply until approved). List them with lessons_pending and decide with lessons_decide.`
      : `\n\nProposed and waiting for approval: ${pending} (they do not apply until the Team Lead or the manager approves them).`;
    if (tab.role === 'lead' && list.length > 15) s += `\n\nThe Playbook has ${list.length} approved lessons. Offer the manager to merge duplicates: find overlapping lessons and propose one merged lesson per group with propose_lesson, passing replaces = the ids it replaces. The manager approves each merge.`;
    return s;
  }

  function promote(id, file) {
    const l = byId(id); if (!l) throw new Error('No such lesson.');
    if (l.status !== 'approved') throw new Error('Only approved lessons can be promoted.');
    let cur = '';
    try { cur = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const prefix = l.scope === 'project' ? `(only for ${l.folder}) ` : '';
    const add = (cur && !cur.endsWith('\n') ? '\n' : '') + `- **Lesson (Claude HQ Playbook, ${day(Date.now())}):** ${prefix}${l.text}\n`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, add);
    l.promotedAt = Date.now(); l.promotedTo = file;
    save();
    return file;
  }

  if (seeded) { save(); log('lessons: wrote short titles for', seeded, 'lessons'); }

  function snapshot() { return data.lessons; }
  function pendingCount() { return data.lessons.filter(l => l.status === 'proposed').length; }
  return { propose, update, setStatus, decide, pendingText, promptText, readText, promote, snapshot, pendingCount, scopeLabel, file: FILE, md: MD };
}

module.exports = { createLessons };
