// Playbook: lessons the team learns from the manager's feedback and from its own reviews.
// Stored in <userData>/lessons.json; approved ones are also mirrored to <userData>/playbook.md for reading.
// Nothing applies on its own: a lesson reaches sessions only after the Team Lead (lessons_decide) or the manager approves it.
// Only proposed and approved lessons are kept: rejecting or retiring a lesson deletes it, and approving a
// merge deletes the lessons it replaces. Every COMPACT_EVERY approvals Claude HQ asks the Team Lead to compact the
// Playbook (main.js, compactDue / compactSent); the lead merges overlapping lessons and approves the merges itself.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, loadJson } = require('./fsutil');
const { cleanCtl } = require('./safe-text');

const STATUSES = ['proposed', 'approved']; // what lessons.json keeps
const DELETES = ['rejected', 'retired'];   // what setStatus accepts on top: both delete the lesson
const COMPACT_EVERY = 10;                  // approvals between two automatic compaction requests to the Team Lead
const PROMPT_CAP = 24000; // characters of lessons put into a system prompt (compose, below)
const TEXT_MAX = 600;     // a lesson's length
// what a system prompt gives in full before any other category: a mistake there costs money, leaks a secret or loses work
const FULL_FIRST = ['Secrets & keys', 'On-chain & money', 'Deploy', 'Git'];

function norm(p) { return path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase(); }

