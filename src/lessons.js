// Playbook: lessons the team learns from the manager's feedback and from its own reviews.
// Stored in <userData>/lessons.json; approved ones are also mirrored to <userData>/playbook.md for reading.
// Nothing applies on its own: a lesson reaches sessions only after the Team Lead (lessons_decide) or the manager approves it.
// Only proposed and approved lessons are kept: rejecting or retiring a lesson deletes it, and approving a
// merge deletes the lessons it replaces. Every COMPACT_EVERY approvals Claude HQ asks the Team Lead to compact the
// Playbook (main.js, compactDue / compactSent); the lead merges overlapping lessons and approves the merges itself.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATUSES = ['proposed', 'approved']; // what lessons.json keeps
const DELETES = ['rejected', 'retired'];   // what setStatus accepts on top: both delete the lesson
const COMPACT_EVERY = 10;                  // approvals between two automatic compaction requests to the Team Lead
const PROMPT_CAP = 24000; // characters of lessons put into a system prompt (written to a file since 0.11.0); only a safety cap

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
  let data = { lessons: [], approvedSinceCompact: 0 };
  let raw = null;
  try { raw = fs.readFileSync(FILE, 'utf8'); data = Object.assign(data, JSON.parse(raw)); } catch {}
  if (!Array.isArray(data.lessons)) data.lessons = [];
  if (!Number.isFinite(data.approvedSinceCompact)) data.approvedSinceCompact = 0;
  let seeded = 0;
  for (const l of data.lessons) if (!l.title && TITLE_SEED[l.id]) { l.title = TITLE_SEED[l.id]; seeded++; }
  // One-time purge: rejected, retired and merged lessons used to be kept; now they are deleted. The file as it
  // was is copied to lessons.before-purge.json first (only if that copy does not exist yet), and nothing is purged
  // unless the copy is there.
  let purged = 0;
  const old = data.lessons.filter(l => !STATUSES.includes(l.status));
  if (old.length && raw != null) {
    const BACKUP = path.join(dataDir, 'lessons.before-purge.json');
    try { if (!fs.existsSync(BACKUP)) fs.writeFileSync(BACKUP, raw); } catch (e) { log('lessons backup', e.message); }
    if (fs.existsSync(BACKUP)) {
      data.lessons = data.lessons.filter(l => STATUSES.includes(l.status));
      purged = old.length;
    }
  }
  // approved merges no longer point at the lessons they replaced (those are gone)
  let cleared = 0;
  for (const l of data.lessons) if (l.status === 'approved' && l.replaces && l.replaces.length) { l.replaces = []; cleared++; }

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
  function sameScope(a, b) { return a.scope === b.scope && (a.scope === 'all' || (!!a.folder && !!b.folder && norm(a.folder) === norm(b.folder))); }
  function scopeText(l) { return l.scope === 'all' ? 'all sessions' : 'only project ' + l.folder; }
  // A merge may only replace lessons that are still there and approved, all with the merge's own scope and folder.
  // Throws a message the Team Lead (or the manager's toast) can act on.
  function checkMerge(l, ids) {
    const gone = ids.filter(id => !byId(id));
    const what = `Lesson${gone.length > 1 ? 's' : ''} ${gone.join(', ')} ${gone.length > 1 ? 'do' : 'does'} not exist (any more): deleted, merged into another lesson, or a wrong id.`;
    if (gone.length && l.id) throw new Error(`This merge can no longer be approved. ${what} Reject it; if the merge is still needed, propose a new one from the current lessons (lessons_read).`);
    if (gone.length) throw new Error(`${what} Call lessons_read for the current ids.`);
    const notAp = ids.map(byId).filter(r => r.status !== 'approved');
    if (notAp.length) throw new Error(`A merge can only replace approved lessons; ${notAp.map(r => r.id + ' is ' + r.status).join(', ')}.`);
    const other = ids.map(byId).filter(r => !sameScope(r, l));
    if (other.length) throw new Error(`A merge must keep one scope and folder: this one is for ${scopeText(l)}, but ${other.map(r => r.id + ' is for ' + scopeText(r)).join('; ')}. Merge only lessons with the same scope and folder.`);
  }
  // the Playbook keeps proposed and approved lessons only: a rejected or retired one is deleted
  function remove(l, why) {
    data.lessons = data.lessons.filter(x => x !== l);
    log('lesson deleted', l.id, why);
  }

  function propose(p) {
    const text = String(p.text || '').trim().replace(/\s+/g, ' ');
    if (!text) throw new Error('The lesson is empty.');
    if (text.length > 600) throw new Error('Keep a lesson to one or two sentences (under 600 characters).');
    const scope = p.scope === 'project' ? 'project' : 'all';
    if (scope === 'project' && !p.folder) throw new Error('A project lesson needs a folder.');
    const folder = scope === 'project' ? path.resolve(p.folder) : null;
    const replaces = Array.isArray(p.replaces) ? [...new Set(p.replaces.map(id => String(id || '').trim()).filter(Boolean))] : [];
    if (replaces.length) checkMerge({ scope, folder }, replaces);
    // a merge may keep the exact wording of one of the lessons it replaces
    const same = data.lessons.find(l => l.text.toLowerCase() === text.toLowerCase() && sameScope(l, { scope, folder }) && !replaces.includes(l.id));
    if (same) return { lesson: same, duplicate: true };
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
    if (lesson.status === 'approved') {
      if (replaces.length) applyMerge(lesson); else data.approvedSinceCompact++;
    }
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
  // an approved merge deletes the lessons it replaces (checkMerge has run) and keeps only their titles, for the Playbook
  function applyMerge(l) {
    const reps = (l.replaces || []).map(byId).filter(Boolean);
    l.mergedFrom = reps.map(r => r.title || autoTitle(r.text));
    for (const r of reps) remove(r, 'merged into ' + l.id);
    l.replaces = [];
  }
  // who decides: 'manager' (the Playbook buttons) or 'Team Lead' (lessons_decide); kept on an approved lesson so the
  // manager can see the lead's decisions. 'rejected' and 'retired' delete the lesson; approving a merge deletes the
  // lessons it replaces, and throws (nothing changes) if they are gone, not approved, or of another scope or folder.
  // Returns the lesson (also a deleted one), or null for an unknown id or status.
  function setStatus(id, status, by = 'manager', note = '') {
    const l = byId(id); if (!l || !(STATUSES.includes(status) || DELETES.includes(status))) return null;
    note = String(note || '').trim().slice(0, 600);
    if (DELETES.includes(status)) {
      remove(l, `${status} by ${by}${note ? ': ' + note : ''}`);
      save(); return Object.assign(l, { status, decidedBy: by, decidedAt: Date.now(), decisionNote: note });
    }
    const merge = status === 'approved' && l.status !== 'approved' && (l.replaces || []).length > 0;
    if (merge) checkMerge(l, l.replaces);
    const newlyApproved = status === 'approved' && l.status !== 'approved';
    l.status = status; l.decidedAt = Date.now();
    l.decidedBy = status === 'proposed' ? null : by;
    l.decisionNote = status === 'proposed' ? '' : note;
    l.flagged = false; // any decision (or bringing it back) clears a flag; flagNote stays for the record
    if (merge) applyMerge(l);
    else if (newlyApproved) data.approvedSinceCompact++;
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
    if (decision === 'approve') return setStatus(id, 'approved', by, note); // a merge is checked there (checkMerge)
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
      l.replaces && l.replaces.length ? `  merge, replaces: ${l.replaces.map(r => byId(r) ? r : r + ' (gone)').join(', ')}` : '',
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

  // the lessons a session should see: for a worker, the ones for its folder (and, in a git worktree, for the same place
  // in the main repo: tab.lessonCwd, see worktree.js); for the lead, all of them
  function forSession(tab) {
    const ap = data.lessons.filter(l => l.status === 'approved');
    return tab.role === 'lead' ? ap : ap.filter(l => appliesTo(l, tab.cwd) || (!!tab.lessonCwd && appliesTo(l, tab.lessonCwd)));
  }
  // Grouped for prompts and lessons_read: project lessons first (one heading per folder), then the ones for all
  // sessions; newest first inside each group, so a cap drops the oldest.
  function grouped(list) {
    const at = (l) => l.decidedAt || l.createdAt || 0;
    const byNew = (x, y) => at(y) - at(x);
    const folders = new Map();
    for (const l of list.filter(l => l.scope !== 'all')) {
      const k = norm(l.folder || '?');
      if (!folders.has(k)) folders.set(k, { folder: l.folder || '?', items: [] });
      folders.get(k).items.push(l);
    }
    const groups = [...folders.values()].map(g => ({ head: `For project ${g.folder}:`, items: g.items.sort(byNew) }));
    const all = list.filter(l => l.scope === 'all').sort(byNew);
    if (all.length) groups.push({ head: 'For all sessions:', items: all });
    return groups;
  }
  function groupedText(list, withIds, cap = Infinity) {
    const out = []; let n = 0, left = 0;
    for (const g of grouped(list)) {
      const lines = [];
      for (const l of g.items) {
        const s = `- ${withIds ? `[${l.id}] ` : ''}${l.text}`;
        if (n + s.length > cap) { left++; continue; }
        lines.push(s); n += s.length + 1;
      }
      if (lines.length) { out.push(g.head, ...lines); n += g.head.length + 1; }
    }
    return out.join('\n') + (left > 0 ? `\n- …and ${left} older ones: call hq lessons_read to see them all.` : '');
  }
  function promptText(tab, cwdOverride) {
    const list = cwdOverride ? data.lessons.filter(l => appliesTo(l, cwdOverride)) : forSession(tab);
    if (!list.length) return '';
    return groupedText(list, false, PROMPT_CAP);
  }
  function readText(tab) {
    const list = forSession(tab);
    const pending = data.lessons.filter(l => l.status === 'proposed').length;
    const head = tab.role === 'lead'
      ? `Approved Playbook lessons (${list.length}, all projects). Apply them yourself; Claude HQ puts the ones for a worker's folder in that worker's system prompt.`
      : `Approved Playbook lessons that apply to you (${list.length}). Follow them.`;
    let s = head + '\n' + (groupedText(list, true) || '(none yet)');
    s += tab.role === 'lead'
      ? `\n\nProposed and waiting for a decision: ${pending} (they do not apply until approved). List them with lessons_pending and decide with lessons_decide.`
      : `\n\nProposed and waiting for approval: ${pending} (they do not apply until the Team Lead or the manager approves them).`;
    if (tab.role === 'lead') s += `\n\n${MERGE_RULE}`;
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

  if (seeded || purged || cleared) save();
  if (seeded) log('lessons: wrote short titles for', seeded, 'lessons');
  if (purged) log('lessons: deleted', purged, 'rejected, retired or merged lessons (copy kept in lessons.before-purge.json)');

  function snapshot() { return data.lessons; }
  function pendingCount() { return data.lessons.filter(l => l.status === 'proposed').length; }
  // automatic compaction: due once COMPACT_EVERY lessons were approved since the last request; compactSent resets it
  function sinceCompact() { return data.approvedSinceCompact; }
  function compactDue() { return data.approvedSinceCompact >= COMPACT_EVERY; }
  function compactSent() { data.approvedSinceCompact = 0; data.compactAskedAt = Date.now(); save(); }
  function approvedCount() { return data.lessons.filter(l => l.status === 'approved').length; }
  return { propose, update, setStatus, decide, pendingText, promptText, readText, promote, snapshot, pendingCount, scopeLabel,
    sinceCompact, compactDue, compactSent, approvedCount, file: FILE, md: MD };
}

// How the Team Lead merges lessons (lessons_read, the compaction request, its system prompt). Self-contained, so a lead
// resumed from an older conversation (whose prompt said to flag merges) still gets the current rule.
const MERGE_RULE = 'Merging lessons: you compact the Playbook yourself (Claude HQ asks you after every ' + COMPACT_EVERY + ' approvals, or the manager asks). Group lessons that overlap AND have the same scope and folder (never mix scopes or folders in one merge). For each group, propose ONE merged lesson with propose_lesson (same scope and folder, replaces = the ids of the group), then approve it yourself with lessons_decide; approving deletes the lessons it replaces. A merge must keep every instruction from the lessons it replaces: shorter wording is fine, dropping a rule is not. Leave lessons that do not overlap alone.';

module.exports = { createLessons, COMPACT_EVERY, MERGE_RULE };
