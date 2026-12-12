// "Your to-do list" at the top of the Team Lead tab: what only the manager can do. Three kinds of lines:
// - a session that waits at a Claude Code prompt (src/prompt-watch.js), with the prompt's text and "Go to it". The
//   manager answers it in that session's own terminal: nothing here answers a prompt;
// - what a board card says it needs from the manager: it goes away when the card no longer does;
// - items the Team Lead added (src/todos.js), with a checkbox.
// It folds to one line, and it takes its room from the Team Lead's terminal only: it never covers it, and no other
// terminal changes size when the panel does.
(() => {
  const box = h('div', 'hidden'); box.id = 'todo';
  const head = h('button', 'thead'), body = h('div', 'tbody');
  box.append(head, body);
  $('#terms').append(box);
  head.onclick = () => { LAY.todoFolded = !LAY.todoFolded; saveLayout(); draw(true); head.blur(); focusTerm(S.activeTabId); };

  const lead = () => S.tabs.find((t) => t.role === 'lead');
  const nameOf = (t) => (t.role === 'lead' ? '★ ' : t.role === 'assistant' ? '◆ ' : '') + t.name;
  // by keyboard: act when the key is let go, or a held Enter would go on into that terminal and answer its prompt
  function goButton(text, title, tabId) {
    const b = h('button', 'go', text); b.title = title;
    const go = () => { hq.activate(tabId); setTimeout(() => { const x = terms.get(tabId); if (x) x.term.scrollToBottom(); }, 150); };
    let down = false;
    b.onclick = (e) => { if (e.detail > 0) go(); };
    b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); down = true; } };
    b.onkeyup = (e) => { if (down && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); down = false; go(); } };
    return b;
  }
  function row(cls, ...parts) { const r = h('div', 'trow ' + cls); r.append(...parts); return r; }

  function data() {
    const tab = (id) => S.tabs.find((t) => t.id === id);
    return {
      prompts: (S.prompts || []).filter((p) => tab(p.tabId)).map((p) => ({ ...p, tab: tab(p.tabId) })),
      needs: S.tabs.filter((t) => (S.board[t.id] || {}).needs).map((t) => ({ tab: t, text: S.board[t.id].needs, at: S.board[t.id].updatedAt })),
      items: S.todos || [],
    };
  }
  let key = '', busy = new Set(); // ids ticked just now, waiting for main
  function draw(force) {
    const l = lead();
    box.classList.toggle('hidden', !l);
    box.classList.toggle('on', !!l && S.activeTabId === l.id);
    if (!l) return place();
    const d = data(), folded = !!LAY.todoFolded, empty = !d.prompts.length && !d.needs.length && !d.items.length;
    const k = JSON.stringify([folded, d.prompts.map((p) => [p.tabId, p.tab.name, p.text, p.options, p.since]), d.needs.map((n) => [n.tab.id, n.tab.name, n.text]),
      d.items.map((x) => [x.id, x.text, x.project, x.session, [...busy].includes(x.id)]), S.tabs.map((t) => t.id), Math.floor(Date.now() / 60e3)]);
    if (k === key && !force) return place();
    key = k;
    for (const id of busy) if (!d.items.some((x) => x.id === id)) busy.delete(id);
    head.replaceChildren(h('span', 'chev', empty ? '' : folded ? '▸' : '▾'), h('span', 'ttl', 'Your to-do list'));
    if (d.prompts.length) head.append(h('span', 'cnt wait', d.prompts.length === 1 ? `${d.prompts[0].tab.name} waits for your answer` : `${d.prompts.length} sessions wait for your answer`));
    const n = d.needs.length + d.items.length;
    head.append(h('span', 'cnt', n ? `${n} to do` : d.prompts.length ? '' : 'nothing for you right now'));
    head.title = empty ? 'What only you can do shows here: items from the Team Lead, what board cards need from you, and sessions waiting at a prompt.' : folded ? 'Show the list' : 'Fold the list';
    head.setAttribute('aria-expanded', String(!folded && !empty));
    const keep = body.scrollTop;
    body.replaceChildren();
    body.classList.toggle('hidden', folded || empty);
    for (const p of d.prompts) {
      const t = h('div', 'tt'), who = h('div', 'twho', `${nameOf(p.tab)} waits for your answer`);
      who.append(h('span', 'tmeta', ' · ' + ago(p.since)));
      const q = h('div', 'tq', p.text); q.title = p.text;
      t.append(who, q);
      if (p.options && p.options.length) t.append(h('div', 'topts', p.options.join('   ')));
      body.append(row('wait', t, goButton('Go to it', 'Open that session at its prompt. You answer it there.', p.tabId)));
    }
    for (const x of d.needs) {
      const t = h('div', 'tt'), txt = h('div', 'ttext'); withLinks(txt, x.text);
      t.append(txt, h('div', 'tmeta', `from ${nameOf(x.tab)}'s card · ${ago(x.at)}`));
      body.append(row('need', h('span', 'tic', '!'), t, goButton('Open', 'Open that session. This line goes away when its card no longer needs anything.', x.tab.id)));
    }
    for (const x of d.items) {
      const c = h('input'); c.type = 'checkbox'; c.id = 'todo-' + x.id; c.checked = c.disabled = busy.has(x.id); c.title = 'Done: the Team Lead is told';
      c.onchange = () => {
        busy.add(x.id); draw(true);
        hq.todoTick(x.id, true);
        toast(`Done: ${x.text.length > 60 ? x.text.slice(0, 59) + '…' : x.text} `, 'Undo', () => { busy.delete(x.id); hq.todoTick(x.id, false); });
        setTimeout(() => { if (busy.delete(x.id)) draw(true); }, 3000); // main refused it (the file can't be written): still open
      };
      const t = h('div', 'tt'), txt = h('label', 'ttext'); txt.htmlFor = c.id; withLinks(txt, x.text);
      t.append(txt, h('div', 'tmeta', [x.project, x.session && x.session.name, 'added ' + ago(x.createdAt)].filter(Boolean).join(' · ')));
      const r = row('item' + (busy.has(x.id) ? ' ticked' : ''), c, t);
      if (x.session && S.tabs.some((y) => y.id === x.session.id && y.role !== 'lead')) r.append(goButton('Open', 'Open that session', x.session.id));
      body.append(r);
    }
    body.scrollTop = keep;
    place();
  }
  // the Team Lead's terminal starts right under the panel, whichever tab is in front
  let placed = '';
  function place() {
    const l = lead(), hgt = l ? box.offsetHeight : 0, now = (l ? l.id : '') + ':' + hgt;
    for (const [id, x] of terms) {
      const top = l && id === l.id ? hgt + 'px' : '';
      if (x.el.style.top !== top) { x.el.style.top = top; placed = ''; }
    }
    if (now !== placed) { placed = now; const x = l && terms.get(l.id); if (x) requestAnimationFrame(() => fitTerm(x)); }
  }
  new ResizeObserver(() => { if (S) place(); }).observe(box);
  setInterval(() => { if (S && LAY) draw(); }, 60e3); // "5m ago"
  window.renderTodo = () => draw();
})();