// Categories (since 0.12.0): a short fixed list, in the order the Playbook and system prompts show them. A lesson
// proposed without one gets a guess from its words (guessCategory); the Team Lead (lessons_update) or the manager
// (Edit) corrects it.
const CATEGORIES = ['Git', 'Testing', 'Browser', 'Secrets & keys', 'Deploy', 'On-chain & money', 'Windows & shell', 'Claude HQ', 'Other'];
// a category name as a session may type it: any case, "&" or "and", or just its first word ("secrets", "on-chain")
function categoryOf(v) {
  const k = String(v || '').toLowerCase().replace(/\band\b/g, '&').replace(/[^a-z&-]+/g, '');
  if (!k) return null;
  return CATEGORIES.find(c => c.toLowerCase().replace(/[^a-z&-]+/g, '') === k)
    || CATEGORIES.find(c => c.toLowerCase().split(/[ &]+/)[0] === k) || null;
}
// first match wins, so the order matters: the specific topics before the broad ones (Testing, Claude HQ)
const GUESS = [
  ['Secrets & keys', /\bsecrets?\b|api keys?|private keys?|\btokens?\b(?! use)|\.env\b|keys_run|passwords?|credentials?|\bssh\b|public key/i],
  ['Claude HQ', /claude hq|\bHQ\b|HQ_DEV|hq\.log|claude code|claude's input|xterm|\bpty\b|electron|permission prompt|ui automation/i],
  ['On-chain & money', /on-chain|wallet|\bfund(s|ing|ed)?\b|liquidity|\bmarkets?\b(?! about)|transaction|\bgas\b|costs? money|\bpaid\b|\bseed(s|ing)?\b/i],
  ['Deploy', /\bdeploy|netlify|vercel|\bcron\b|production/i],
  ['Browser', /browser|\bselectors?\b|website|\bsites?\b|page source|\bcss\b|\bclass\b/i],
  ['Git', /\bgit\b(?! bash)|\bbranch|\bcommit|rebase|force-push|\bPRs?\b|pull request|worktree|working copy|github actions|gh run/i],
  ['Windows & shell', /windows|powershell|git bash|backslash|heredoc|tasklist|\bports?\b|node process|\bshell\b|line endings|environment variables?/i],
  ['Testing', /\btest|\bcheck|verify|\bproves?\b|control run|review|audit|real data|\brule\b/i],
];
function guessCategory(l) {
  const s = [l.title, l.text].filter(Boolean).join(' ');
  for (const [c, re] of GUESS) if (re.test(s)) return c;
  return 'Other';
}

// Short titles (since 0.7.0) for what the manager sees in the Playbook: one line per lesson. Sessions give one with
// propose_lesson; a lesson without one (the manager's own, older ones) gets its first words. The full text is what
// sessions read (lessons_read, briefs, system prompts), unchanged.
const TITLE_MAX = 80;
function autoTitle(text) {
  const w = String(text || '').replace(/[*`_]/g, '').split(/\s+/).filter(Boolean);
  const s = w.slice(0, 8).join(' ').replace(/[,;:.]+$/, '');
  return w.length > 8 ? s + '…' : s;
}
function cleanTitle(t) { return cleanCtl(String(t || '')).replace(/\s+/g, ' ').trim().replace(/[.]+$/, '').slice(0, TITLE_MAX); }
// what a session was given of a lesson: another text means it was edited since
const mark = (l) => crypto.createHash('sha1').update(l.text).digest('hex').slice(0, 8);

function createLessons(dataDir, log = () => {}) {
  const FILE = path.join(dataDir, 'lessons.json');
  const MD = path.join(dataDir, 'playbook.md');
  let data = { lessons: [], approvedSinceCompact: 0 };
  // a damaged file is kept aside (lessons.json.bad-<time>) and replaced by an empty Playbook; a file that cannot be
  // read right now (locked) is never written over: saving is refused until the next start
  const loaded = loadJson(FILE, { log, isValid: (o) => !!o && typeof o === 'object' && !Array.isArray(o) && (o.lessons === undefined || Array.isArray(o.lessons)) });
  const raw = loaded.status === 'ok' ? loaded.raw : null;
  let locked = loaded.status === 'unreadable' || (loaded.status === 'damaged' && !loaded.bad);
  if (loaded.status === 'ok') data = Object.assign(data, loaded.data);
  if (!Array.isArray(data.lessons)) data.lessons = [];
  if (!Number.isFinite(data.approvedSinceCompact)) data.approvedSinceCompact = 0;
  // The "check" badge of 0.11.0 to 0.22.0 is gone (nobody used it): its fields (check, checkSince) stay in the file as
  // they are, so an older version still finds them.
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
  // since 0.12.0 every lesson has a category: the ones without one get a guess from their words, marked
  // categoryGuessed until the Team Lead or the manager sets one. The file as it was is copied once to
  // lessons.before-categories.json first.
  const uncategorized = data.lessons.filter(l => !CATEGORIES.includes(l.category));
  if (uncategorized.length && raw != null) {
    const BACKUP = path.join(dataDir, 'lessons.before-categories.json');
    try { if (!fs.existsSync(BACKUP)) fs.writeFileSync(BACKUP, raw); } catch (e) { log('lessons backup', e.message); }
  }
  for (const l of uncategorized) { l.category = guessCategory(l); l.categoryGuessed = true; }

  function save() {
    if (locked) { log('lessons save refused: lessons.json could not be read at start, so it is not written over'); throw new Error('The Playbook file could not be read when Claude HQ started, so nothing is saved to it. Restart Claude HQ.'); }
    try {
      atomicWrite(FILE, JSON.stringify(data, null, 2));
      const ap = data.lessons.filter(l => l.status === 'approved');
      const md = ['# Claude HQ Playbook', '', 'Approved lessons (by the manager, or by the Team Lead where noted). Claude HQ keeps this file in sync with lessons.json; edit lessons in the app.', '']
        .concat(ap.map(l => `- ${l.text}  _(${l.category}; ${scopeLabel(l)}; ${sourceLabel(l)}${l.from ? ', from ' + l.from : ''}; approved ${day(l.decidedAt)}${l.decidedBy && l.decidedBy !== 'manager' ? ' by ' + l.decidedBy : ''})_`));
      fs.writeFileSync(MD, md.join('\n') + '\n');
    } catch (e) { log('lessons save', e.message); }
  }
  // a file that could not be read at start is never written: every change is refused before it is made, so nothing
  // looks saved that is not
  function writable() { if (locked) throw new Error('The Playbook file (lessons.json) could not be read when Claude HQ started, so changes are not saved. Restart Claude HQ once the file can be read again.'); }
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
  // a category given by a session or the manager: one of CATEGORIES, or nothing (then Claude HQ guesses)
  function pickCategory(v) {
    if (v == null || String(v).trim() === '') return null;
    const c = categoryOf(v);
    if (!c) throw new Error(`Unknown category "${v}". Use one of: ${CATEGORIES.join(', ')}.`);
    return c;
  }
  // scope and category changes are kept on the lesson (history), with who made them, so the Playbook shows them
  function noteChange(l, was, by) {
    const parts = [];
    if (was.category !== l.category) parts.push(`category ${was.category || 'none'} → ${l.category}`);
    if (was.scope !== l.scope || (l.scope === 'project' && norm(was.folder || '') !== norm(l.folder || ''))) parts.push(`scope ${scopeText(was)} → ${scopeText(l)}`);
    if (!parts.length) return '';
    const change = parts.join('; ');
    (l.history = l.history || []).push({ at: Date.now(), by, change });
    if (l.history.length > 20) l.history = l.history.slice(-20);
    log('lesson changed', l.id, 'by', by + ':', change);
    return change;
  }

  function propose(p) {
    writable();
    const text = cleanCtl(String(p.text || '')).trim().replace(/\s+/g, ' ');
    if (!text) throw new Error('The lesson is empty.');
    if (text.length > TEXT_MAX) throw new Error(`The lesson is too long: ${text.length} characters, ${text.length - TEXT_MAX} more than the ${TEXT_MAX} allowed. Keep it to one or two sentences.`);
    const scope = p.scope === 'project' ? 'project' : 'all';
    if (scope === 'project' && !p.folder) throw new Error('A project lesson needs a folder.');
    const folder = scope === 'project' ? path.resolve(p.folder) : null;
    const replaces = Array.isArray(p.replaces) ? [...new Set(p.replaces.map(id => String(id || '').trim()).filter(Boolean))] : [];
    if (replaces.length) checkMerge({ scope, folder }, replaces);
    const category = pickCategory(p.category);
    // a merge may keep the exact wording of one of the lessons it replaces
    const same = data.lessons.find(l => l.text.toLowerCase() === text.toLowerCase() && sameScope(l, { scope, folder }) && !replaces.includes(l.id));
    if (same) return { lesson: same, duplicate: true };
    const lesson = {
      id: 'L' + crypto.randomBytes(3).toString('hex'),
      title: cleanTitle(p.title) || autoTitle(text),
      text, scope, folder,
      category: category || guessCategory({ title: p.title, text }), categoryGuessed: !category,
      status: p.approved ? 'approved' : 'proposed',
      source: p.source || 'manager', from: cleanCtl(String(p.from || '')).replace(/\s+/g, ' ').slice(0, 120), why: p.why ? cleanCtl(String(p.why)).trim().slice(0, 600) : '',
      context: p.context ? cleanCtl(String(p.context)).slice(0, 300) : '',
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
    writable();
    const l = byId(id); if (!l) return null;
    if (typeof patch.text === 'string' && cleanCtl(patch.text).trim()) l.text = cleanCtl(patch.text).trim().replace(/\s+/g, ' ');
    if (typeof patch.title === 'string') l.title = cleanTitle(patch.title) || autoTitle(l.text);
    const was = { scope: l.scope, folder: l.folder, category: l.category };
    if (patch.scope === 'all') { l.scope = 'all'; l.folder = null; }
    if (patch.scope === 'project' && patch.folder) { l.scope = 'project'; l.folder = path.resolve(patch.folder); }
    if (patch.category != null && patch.category !== '') { l.category = pickCategory(patch.category); l.categoryGuessed = false; }
    noteChange(l, was, 'manager');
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
  // the Team Lead's lessons_update: change an approved lesson's category and/or scope; id, text, title, why and who
  // approved it stay. Returns { lesson, change } (change '' when nothing changed).
  function relabel(id, p, by) {
    writable();
    const l = byId(String(id || '').trim());
    if (!l) throw new Error('No lesson has id ' + id + '. Call lessons_read for the current ids.');
    if (l.status !== 'approved') throw new Error(`Lesson ${l.id} is ${l.status}, not approved. Decide it with lessons_decide first (or let the manager decide it if it is flagged).`);
    const category = pickCategory(p.category);
    let scope = null, folder = null;
    if (p.scope != null && p.scope !== '') {
      if (p.scope !== 'all' && p.scope !== 'project') throw new Error('scope must be "all" or "project".');
      scope = p.scope;
      if (scope === 'project') { if (!p.folder) throw new Error('A project lesson needs a folder.'); folder = path.resolve(p.folder); }
    } else if (p.folder) throw new Error('Give scope "project" together with folder.');
    if (!category && !scope) throw new Error('Nothing to change: give category, or scope (and folder for "project").');
    if (scope) {
      const same = data.lessons.find(x => x !== l && x.text.toLowerCase() === l.text.toLowerCase() && sameScope(x, { scope, folder }));
      if (same) throw new Error(`Lesson ${same.id} already says the same for ${scopeText({ scope, folder })}. Retire one of them instead (ask the manager) or merge them.`);
    }
    const was = { scope: l.scope, folder: l.folder, category: l.category };
    if (category) { l.category = category; l.categoryGuessed = false; }
    if (scope) { l.scope = scope; l.folder = folder; }
    const change = noteChange(l, was, by);
    if (!change) { save(); return { lesson: l, change: '' }; }
    l.changedAt = Date.now();
    save(); return { lesson: l, change };
  }

  // who decides: 'manager' (the Playbook buttons) or 'Team Lead' (lessons_decide); kept on an approved lesson so the
  // manager can see the lead's decisions. 'rejected' and 'retired' delete the lesson; approving a merge deletes the
  // lessons it replaces, and throws (nothing changes) if they are gone, not approved, or of another scope or folder.
  // Returns the lesson (also a deleted one), or null for an unknown id or status.
  // via: 'phone' when the manager decided it there (src/phone-actions.js)
  function setStatus(id, status, by = 'manager', note = '', via = '') {
    writable();
    const l = byId(id); if (!l || !(STATUSES.includes(status) || DELETES.includes(status))) return null;
    note = String(note || '').trim().slice(0, 600);
    if (DELETES.includes(status)) {
      remove(l, `${status} by ${by}${via ? ', on the ' + via : ''}${note ? ': ' + note : ''}`);
      save(); return Object.assign(l, { status, decidedBy: by, decidedAt: Date.now(), decisionNote: note });
    }
    const merge = status === 'approved' && l.status !== 'approved' && (l.replaces || []).length > 0;
    if (merge) checkMerge(l, l.replaces);
    const newlyApproved = status === 'approved' && l.status !== 'approved';
    l.status = status; l.decidedAt = Date.now();
    l.decidedBy = status === 'proposed' ? null : by;
    l.decisionNote = status === 'proposed' ? '' : note;
    if (via && status !== 'proposed') l.decidedVia = via; else delete l.decidedVia;
    l.flagged = false; // any decision (or bringing it back) clears a flag; flagNote stays for the record
    if (merge) applyMerge(l);
    else if (newlyApproved) data.approvedSinceCompact++;
    save(); return l;
  }

  // the Team Lead's decision on a proposed lesson. flag = leave it pending, marked for the manager.
  function decide(id, decision, by, note) {
    writable();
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
      `- [${l.id}] (${l.scope === 'all' ? 'all sessions' : 'only project ' + l.folder}; ${l.category}${l.categoryGuessed ? ', guessed' : ''}) ${l.text}`,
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
  // sessions; inside each, one list per category (CATEGORIES order), newest first.
  function grouped(list) {
    const at = (l) => l.decidedAt || l.createdAt || 0;
    const byNew = (x, y) => at(y) - at(x);
    const folders = new Map();
    for (const l of list.filter(l => l.scope !== 'all')) {
      const k = norm(l.folder || '?');
      if (!folders.has(k)) folders.set(k, { folder: l.folder || '?', items: [] });
      folders.get(k).items.push(l);
    }
    const byCat = (items) => CATEGORIES.map(c => ({ cat: c, head: c + ':', items: items.filter(l => catOf(l) === c).sort(byNew) })).filter(c => c.items.length);
    const groups = [...folders.values()].map(g => ({ head: `For project ${g.folder}:`, cats: byCat(g.items) }));
    const all = list.filter(l => l.scope === 'all');
    if (all.length) groups.push({ all: true, head: 'For all sessions:', cats: byCat(all) });
    return groups;
  }
  function catOf(l) { return CATEGORIES.includes(l.category) ? l.category : 'Other'; }
  // a heading per scope ("For project <folder>:", "For all sessions:"), then a short list per category
  // ("Testing:" and its "- lesson" lines); no reasons
  const groupedText = (list) => grouped(list).map(g => [g.head, ...g.cats.map(c => [c.head, ...c.items.map(l => `- [${l.id}] ${l.text}`)].join('\n'))].join('\n')).join('\n');

  // The lessons in a system prompt (since 0.23.0). Before, the space was filled category by category, so Git and Testing
  // used it up and everything on money, keys and deploys was left out. Now: the session's own project in full, always;
  // then FULL_FIRST in full, newest first, as far as the space goes; then any other category that fits whole. A lesson
  // that does not fit is there by its short title, under its category, so nothing is invisible. The Team Lead gets every
  // project's lessons: those come after FULL_FIRST for it.
  const fullLine = (l) => '- ' + l.text;
  const titleLine = (l) => `- [${l.id}] ${l.title || autoTitle(l.text)}`;
  function compose(tab, cap = PROMPT_CAP) {
    const list = forSession(tab), full = new Set(), lead = tab.role === 'lead';
    const groups = grouped(list);
    let n = groups.reduce((s, g) => s + g.head.length + 1 + g.cats.reduce((x, c) => x + c.head.length + 40, 0), 0) + list.reduce((s, l) => s + titleLine(l).length + 1, 0);
    const cost = (l) => fullLine(l).length - titleLine(l).length;
    const take = (l) => { full.add(l); n += cost(l); };
    const ofAll = groups.find(g => g.all), cats = (ofAll ? ofAll.cats : []), projects = groups.filter(g => !g.all).flatMap(g => g.cats.flatMap(c => c.items));
    const fit = (items) => { for (const l of items) if (n + cost(l) <= cap) take(l); };
    if (!lead) projects.forEach(take);
    for (const name of FULL_FIRST) fit(cats.filter(c => c.cat === name).flatMap(c => c.items));
    if (lead) fit(projects);
    for (const c of cats) if (!FULL_FIRST.includes(c.cat) && n + c.items.reduce((s, l) => s + cost(l), 0) <= cap) c.items.forEach(take);
    const out = [], short = {};
    for (const g of groups) {
      out.push(g.head);
      const order = (c) => (g.all && FULL_FIRST.includes(c.cat) ? FULL_FIRST.indexOf(c.cat) : 99);
      for (const c of g.cats.slice().sort((a, b) => order(a) - order(b))) {
        const F = c.items.filter(l => full.has(l)), T = c.items.filter(l => !full.has(l));
        if (F.length) out.push(c.head, ...F.map(fullLine));
        if (T.length) { out.push(`${c.cat} (${F.length ? `${T.length} more, by title only` : 'by title only'}):`, ...T.map(titleLine)); short[c.cat] = (short[c.cat] || 0) + T.length; }
      }
    }
    const left = list.length - full.size;
    if (left) out.push(`${full.size} of these ${list.length} lessons stand above in full. The other ${left} (${Object.entries(short).map(([c, k]) => `${k} on ${c}`).join(', ')}) are there by their short title only: they apply too. Before you do what a title is about, read the full text with hq lessons_read (ids for some of them, category for one heading, nothing for all that is not above in full).`);
    return { text: list.length ? out.join('\n') : '', held: Object.fromEntries([...full].map(l => [l.id, mark(l)])), full: full.size, left };
  }
  const promptText = (tab) => compose(tab).text;

  // lessons_read. had: what this conversation holds already, by lesson id (src/lesson-memory.js): { prompt: in full in its
  // instructions, read: read with this tool }. By default only the rest is given. Returns { text, given: [lessons] }.
  function read(tab, { all = false, category = '', ids = [] } = {}, had = null) {
    const list = forSession(tab), inPrompt = (l) => !!had && had.prompt[l.id] === mark(l), wasRead = (l) => !!had && had.read[l.id] === mark(l);
    const wanted = (Array.isArray(ids) ? ids : [ids]).map(x => String(x).replace(/[[\]\s]/g, '').toLowerCase()).filter(Boolean);
    let given, note = '';
    if (wanted.length) {
      given = list.filter(l => wanted.includes(l.id.toLowerCase()));
      const no = wanted.filter(x => !given.some(l => l.id.toLowerCase() === x));
      note = no.length ? `No approved lesson for you has the id ${no.join(', ')} (retired, merged into another one, or for another project).` : '';
    } else {
      const cat = String(category || '').trim() ? pickCategory(category) : null, some = cat ? list.filter(l => catOf(l) === cat) : list;
      given = all ? some : some.filter(l => !inPrompt(l) && (cat || !wasRead(l)));
      const p = some.filter(l => !given.includes(l) && inPrompt(l)).length, r = some.length - given.length - p;
      note = [p ? `${p} more stand in full in your instructions` : '', r ? `${r} more you have read with this tool in this conversation` : ''].filter(Boolean).join(', and ');
      if (note) note = `Not repeated here: ${note}. They apply as well${cat ? '' : `; all: true gives every lesson`}.`;
    }
    const pending = data.lessons.filter(l => l.status === 'proposed').length;
    const head = tab.role === 'lead'
      ? `Approved Playbook lessons, all projects: ${list.length}${given.length === list.length ? '' : `, ${given.length} of them below`}. Apply them yourself; Claude HQ puts the ones for a worker's folder in that worker's system prompt.`
      : `Approved Playbook lessons that apply to you: ${list.length}${given.length === list.length ? '' : `, ${given.length} of them below`}. Follow them.`;
    let s = [head, note, groupedText(given) || (list.length ? 'Nothing new.' : '(none yet)')].filter(Boolean).join('\n');
    s += tab.role === 'lead'
      ? `\n\nProposed and waiting for a decision: ${pending} (they do not apply until approved). List them with lessons_pending and decide with lessons_decide.`
      : `\n\nProposed and waiting for approval: ${pending} (they do not apply until the Team Lead or the manager approves them).`;
    if (tab.role === 'lead') s += `\n\n${MERGE_RULE}`;
    return { text: s, given };
  }
  const readText = (tab, a) => read(tab, a).text;

  function promote(id, file) {
    writable();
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

  if (loaded.status === 'damaged' && !locked) { try { save(); } catch {} } // a fresh file at once, so the bad one is set aside only once
  if (purged || cleared || uncategorized.length) { try { save(); } catch {} }
  if (uncategorized.length) log('lessons: guessed a category for', uncategorized.length, 'lessons (copy kept in lessons.before-categories.json)');
  if (purged) log('lessons: deleted', purged, 'rejected, retired or merged lessons (copy kept in lessons.before-purge.json)');

  function snapshot() { return data.lessons; }
  function pendingCount() { return data.lessons.filter(l => l.status === 'proposed').length; }
  // automatic compaction: due once COMPACT_EVERY lessons were approved since the last request; compactSent resets it
  function sinceCompact() { return data.approvedSinceCompact; }
  function compactDue() { return data.approvedSinceCompact >= COMPACT_EVERY; }
  function compactSent() { if (locked) return; data.approvedSinceCompact = 0; data.compactAskedAt = Date.now(); save(); }
  function approvedCount() { return data.lessons.filter(l => l.status === 'approved').length; }
  return { propose, update, relabel, setStatus, decide, pendingText, compose, promptText, read, readText, promote, snapshot, pendingCount, scopeLabel,
    sinceCompact, compactDue, compactSent, approvedCount, file: FILE, md: MD };
}

// How the Team Lead merges lessons (lessons_read, the compaction request, its system prompt). Self-contained, so a lead
// resumed from an older conversation (whose prompt said to flag merges) still gets the current rule.
const MERGE_RULE = 'Merging lessons: you compact the Playbook yourself (Claude HQ asks you after every ' + COMPACT_EVERY + ' approvals, or the manager asks). Read them all with lessons_read (all: true). Group lessons that overlap AND have the same scope and folder (never mix scopes or folders in one merge). For each group, propose ONE merged lesson with propose_lesson (same scope and folder, replaces = the ids of the group), then approve it yourself with lessons_decide; approving deletes the lessons it replaces. A merge must keep every instruction from the lessons it replaces: shorter wording is fine, dropping a rule is not. Leave lessons that do not overlap alone.';

module.exports = { createLessons, mark, TEXT_MAX, PROMPT_CAP, FULL_FIRST, COMPACT_EVERY, MERGE_RULE, CATEGORIES, categoryOf, guessCategory };
