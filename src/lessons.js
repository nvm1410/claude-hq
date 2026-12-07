// Playbook: lessons the team learns from the manager's feedback and from its own reviews.
// Stored in <userData>/lessons.json; approved ones are also mirrored to <userData>/playbook.md for reading.
// Nothing applies on its own: a lesson reaches sessions only after the manager approves it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATUSES = ['proposed', 'approved', 'rejected', 'retired', 'merged'];
const PROMPT_CAP = 4000; // characters of lessons put into a system prompt or brief (they travel as process arguments)

function norm(p) { return path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase(); }

function createLessons(dataDir, log = () => {}) {
  const FILE = path.join(dataDir, 'lessons.json');
  const MD = path.join(dataDir, 'playbook.md');
  let data = { lessons: [] };
  try { data = Object.assign(data, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch {}

  function save() {
    try {
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, FILE);
      const ap = data.lessons.filter(l => l.status === 'approved');
      const md = ['# Claude HQ Playbook', '', 'Lessons the manager approved. Claude HQ keeps this file in sync with lessons.json; edit lessons in the app.', '']
        .concat(ap.map(l => `- ${l.text}  _(${scopeLabel(l)}; ${sourceLabel(l)}${l.from ? ', from ' + l.from : ''}; approved ${day(l.decidedAt)})_`));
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
    if (patch.scope === 'all') { l.scope = 'all'; l.folder = null; }
    if (patch.scope === 'project' && patch.folder) { l.scope = 'project'; l.folder = path.resolve(patch.folder); }
    l.editedAt = Date.now();
    save(); return l;
  }
  function setStatus(id, status) {
    const l = byId(id); if (!l || !STATUSES.includes(status)) return null;
    l.status = status; l.decidedAt = Date.now();
    // approving a merge retires the lessons it replaces
    if (status === 'approved') for (const rid of l.replaces || []) { const r = byId(rid); if (r && r.status === 'approved') { r.status = 'merged'; r.mergedInto = l.id; r.decidedAt = Date.now(); } }
    save(); return l;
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
    s += `\n\nProposed and waiting for the manager: ${pending} (they do not apply until approved).`;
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

  function snapshot() { return data.lessons; }
  function pendingCount() { return data.lessons.filter(l => l.status === 'proposed').length; }
  return { propose, update, setStatus, promptText, readText, promote, snapshot, pendingCount, scopeLabel, file: FILE, md: MD };
}

module.exports = { createLessons };
