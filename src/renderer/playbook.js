/* Playbook: its own section in the side panel (the book icon), where proposed lessons wait for a decision.
   Keep / edit / reject proposals; edit, retire or promote approved lessons. Only approved ones reach sessions.
   Reject and Retire delete a lesson (nothing rejected, retired or merged is kept). */
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
  const SRC = { 'manager-up': '👍 your feedback', 'manager-down': '👎 your feedback', manager: 'you', 'self-review': 'worker self-review', 'lead-review': 'Team Lead review' };
  let editing = null, confirmId = null, lastBox = null, adding = false;
  // what the manager typed in an open edit / add form, kept across re-renders until Save or Cancel
  const drafts = new Map(); // 'edit:<id>' | 'add' -> { title, text, scope }
  let focusForm = null;     // the form to focus once, right after it was opened
  function keepDrafts(box) {
    for (const f of box.querySelectorAll('[data-form]')) {
      // only a form that is still open: Save / Cancel re-render with the old form still on screen
      if (f.dataset.form !== 'edit:' + editing && !(f.dataset.form === 'add' && adding)) continue;
      const g = (sel) => { const x = f.querySelector(sel); return x ? x.value : undefined; };
      drafts.set(f.dataset.form, { title: g('.ltitlein'), text: g('textarea'), scope: g('select.lscope'), category: g('select.lcatsel') });
    }
  }
  const useDraft = (key, node, field) => { const d = drafts.get(key); if (d && d[field] !== undefined) node.value = d[field]; };
  // Reject and Retire delete a lesson: ask first
  async function confirmDelete(l, status) {
    const what = status === 'rejected' ? 'Reject' : 'Retire';
    const ok = await modal(`${what} this lesson?`, `"${titleOf(l)}" is deleted from the Playbook and cannot be restored.`, [what + ' (delete)', 'Cancel']);
    if (ok === 0) decide(l.id, status, status === 'retired' ? 'Retired: the lesson is deleted.' : null);
  }
  const open = new Set(); // lessons the manager unfolded; every lesson starts as one line
  // a lesson's short title: its own (sessions give one since 0.7.0), else its first words
  const titleOf = (l) => l.title || shortTitle(l.text);
  function shortTitle(t) {
    const w = String(t || '').replace(/[*`_]/g, '').split(/\s+/).filter(Boolean);
    const s = w.slice(0, 8).join(' ').replace(/[,;:.]+$/, '');
    return w.length > 8 ? s + '…' : s;
  }

  const all = () => (S && S.lessons) || [];
  const pending = () => all().filter((l) => l.status === 'proposed');
  // Keep / Reject / Retire; main refuses to keep a merge whose lessons are gone or of another scope, and says why
  async function decide(id, status, done) {
    const r = await hq.lessonStatus(id, status);
    if (r && r.ok === false) toast(r.error || 'That did not work.');
    else if (done) toast(done);
  }
  const KEPT = 'Approved. New sessions will have it in their instructions.';

  function folders(l) {
    const set = new Map();
    if (l && l.folder) set.set(l.folder.toLowerCase(), l.folder);
    for (const t of (S ? S.tabs : [])) if (t.role !== 'lead') set.set(t.cwd.toLowerCase(), t.cwd);
    return [...set.values()];
  }
  function scopeSelect(l) {
    const s = el('select', 'lscope');
    s.append(new Option('All sessions', 'all'));
    for (const f of folders(l)) s.append(new Option('Only project ' + baseName(f), 'project|' + f));
    s.value = l && l.scope === 'project' ? 'project|' + l.folder : 'all';
    return s;
  }
  // categories (since 0.12.0): the fixed list from main, in display order; a lesson without a known one shows under Other
  const CATS = () => (S && S.lessonCategories) || ['Other'];
  const catOf = (l) => (CATS().includes(l.category) ? l.category : 'Other');
  function catSelect(l) {
    const s = el('select', 'lcatsel'); s.title = 'Category: the heading it goes under, here and in sessions\' instructions';
    for (const c of CATS()) s.append(new Option(c, c));
    s.value = l ? catOf(l) : 'Other';
    return s;
  }
  const scopeOf = (v) => (v === 'all' ? { scope: 'all' } : { scope: 'project', folder: v.slice(8) });
  const when = (t) => (t ? new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '');

  function card(l) {
    const c = el('div', 'lesson s-' + l.status);
    if (editing === l.id) {
      const key = 'edit:' + l.id;
      c.dataset.form = key;
      const ti = el('input', 'ltitlein'); ti.value = l.title || ''; ti.placeholder = 'Short title, e.g. ' + shortTitle(l.text);
      const ta = el('textarea', 'ledit'); ta.value = l.text; ta.rows = 3;
      const sc = scopeSelect(l);
      const cs = catSelect(l);
      useDraft(key, ti, 'title'); useDraft(key, ta, 'text'); useDraft(key, sc, 'scope'); useDraft(key, cs, 'category');
      const save = el('button', 'primary', 'Save');
      // the category is sent only when the manager changed it, so saving a text edit does not turn a guess into a choice
      save.onclick = async () => { await hq.lessonUpdate(l.id, { text: ta.value, title: ti.value, ...scopeOf(sc.value), ...(cs.value !== catOf(l) || !l.categoryGuessed ? { category: cs.value } : {}) }); drafts.delete(key); editing = null; rerender(); };
      const cancel = el('button', null, 'Cancel'); cancel.onclick = () => { drafts.delete(key); editing = null; rerender(); };
      ta.onkeydown = (e) => { if (e.key === 'Enter' && e.ctrlKey) save.click(); if (e.key === 'Escape') cancel.click(); };
      const row = el('div', 'lact'); row.append(sc, cs, el('span', 'grow'), cancel, save);
      ti.onkeydown = ta.onkeydown;
      c.append(ti, ta, row);
      if (focusForm === key) { focusForm = null; setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 0); }
      return c;
    }
    // the folded row: short title, scope chip (and ⚑ when flagged); pending ones keep ✓ / ✕ on the row
    const isOpen = open.has(l.id);
    c.classList.add(isOpen ? 'open' : 'folded');
    const head = el('div', 'lhead');
    head.append(el('span', 'chev', isOpen ? '▾' : '▸'));
    const tt = el('span', 'ltitle', titleOf(l)); if (!isOpen) tt.title = l.text; head.append(tt);
    head.append(el('span', 'chip ' + (l.scope === 'all' ? 'all' : 'proj'), l.scope === 'all' ? 'All' : baseName(l.folder)));
    if (l.status === 'proposed' && l.flagged) { const f = el('span', 'chip flag', '⚑'); f.title = 'Flagged for you by ' + (l.flaggedBy || 'Team Lead'); head.append(f); }
    // an all-sessions lesson the Team Lead approved: it applies already; one click says the manager has read it
    if (l.status === 'approved' && l.check) {
      const k = el('button', 'lcheck', 'check'); k.title = 'The Team Lead approved this lesson for all sessions (or for a folder holding several projects). Read it (click the row), then click here to clear this mark.';
      k.onclick = async (ev) => { ev.stopPropagation(); if (!(await hq.lessonChecked(l.id))) toast('That lesson is gone.'); };
      head.append(k);
    }
    if (l.status === 'proposed') {
      const ok = el('button', 'lmini ok', '✓'); ok.title = 'Keep (approve)';
      ok.onclick = (ev) => { ev.stopPropagation(); decide(l.id, 'approved', KEPT); };
      const no = el('button', 'lmini no', '✕'); no.title = 'Reject (deletes it)';
      no.onclick = (ev) => { ev.stopPropagation(); confirmDelete(l, 'rejected'); };
      head.append(ok, no);
    }
    head.onclick = () => { if (open.has(l.id)) open.delete(l.id); else open.add(l.id); rerender(); };
    c.append(head);
    if (!isOpen) return c;
    c.append(el('div', 'ltext', l.text));
    const meta = el('div', 'lmeta');
    meta.append(el('span', 'chip ' + (l.scope === 'all' ? 'all' : 'proj'), l.scope === 'all' ? 'All sessions' : 'Only ' + baseName(l.folder)));
    const cc = el('span', 'chip lcat', catOf(l) + (l.categoryGuessed ? ' (guessed)' : ''));
    cc.title = l.categoryGuessed ? 'Claude HQ guessed this category from the lesson\'s words. Edit to change it.' : 'Category';
    meta.append(cc);
    if (l.scope === 'project' && l.folder) meta.append(el('span', 'lfolder', l.folder));
    meta.append(el('span', null, `${SRC[l.source] || l.source}${l.from ? ' · ' + l.from : ''} · ${when(l.createdAt)}`));
    if (l.promotedAt) meta.append(el('span', 'chip prom', '✓ in CLAUDE.md'));
    if (l.status === 'proposed' && l.flagged) meta.append(el('span', 'chip flag', '⚑ Flagged for you by ' + (l.flaggedBy || 'Team Lead')));
    c.append(meta);
    if (l.status === 'proposed' && l.flagged && l.flagNote) c.append(el('div', 'lwhy lflag', `${l.flaggedBy || 'Team Lead'}'s note: ${l.flagNote}`));
    if (l.status === 'approved' && l.decidedBy) {
      const d = el('div', 'ldecided' + (l.decidedBy !== 'manager' ? ' bylead' : ''), `Approved by ${l.decidedBy === 'manager' ? 'you' : l.decidedBy}${l.decidedVia ? ' on the ' + l.decidedVia : ''} · ${when(l.decidedAt)}${l.decisionNote ? ' — ' + l.decisionNote : ''}`);
      c.append(d);
    }
    // category and scope changes (Team Lead's lessons_update, or the manager's Edit), newest last
    for (const h of (l.history || []).slice(-5)) c.append(el('div', 'lwhy lhist', `Changed by ${h.by === 'manager' ? 'you' : h.by} · ${when(h.at)}: ${h.change}`));
    if (l.context) c.append(el('div', 'lwhy', 'On: ' + l.context));
    if (l.why) c.append(el('div', 'lwhy', 'Why: ' + l.why));
    // a merge waiting for a decision names what it replaces; once approved, the replaced lessons are deleted and only
    // their titles stay (mergedFrom)
    if (l.status === 'proposed' && l.replaces && l.replaces.length) {
      const m = el('div', 'lwhy', 'Merges and replaces: ');
      for (const id of l.replaces) { const r = all().find((x) => x.id === id); m.append(el('div', 'lrep', '• ' + (r ? r.text : id + ' (already deleted)'))); }
      c.append(m);
    }
    if (l.mergedFrom && l.mergedFrom.length) {
      const m = el('div', 'lwhy', `Merged from ${l.mergedFrom.length} lesson${l.mergedFrom.length > 1 ? 's' : ''}: `);
      for (const t of l.mergedFrom) m.append(el('div', 'lrep', '• ' + t));
      c.append(m);
    }
    const act = el('div', 'lact');
    const B = (label, fn, cls) => { const b = el('button', cls || null, label); b.onclick = fn; act.append(b); return b; };
    if (l.status === 'proposed') {
      B('✓ Keep', () => decide(l.id, 'approved', KEPT), 'primary');
      B('Edit', () => { editing = l.id; focusForm = 'edit:' + l.id; drafts.delete(focusForm); rerender(); });
      B('Reject', () => confirmDelete(l, 'rejected')).title = 'Deletes it';
    } else if (l.status === 'approved') {
      B('Edit', () => { editing = l.id; focusForm = 'edit:' + l.id; drafts.delete(focusForm); rerender(); });
      if (!l.promotedAt) {
        if (confirmId === l.id) {
          act.append(el('span', 'lconfirm', `Append to ${S.promoteFile}?`));
          B('Append', async () => { confirmId = null; const r = await hq.lessonPromote(l.id); toast(r.ok ? `Added to ${r.file}` : 'Could not promote: ' + r.error); rerender(); }, 'primary');
          B('Cancel', () => { confirmId = null; rerender(); });
        } else B('Promote to CLAUDE.md', () => { confirmId = l.id; rerender(); });
      }
      B('Retire', () => confirmDelete(l, 'retired')).title = 'Deletes it';
    }
    c.append(act);
    return c;
  }

  function render(box) {
    lastBox = box;
    // never wipe what the manager is typing
    const ae = document.activeElement;
    if (ae && box.contains(ae) && /^(TEXTAREA|INPUT|SELECT)$/.test(ae.tagName)) return;
    keepDrafts(box);
    const wrap = el('div', 'pbook');
    // the long explanation lives in a tooltip (ⓘ); the section itself stays one line per lesson
    const top = el('div', 'ltop');
    const info = el('span', 'linfo', 'ⓘ');
    info.title = 'Lessons the team learns from your 👍/👎 on board cards, from workers\' self-reviews and from the Team Lead\'s reviews. Nothing applies until it is approved: the Team Lead approves or rejects most proposals itself and flags the ones that change the system for you; you can decide any of them, and edit or retire any approved lesson. Reject and Retire delete a lesson.\n\nEvery ' + ((S && S.compactEvery) || 10) + ' approvals the Team Lead compacts the Playbook by itself: it merges overlapping lessons of the same scope and folder into one, keeping every instruction, and approves the merge; the lessons it replaces are deleted. Approved lessons go into new sessions\' instructions (for a worker, the ones for its folder); running sessions read newer ones with lessons_read.\n\nStored in lessons.json next to the app\'s state (readable copy: playbook.md). "Promote to CLAUDE.md" appends a lesson to ' + S.promoteFile + ', only when you click it.\n\nClick a lesson to see all of it.';
    const addB = el('button', adding ? null : 'primary', adding ? 'Cancel' : '+ Add lesson');
    addB.onclick = () => { adding = !adding; drafts.delete('add'); if (adding) focusForm = 'add'; rerender(); };
    top.append(info, el('span', 'grow'), addB);
    wrap.append(top);

    // flagged ones first: the Team Lead left these to the manager (they change the system)
    const flagged = pending().filter((l) => l.flagged), pend = pending().filter((l) => !l.flagged);
    if (flagged.length) {
      wrap.append(el('h3', 'lflagged', `⚑ Flagged for you (${flagged.length})`));
      for (const l of flagged.slice().reverse()) wrap.append(card(l));
    }
    wrap.append(el('h3', null, `Waiting for a decision (${pend.length})`));
    if (!pend.length) wrap.append(el('div', 'lempty', 'Nothing waiting.'));
    for (const l of pend.slice().reverse()) wrap.append(card(l));

    const ap = all().filter((l) => l.status === 'approved');
    wrap.append(el('h3', null, `Approved (${ap.length})`));
    const checks = ap.filter((l) => l.check).length;
    if (checks > 1) {
      // the "check" badges: lessons the Team Lead approved for every session, waiting for the manager's look
      const c = el('div', 'lchecks');
      c.append(el('span', null, `${checks} lessons the Team Lead approved wait for your look (check badge).`));
      const all = el('button', null, 'Mark all as read');
      all.onclick = async () => { const n = await hq.lessonsCheckedAll(); toast(n ? `Marked ${n} as read.` : 'Nothing marked.'); };
      c.append(all); wrap.append(c);
    }
    if (ap.length > 1) {
      // the Team Lead also does this by itself after every compactEvery approvals; this asks it now
      const b = el('div', 'lbanner');
      const every = S.compactEvery || 10, since = S.lessonsSinceCompact || 0;
      b.append(el('span', 'lbtext', `The Team Lead merges overlapping lessons by itself after every ${every} approvals (${since} so far).`));
      const a = el('button', null, 'Ask the Team Lead to merge now');
      a.onclick = () => { hq.lessonAskMerge(); toast('Asked the Team Lead. It merges overlapping lessons and approves the merges itself; the lessons it replaces are deleted.'); };
      b.append(a); wrap.append(b);
    }
    // approved lessons under their category headings (fixed order), newest first inside each
    const byNew = (x, y) => (y.decidedAt || y.createdAt || 0) - (x.decidedAt || x.createdAt || 0);
    for (const cat of CATS()) {
      const items = ap.filter((l) => catOf(l) === cat).sort(byNew);
      if (!items.length) continue;
      const h = el('h4', 'lcathead'); h.append(el('span', null, cat), el('span', 'lcount', String(items.length)));
      wrap.append(h);
      for (const l of items) wrap.append(card(l));
    }

    // add a lesson yourself (you wrote it, so it is approved straight away); folded behind + Add lesson
    const add = el('div', 'ladd'); add.dataset.form = 'add';
    const ta = el('textarea'); ta.rows = 2; ta.placeholder = 'Write a lesson yourself, e.g. "Run the tests before reporting done."';
    const sc = scopeSelect(null);
    useDraft('add', ta, 'text'); useDraft('add', sc, 'scope');
    const b = el('button', 'primary', 'Add lesson');
    b.onclick = async () => {
      if (!ta.value.trim()) return;
      const r = await hq.lessonPropose({ text: ta.value, ...scopeOf(sc.value), source: 'manager', from: '', approved: true });
      if (!r.ok) toast(r.error); else { ta.value = ''; ta.blur(); drafts.delete('add'); adding = false; rerender(); }
    };
    const row = el('div', 'lact'); row.append(sc, el('span', 'grow'), b);
    add.append(ta, row);
    if (adding) { top.after(add); if (focusForm === 'add') { focusForm = null; setTimeout(() => ta.focus(), 0); } }

    box.replaceChildren(wrap);
  }
  function rerender() { if (lastBox && panelShows('playbook')) { const ae = document.activeElement; if (ae && lastBox.contains(ae)) ae.blur(); render(lastBox); } }

  registerSection('playbook', { render, box: document.querySelector('#pbView') });
})();
