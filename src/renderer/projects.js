// The projects (since 0.24.0): the list in the side panel, and a project's page over the terminal. What they show is worked
// out in main (src/project-view.js); here it is only drawn. The page lies over the terminals, so none changes its size.
// It closes with its ✕, Esc, or when a terminal is asked for (focusTerm in app.js calls Projects.toTerminal).
(function () {
  const list = $('#prView'), QUIET = '2 weeks';
  let open = null, box = null, back = null, showQuiet = false, pressed = false, dirty = false, listKey = '', pageKey = '', escDown = false;
  const openFolds = new Set(); // names of the unfolded rows, the same for every project
  const all = () => (S && S.projects) || [];
  const cur = () => all().find((p) => p.id === open) || null;
  const mins = (at) => { const m = Math.max(0, Math.round((Date.now() - at) / 60_000)); return m < 1 ? 'just now' : m < 60 ? m + ' min' : m < 1440 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' d'; };
  const since = (at) => { const m = mins(at), d = /^(\d+) d$/.exec(m); return m === 'just now' ? m : d ? `${d[1]} day${d[1] === '1' ? '' : 's'} ago` : m + ' ago'; };
  const day = (at) => { const d = new Date(at), t = new Date(); return d.toDateString() === t.toDateString() ? 'today' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === t.getFullYear() ? {} : { year: 'numeric' }) }); };
  const button = (text, tip, go) => { const b = h('button', null, text); b.title = tip; b.onclick = (e) => { e.stopPropagation(); go(b); }; return b; };
  const toTab = (id) => { hq.activate(id); setTimeout(() => focusTerm(id), 30); };

  // ------------------------------------------------------------ the list
  function drawList() {
    const ps = all(), few = ps.filter((p) => !p.quiet), quiet = ps.filter((p) => p.quiet), out = [];
    const row = (p) => {
      const r = h('button', 'prow' + (p.id === open ? ' on' : '')), work = p.work.length; r.dataset.id = p.id;
      r.append(h('span', 'n', p.name));
      if (p.asks) r.append(h('span', 'cnt', String(p.asks)));
      if (p.ready) r.append(h('span', 'cnt r', String(p.ready)));
      const m = work ? `${work} at work` : p.asks || p.ready || !p.lastAt ? '' : mins(p.lastAt); if (m) r.append(h('span', 'm', m));
      r.title = [p.name, p.asks && `${p.asks} for you`, p.ready && `${p.ready} ready for review`, work && `${work} at work`, ...p.folders].filter(Boolean).join('\n');
      r.setAttribute('aria-current', String(p.id === open));
      r.onclick = () => (p.id === open ? close() : show(p.id));
      return r;
    };
    out.push(...few.map(row));
    if (quiet.length) {
      const b = h('button', 'more', `${showQuiet ? '▾' : '▸'} ${quiet.length} more, quiet for ${QUIET}`); b.setAttribute('aria-expanded', String(showQuiet));
      b.onclick = () => { showQuiet = !showQuiet; draw(true); }; out.push(b);
      if (showQuiet) out.push(...quiet.map(row));
    }
    if (!out.length) out.push(h('div', 'more', 'No projects yet. A folder shows here once a session works in it.'));
    const f = list.contains(document.activeElement) && document.activeElement.dataset.id, top = list.scrollTop;
    list.replaceChildren(...out); list.scrollTop = top;
    if (f) { const e = [...list.querySelectorAll('.prow')].find((x) => x.dataset.id === f); if (e) e.focus({ preventScroll: true }); }
  }

  // ------------------------------------------------------------ the page
  const KIND = { prompt: ['q', 'Answer'], question: ['q', 'Question'], ready: ['r', 'Ready'], todo: ['', 'To do'] };
  function waitRow(w) {
    const [cls, name] = KIND[w.k], r = h('div', 'it ' + cls), b = h('div', 'b'), t = withLinks(h('div', 't'), w.text);
    b.append(t);
    if (w.yes) { const y = h('div', 's yes'); y.append(h('b', null, 'With your yes: ')); withLinks(y, w.yes); b.append(y); }
    const s = h('div', 's');
    for (const l of w.links || []) { const a = h('a', null, l.label); a.title = l.url; a.onclick = (e) => { e.stopPropagation(); hq.openUrl(l.url, 'project page'); }; s.append(a, ' · '); }
    s.append([w.facts, w.who, w.project, w.k === 'todo' && w.at ? 'added ' + day(w.at) : w.at ? mins(w.at) : ''].filter(Boolean).join(' · '));
    b.append(s);
    r.append(h('span', 'k', w.optional ? 'Optional' : name), b);
    if (w.k === 'todo') r.append(button('Done', 'Tick it off your to-do list. The Team Lead is told.', async (x) => { x.disabled = true; const a = await hq.todoDo('tick', w.todo, true, w.text); if (!a || !a.ok) { x.disabled = false; toast((a && a.error) || 'That did not work.'); } else toast('Done. The Team Lead is told. ', 'Undo', () => hq.todoDo('tick', w.todo, false)); }));
    else if (w.tab) r.append(button('Open tab', 'Open that session', () => toTab(w.tab)));
    return r;
  }
  function workRow(w) {
    const r = h('div', 'it w'), b = h('div', 'b'), d = h('span', 'dot ' + (w.limit ? 'paused' : 'working'));
    b.append(h('div', 't', w.name), h('div', 's', [w.text, w.limit ? limitLine({ limit: w.limit }) : '', w.also.length ? 'also works in ' + w.also.join(', ') : ''].filter(Boolean).join(' · ')));
    r.append(d, b); if (w.progress != null) r.append(h('span', 's', w.progress + ' %'));
    r.tabIndex = 0; r.title = 'Open its tab'; r.onclick = () => { if (!String(getSelection())) toTab(w.tab); };
    r.onkeydown = (e) => { if (e.key === 'Enter' && e.target === r) e.preventDefault(); }; r.onkeyup = (e) => { if (e.key === 'Enter' && e.target === r) toTab(w.tab); }; // on keyup: a held Enter must not reach the terminal
    return r;
  }
  // [left text, right text, quieter, what a click does]
  function foldRow(name, n, gist, rows) {
    const on = openFolds.has(name), f = h('div', 'fold'), t = h('button', 'fh'); t.dataset.fold = name; t.setAttribute('aria-expanded', String(on));
    t.append(h('span', 'c', on ? '▾' : '▸'), h('span', 'n', name), h('span', 'num', String(n))); if (!on) t.append(h('span', 'g', gist));
    t.onclick = () => { if (on) openFolds.delete(name); else openFolds.add(name); draw(true); };
    f.append(t);
    if (on) {
      const l = h('div', 'fl');
      for (const [a, z, y, go, tip] of rows) { const e = h('div', y ? 'y' : ''), x = go ? h('a', 'a', a) : h('span', 'a', a); if (go) { x.title = tip || ''; x.tabIndex = 0; x.onclick = () => go(); x.onkeyup = (ev) => { if (ev.key === 'Enter') go(); }; } e.append(x, h('span', 'z', z || '')); l.append(e); }
      f.append(l);
    }
    return f;
  }
  const RUN = { running: 'running', paused: 'paused', unknown: 'not checked' };
  function folds(p) {
    const out = [], first = (a, z) => a + (z ? ` (${z})` : '');
    if (p.prs) {
      const { rows, at, why } = p.prs, o = rows.filter((r) => r.open);
      const read = why ? `GitHub can't be read now (${why}).${at ? ` This is from ${since(at)}.` : ''}` : `Read from GitHub ${since(at)}.`;
      out.push(foldRow('Pull requests', at ? o.length : '–', why && !at ? read : o.length ? o.slice(0, 3).map((r) => `${r.number} ${r.text}`).join(', ') : 'none open',
        [...rows.map((r) => [`${r.number}  ${r.title}`, r.text + (r.at ? ' ' + day(r.at) : ''), !r.open, () => hq.openUrl(r.url, 'project page'), r.url]), [read, '', true]]));
    }
    if (p.running.length) {
      const bad = p.running.filter((r) => r.status !== 'running');
      out.push(foldRow('Keeps running', p.running.length, bad.length ? Object.entries(bad.reduce((o, r) => ({ ...o, [r.status]: (o[r.status] || 0) + 1 }), {})).map(([s, n]) => `${n} ${RUN[s] || s}`).join(', ') : 'all running',
        p.running.map((r) => [r.name, [r.status === 'running' ? '' : RUN[r.status] || r.status, r.text].filter(Boolean).join(' · '), r.status !== 'running', () => showSection('running'), 'Open Running'])));
    }
    // a session's words are shown as a session's words; "You" only for the manager's own clicks
    if (p.decisions.length) {
      const say = (d) => (d.kind === 'question' ? `${d.text} ${d.answer ? 'The session wrote: ' + d.answer : 'The answer was not written down.'}` : `You ${d.kind === 'ticked' ? 'ticked' : 'removed'}: "${d.text}"`);
      const when = (d) => (d.kind === 'question' ? 'a session asked, ' : 'your own click, ') + day(d.at); // a question's text can say anything
      out.push(foldRow('Decisions', p.decisions.length, first(say(p.decisions[0]), when(p.decisions[0])), p.decisions.map((d) => [say(d), when(d), d.kind === 'question' && !d.answer, null, d.who])));
    }
    if (p.files.length) out.push(foldRow('Files', p.files.length, first(p.files[0].name, day(p.files[0].at)), p.files.map((f) => [f.name, day(f.at), false, () => hq.openPath(f.path), f.path])));
    if (p.idle.length) out.push(foldRow('Open, at rest', p.idle.length, first(p.idle[0].name, p.idle[0].at ? day(p.idle[0].at) : ''), p.idle.map((x) => [x.name + (x.text ? ': ' + x.text : ''), x.at ? day(x.at) : '', false, () => toTab(x.tab), 'Open its tab'])));
    if (p.finished.length) out.push(foldRow('Finished lately', p.finished.length, first(p.finished[0].name, day(p.finished[0].at)), p.finished.map((x) => [x.name + (x.text ? ': ' + x.text : ''), day(x.at), !!x.closed, x.tab ? () => toTab(x.tab) : null, 'Open its tab'])));
    if (p.lessons.length) out.push(foldRow('Lessons', p.lessons.length, p.lessons[0].title, p.lessons.map((l) => [l.title, l.pending ? 'waits for a decision' : '', false, () => showSection('playbook'), 'Open the Playbook'])));
    if (p.keys.length) out.push(foldRow('Keys used', p.keys.length, p.keys.map((k) => k.name).join(', '), p.keys.map((k) => [k.name, '', false, () => showSection('keys'), 'Open Keys'])));
    return out;
  }
  function drawPage() {
    const p = cur(); if (!p) { close(); return; }
    const x = h('div', 'in'), head = h('div', 'ph'), names = p.folders.map((f) => base(f));
    const sub = h('span', 'sub', [names.length > 1 ? `${names.length} folders: ${names.join(', ')}` : names.length ? 'folder: ' + names[0] : '', p.lastAt ? `last work ${since(p.lastAt)}` : ''].filter(Boolean).join(' · ')); sub.title = p.folders.join('\n');
    const ask = button('Ask the Team Lead', 'Write to the Team Lead about this project', () => { const a = $('#askText'); if (!a.value.trim()) a.value = `About ${p.name}: `; a.focus(); a.setSelectionRange(a.value.length, a.value.length); });
    const shut = button('✕', 'Back to the terminal (Esc)', () => close(true)); shut.className = 'x'; shut.setAttribute('aria-label', 'Close this page');
    head.append(h('h1', null, p.name), sub, h('span', 'grow'), ...(p.id ? [ask] : []), shut); x.append(head);
    if (p.waits.length) x.append(h('h2', null, `Waits for you · ${p.waits.length}`), ...p.waits.map(waitRow));
    if (p.work.length) x.append(h('h2', null, `At work now · ${p.work.length}`), ...p.work.map(workRow));
    if (!p.waits.length && !p.work.length) x.append(h('div', 'none', 'Nothing waits for you, and nobody works here now.'));
    const fs = folds(p); if (fs.length) { const w = h('div', 'folds'); w.append(...fs); x.append(w); }
    const a = document.activeElement, in_ = box.contains(a), fold = in_ && a.dataset.fold, top = box.scrollTop;
    box.replaceChildren(x); box.scrollTop = top;
    if (in_) { const e = fold && [...box.querySelectorAll('.fh')].find((f) => f.dataset.fold === fold); (e || box).focus({ preventScroll: true }); }
  }
  // minute: the page says "4 min ago", so it is drawn again when the minute changes
  function draw(force) {
    if (pressed && !force) { dirty = true; return; } // an element replaced between mouse down and up loses the click
    dirty = false;
    const minute = Math.floor(Date.now() / 60_000), lk = JSON.stringify([all().map((p) => [p.id, p.name, p.asks, p.ready, p.work.length, p.quiet, p.folders]), open, minute]);
    if (force || lk !== listKey) { listKey = lk; drawList(); }
    if (!box) return;
    const pk = JSON.stringify([cur(), minute]);
    if (force || pk !== pageKey) { pageKey = pk; drawPage(); }
  }
  function show(id) {
    if (!box) {
      back = rememberFocus(); box = h('div'); box.id = 'proj'; box.tabIndex = -1; box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Project');
      $('#terms').append(box);
    } else if (open !== id) box.scrollTop = 0;
    open = id; hq.projectLook(id); draw(true); box.focus({ preventScroll: true });
  }
  function close(refocus) {
    if (!box) return;
    const b = back; box.remove(); box = null; open = null; back = null; pageKey = ''; draw(true);
    if (refocus && b) b();
  }
  for (const [ev, on] of [['pointerdown', true], ['pointerup', false], ['pointercancel', false]]) addEventListener(ev, (e) => {
    if (on) { pressed = !!(e.target.closest && e.target.closest('#proj, #prView')); return; }
    if (pressed) setTimeout(() => { pressed = false; if (dirty) draw(); }, 0); // after the click
  }, true);
  // Esc acts when the key is let go, and only when it was pressed on the page
  addEventListener('keydown', (e) => { if (e.key === 'Escape') escDown = !!box && box.contains(document.activeElement); }, true);
  addEventListener('keyup', (e) => { if (e.key === 'Escape' && escDown) { escDown = false; if (box && box.contains(document.activeElement)) close(true); } }, true);
  setInterval(() => { if (box && !document.hidden) hq.projectLook(open); if (S && (box || panelShows('projects'))) draw(); }, 20_000);
  window.Projects = { draw, show, close, isOpen: () => !!box, current: () => open, toTerminal: () => { if (box) close(); } };
  registerSection('projects', { render: () => draw(), box: list });
})();
