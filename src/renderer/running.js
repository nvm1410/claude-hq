/* Running: its own section in the side panel (the stopwatch icon) listing everything that keeps running on its
   own outside a chat, with its status. Sessions keep it current with running_upsert; the manager edits it by hand
   here. Every change arrives with the normal state push, so the list updates live. */
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
  const KINDS = ['cloud routine', 'Netlify scheduled function', 'cron', 'Windows task', 'VPS', 'bot', 'process', 'service', 'wallet', 'other'];
  const STATUSES = ['running', 'paused', 'stopped', 'cancelled', 'unknown'];
  const LABEL = { running: 'Running', paused: 'Paused', stopped: 'Stopped', cancelled: 'Cancelled', unknown: 'Unknown' };
  const GROUPS = [
    { key: 'running', title: 'Running', has: ['running'] },
    { key: 'paused', title: 'Paused', has: ['paused'] },
    { key: 'unknown', title: 'Not checked / unknown', has: ['unknown'] },
    { key: 'ended', title: 'Stopped', has: ['stopped', 'cancelled'], collapsed: true },
  ];
  // the few words shown on a piece's folded row: its own `short` (running_upsert), else its schedule boiled down
  // (common cron lines in words, otherwise the first clause), else where it runs
  function shortOf(p) {
    if (p.short) return p.short;
    const s = cronWords(p.schedule) || firstClause(p.schedule) || firstClause(p.where);
    if (s.length <= 34) return s;
    const c = s.slice(0, 33), sp = c.lastIndexOf(' ');
    return (sp > 20 ? c.slice(0, sp) : c).replace(/[\s,.:;]+$/, '') + '…';
  }
  // the first clause, without (parentheses); a very short head ("No cron.", "Crons:") keeps what follows
  function firstClause(t) {
    const s = String(t || '').replace(/\s*\([^)]*\)/g, '').trim();
    const re = /\n|; |: | — | - |\. /g;
    let m, cut = s.length;
    while ((m = re.exec(s))) if (m.index >= 8) { cut = m.index; break; }
    const r = s.slice(0, cut).trim().replace(/[.,:;]+$/, '');
    return /^(n\/a|none)$/i.test(r) ? '' : r;
  }
  function cronWords(t) {
    const m = String(t || '').trim().match(/^(\S+) (\S+) \* \* \*(?:\s|$)/); if (!m) return '';
    const [, mi, hr] = m, p2 = (x) => String(x).padStart(2, '0');
    if (/^\*\/\d+$/.test(mi) && hr === '*') return `every ${mi.slice(2)} min`;
    if (/^\d+(,\d+)+$/.test(mi) && hr === '*') return `every ${60 / mi.split(',').length} min`;
    if (/^\d+$/.test(mi) && hr === '*') return 'hourly';
    if (/^\d+$/.test(mi) && /^\d+$/.test(hr)) return `daily ${p2(hr)}:${p2(mi)} UTC`;
    return '';
  }
  let editing = null;          // piece id being edited, or 'new'
  let statusFor = null;        // { id, to } while asking why a status changes
  const open = new Set();      // pieces whose details are shown
  const hist = new Set();      // pieces whose history is shown
  let showEnded = false, lastBox = null, dirty = false, lastSig = '';
  // what the manager typed in the open form (or the "why" box), kept across re-renders until Save or Cancel
  let draft = null;            // { key: editing id or 'why:<id>', values: { field: value } }
  let focusForm = null;        // the form to focus once, right after it was opened
  function keepDraft(box) {
    const f = box && box.querySelector('.rform, .rwhy'); if (!f) return;
    // only a form that is still open: Save / Cancel re-render with the old form still on screen
    if (f.dataset.form !== String(editing) && !(statusFor && f.dataset.form === 'why:' + statusFor.id)) return;
    const values = {}; for (const i of f.querySelectorAll('[data-k]')) values[i.dataset.k] = i.value;
    draft = { key: f.dataset.form, values };
  }
  const draftFor = (key) => (draft && draft.key === key ? draft.values : null);

  const all = () => (S && S.running) || [];
  const when = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

  function folders(cur) {
    const set = new Map();
    if (cur) set.set(cur.toLowerCase(), cur);
    for (const p of all()) if (p.project) set.set(p.project.toLowerCase(), p.project);
    for (const t of (S ? S.tabs : [])) set.set(t.cwd.toLowerCase(), t.cwd);
    return [...set.values()];
  }

  // ------------------------------------------------------------ edit form (new piece or existing)
  function form(p) {
    const f = el('div', 'rform');
    const isNew = !p; p = p || { kind: 'other', status: 'running' };
    const key = isNew ? 'new' : p.id; f.dataset.form = key;
    const d = draftFor(key) || {};
    const inputs = {};
    const row = (label, node, wide) => { const r = el('label', 'rrow' + (wide ? ' wide' : '')); r.append(el('span', null, label), node); f.append(r); return node; };
    const text = (k, ph, area) => { const i = el(area ? 'textarea' : 'input'); if (area) i.rows = 2; i.value = d[k] ?? p[k] ?? ''; i.placeholder = ph || ''; i.dataset.k = k; inputs[k] = i; return i; };
    const sel = (k, opts) => { const s = el('select'); for (const o of opts) s.append(new Option(LABEL[o] || o, o)); s.value = d[k] || p[k] || opts[0]; s.dataset.k = k; inputs[k] = s; return s; };
    row('Name', text('name', 'e.g. Price report morning run'), true);
    row('Kind', sel('kind', KINDS));
    row('Status', sel('status', STATUSES));
    const proj = text('project', 'project folder');
    const dl = el('datalist'); dl.id = 'rfolders'; for (const x of folders(p.project)) dl.append(new Option(x)); proj.setAttribute('list', 'rfolders');
    row('Project', proj, true); f.append(dl);
    row('Where', text('where', 'machine / provider / URL, and its id (trigger id, site id, wallet address)', true), true);
    row('Schedule', text('schedule', 'e.g. daily 01:30 UTC, every 15 min, always on'));
    row('Short', text('short', 'a few words for the list (optional), e.g. every 15 min'));
    row('Cost', text('cost', 'e.g. ~$0.40/day, EUR 1/month'));
    row('How to check', text('check', 'a read-only command, dashboard URL or log', true), true);
    row('How to pause / stop', text('stop', '', true), true);
    row('Notes', text('notes', '', true), true);
    const why = row(isNew ? 'Why (optional)' : 'Reason for the change (optional)', text('reason', isNew ? 'what it is for' : 'e.g. paused: costs too much'), true);
    why.value = d.reason || '';
    const act = el('div', 'lact');
    const cancel = el('button', null, 'Cancel'); cancel.onclick = () => { draft = null; editing = null; rerender(true); };
    const save = el('button', 'primary', isNew ? 'Add' : 'Save');
    save.onclick = async () => {
      const out = {}; for (const [k, i] of Object.entries(inputs)) out[k] = i.value;
      if (!out.name.trim()) { toast('Give it a name.'); inputs.name.focus(); return; }
      if (!isNew) out.id = p.id;
      const r = await hq.runningUpsert(out);
      if (!r.ok) { toast(r.error); return; }
      draft = null; editing = null; open.add(r.id); rerender(true);
      toast(isNew ? 'Added to Running.' : 'Saved.');
    };
    f.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel.click(); } if (e.key === 'Enter' && e.ctrlKey) save.click(); };
    act.append(el('span', 'grow'), cancel, save);
    f.append(act);
    if (focusForm === key) { focusForm = null; setTimeout(() => inputs.name.focus(), 0); }
    return f;
  }

  // ------------------------------------------------------------ one piece
  function card(p) {
    if (editing === p.id) { const c = el('div', 'rpiece editing'); c.append(form(p)); return c; }
    // folded (default): name, status chip and a few words on when / where; a click unfolds the rest
    const isOpen = open.has(p.id) || (statusFor && statusFor.id === p.id);
    const c = el('div', 'rpiece st-' + p.status + (isOpen ? ' open' : ' folded'));
    const head = el('div', 'rhead');
    const tg = el('span', 'rtog', isOpen ? '▾' : '▸');
    const nm = el('span', 'rname', p.name); if (!isOpen) nm.title = p.name;
    const sh = el('span', 'rshort', isOpen ? '' : shortOf(p)); if (!isOpen && p.schedule) sh.title = p.schedule;
    head.append(tg, nm, sh, el('span', 'rstat st-' + p.status, LABEL[p.status] || p.status));
    head.onclick = () => { if (open.has(p.id)) open.delete(p.id); else open.add(p.id); rerender(true); };
    c.append(head);
    if (!isOpen) return c;
    const sub = el('div', 'rsub');
    sub.append(el('span', null, p.kind || 'other'));
    c.append(sub);
    const det = el('div', 'rdet');
    const line = (k, v) => { if (!v) return; const r = el('div', 'rline'); r.append(el('span', 'rk', k), el('span', 'rv', v)); det.append(r); };
    line('Project', p.project); line('Where', p.where); line('Schedule', p.schedule); line('Cost', p.cost);
    line('Check', p.check); line('Pause / stop', p.stop); line('Notes', p.notes);
    line('Updated', `${when(p.updatedAt)} by ${p.updatedBy}` + (p.createdBy ? ` · added by ${p.createdBy}` : ''));
    c.append(det);
    // status change: pick a status, then say why (optional for the manager)
    if (statusFor && statusFor.id === p.id) {
      const box = el('div', 'rwhy'); box.dataset.form = 'why:' + p.id;
      const inp = el('input'); inp.placeholder = `Why ${LABEL[statusFor.to].toLowerCase()}? (optional, kept in the history)`;
      inp.dataset.k = 'reason'; inp.value = (draftFor('why:' + p.id) || {}).reason || '';
      const ok = el('button', 'primary', 'Set ' + LABEL[statusFor.to]);
      const no = el('button', null, 'Cancel');
      ok.onclick = async () => { const to = statusFor.to; statusFor = null; draft = null; const r = await hq.runningUpsert({ id: p.id, status: to, reason: inp.value }); if (!r.ok) toast(r.error); rerender(true); };
      no.onclick = () => { statusFor = null; draft = null; rerender(true); };
      inp.onkeydown = (e) => { if (e.key === 'Enter') ok.click(); if (e.key === 'Escape') { e.stopPropagation(); no.click(); } };
      box.append(inp, ok, no); c.append(box);
      if (focusForm === 'why:' + p.id) { focusForm = null; setTimeout(() => inp.focus(), 0); }
    }
    const act = el('div', 'lact');
    const B = (label, fn, cls, title) => { const b = el('button', cls || null, label); b.onclick = fn; if (title) b.title = title; act.append(b); return b; };
    const st = el('select', 'rsel'); st.title = 'Change the status';
    st.append(new Option('Set status…', ''));
    for (const s of STATUSES) if (s !== p.status) st.append(new Option(LABEL[s], s));
    st.onchange = () => { if (st.value) { statusFor = { id: p.id, to: st.value }; focusForm = 'why:' + p.id; draft = null; editing = null; rerender(true); } };
    act.append(st);
    B('Edit', () => { editing = p.id; focusForm = p.id; draft = null; statusFor = null; rerender(true); });
    B(`History (${(p.history || []).length})`, () => { if (hist.has(p.id)) hist.delete(p.id); else hist.add(p.id); rerender(true); });
    B('Ask Team Lead to check', () => { hq.runningAsk(p.id); toast('Asked the Team Lead to check it (read-only) and update the entry.'); }, null, 'The Team Lead checks the real state without changing anything, and updates this entry');
    act.append(el('span', 'grow'));
    B('Delete', async () => {
      const ok = await modal(`Delete "${p.name}" from Running?`, 'Only the entry in this list is deleted, with its history. The piece itself is not stopped or changed. To record that it ended, set its status to Stopped or Cancelled instead.', ['Delete entry', 'Cancel']);
      if (ok === 0) { await hq.runningRemove(p.id); toast('Deleted from Running.'); }
    }, 'rdel');
    c.append(act);
    if (hist.has(p.id)) {
      const h = el('div', 'rhist');
      const list = (p.history || []).slice().reverse();
      if (!list.length) h.append(el('div', 'lempty', 'No changes recorded.'));
      for (const x of list) {
        const r = el('div', 'rhrow');
        r.append(el('span', 'rhw', when(x.at)), el('span', 'rhb', x.by || ''),
          el('span', 'rhs', x.from && x.from !== x.to ? `${LABEL[x.from] || x.from} → ${LABEL[x.to] || x.to}` : (x.from ? 'note' : 'added as ' + (LABEL[x.to] || x.to))),
          el('span', 'rhy', x.why || ''));
        h.append(r);
      }
      c.append(h);
    }
    return c;
  }

  function render(box) {
    lastBox = box;
    // never wipe what the manager is typing or choosing; a change that arrives meanwhile shows when they are done
    const ae = document.activeElement;
    if (ae && box.contains(ae) && /^(TEXTAREA|INPUT|SELECT)$/.test(ae.tagName)) { dirty = true; return; }
    if (editing || statusFor) { if (box.querySelector('.rform, .rwhy')) { dirty = true; return; } }
    dirty = false;
    // state pushes for other reasons (a session's status, a note) must not rebuild the list under the mouse
    const sig = JSON.stringify([all(), editing, statusFor, showEnded, [...open], [...hist]]);
    if (sig === lastSig && box.firstChild && box.firstChild.classList.contains('running')) return;
    lastSig = sig;
    const keep = box.scrollTop;
    const wrap = el('div', 'pbook running');
    const top = el('div', 'rtop');
    // the long explanation lives in a tooltip (ⓘ); the list itself is one line per piece
    const info = el('span', 'linfo', 'ⓘ');
    info.title = 'Everything that keeps running on its own outside a chat: cloud routines, scheduled functions, cron and Windows tasks, servers, bots, paid services and funded wallets. Sessions record what they set up, pause, stop or cancel (running_upsert); you can edit it here too.\n\nStored in running.json next to the app\'s state. Deleting an entry never stops the piece itself.\n\nClick a piece to see where it runs, how to check it and how to stop it.';
    top.append(info, el('span', 'grow'));
    const add = el('button', 'primary', '+ Add'); add.onclick = () => { editing = 'new'; focusForm = 'new'; draft = null; statusFor = null; rerender(true); };
    const askAll = el('button', null, 'Ask Team Lead to check all');
    askAll.title = 'The Team Lead checks every piece read-only and updates the list';
    askAll.onclick = () => { hq.runningAsk(null); toast('Asked the Team Lead to check every piece (read-only) and update the list.'); };
    top.append(askAll, add);
    wrap.append(top);
    if (editing === 'new') { const c = el('div', 'rpiece editing'); c.append(form(null)); wrap.append(c); }
    // within a group, pieces of the same project sit together (no project last), then by name
    const proj = (p) => (p.project ? baseName(p.project).toLowerCase() : '');
    const pieces = all().slice().sort((a, b) => (!a.project - !b.project) || proj(a).localeCompare(proj(b)) || a.name.localeCompare(b.name));
    if (!pieces.length && editing !== 'new') wrap.append(el('div', 'lempty', 'Nothing recorded yet.'));
    for (const g of GROUPS) {
      const list = pieces.filter((p) => g.has.includes(p.status));
      if (!list.length) continue;
      const shut = g.collapsed && !showEnded;
      const h = el('h3', g.collapsed ? 'lold' : null, `${g.collapsed ? (shut ? '▸ ' : '▾ ') : ''}${g.title} (${list.length})`);
      if (g.collapsed) h.onclick = () => { showEnded = !showEnded; rerender(true); };
      wrap.append(h);
      if (!shut) for (const p of list) wrap.append(card(p));
    }
    box.replaceChildren(wrap);
    box.scrollTop = keep;
  }
  function rerender(force) {
    if (!lastBox || !panelShows('running')) return;
    if (force) { const ae = document.activeElement; if (ae && lastBox.contains(ae)) ae.blur(); dirty = false; }
    renderNow();
  }
  function renderNow() {
    const box = lastBox; if (!box) return;
    // bypass the "editing" guard when the form itself asked for the re-render
    const e = editing, s = statusFor;
    keepDraft(box); // a re-render for another reason (a click elsewhere in the list) keeps what was typed
    if (box.querySelector('.rform, .rwhy') && (e || s)) { box.replaceChildren(); }
    render(box);
  }
  // a change that arrived while the manager was typing shows once they leave the field
  document.addEventListener('focusout', () => setTimeout(() => {
    if (!dirty || !lastBox || !panelShows('running')) return;
    const ae = document.activeElement;
    if (ae && lastBox.contains(ae)) return;
    if (!editing && !statusFor) render(lastBox);
  }, 0));

  registerSection('running', { render, box: document.querySelector('#runView') });
})();
