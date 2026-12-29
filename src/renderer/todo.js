// The manager's to-do list: the "To do 10" button at the right end of the top row (or Ctrl+Shift+6) opens a drawer under
// it, over the board, down to the bottom of the window. Groups, in this order:
// - a session that waits at a Claude Code prompt (src/prompt-watch.js), with the prompt's text and "Go to it". The
//   manager answers it in that session's own terminal: nothing here answers a prompt. The button is orange meanwhile;
// - reminders that are due (src/renderer/reminders.js), until they are ticked or put off;
// - what a board card says it needs from the manager: it goes away when the card no longer does, or with its ✕
//   ("I don't want to do this") until that card asks for something different (src/skipped.js);
// - items the Team Lead added (src/todos.js): a checkbox (done) and a ✕ (doesn't want to do it);
// - the same, marked optional;
// - "Later", folded: items postponed to a day, by the manager ("Later" on the item) or the Team Lead. They come back on it;
// - "Recently finished": what was ticked, removed or skipped, to bring it back.
// The number on the button counts the ones above them only: optional and postponed items don't press.
// The drawer lies on top of everything: it is outside the page's grid, so no terminal changes size. While it is open it
// has the keyboard: a click outside, Escape or the button closes it and the focus goes back where it was. Such a click
// only closes it (#todoBack catches it), and Escape never goes on to a terminal, where it would stop Claude's turn. The
// top row is left free: usage and the Remote switches work with the drawer open, the search closes it (search.js), and a
// click on an empty spot of the row closes it.
(() => {
  const btn = $('#todoBtn');
  const back = h('div', 'hidden'), box = h('div'), body = h('div', 'tbody'), cnt = h('span', 'tcnt');
  back.id = 'todoBack'; box.id = 'todo'; box.tabIndex = -1; box.inert = true;
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'To do');
  const x = h('button', 'tclose', '✕'); x.title = 'Close (Esc)'; x.dataset.k = 'close'; x.onclick = () => close(true);
  const top = h('div', 'thead'); top.append(h('span', 'ttl', 'To do'), cnt, h('span', 'grow'), x);
  box.append(top, body);
  document.body.append(back, box);

  const isOpen = () => box.classList.contains('on');
  const nameOf = (t) => (t.role === 'lead' ? '★ ' : t.role === 'assistant' ? '◆ ' : '') + t.name;
  const cut = (s) => (s.length > 60 ? s.slice(0, 59) + '…' : s);

  // the PC's own date, as src/todos.js counts it
  const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const inDays = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return dayOf(d); };
  const isLater = (i) => !!i.showOn && i.showOn > inDays(0);
  const dayText = (s) => { const d = new Date(s + 'T12:00:00'); return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }); };

  function data() {
    const tab = (id) => S.tabs.find((t) => t.id === id), card = (t) => S.board[t.id] || {}, all = S.todos || [], items = all.filter((i) => !isLater(i));
    return {
      remind: Remind.dues(),
      prompts: (S.prompts || []).filter((p) => tab(p.tabId)).map((p) => ({ ...p, tab: tab(p.tabId) })),
      needs: S.tabs.filter((t) => card(t).needs && !card(t).ready).map((t) => ({ tab: t, text: card(t).needs, at: card(t).updatedAt })),
      ready: [...S.tabs.filter((t) => card(t).ready).map((t) => ({ tab: t, c: card(t) })), ...(S.closedWorkers || []).filter((x) => !x.cleared && x.card && x.card.ready).map((x) => ({ tab: x, c: x.card, closed: true }))],
      items: items.filter((i) => !i.optional), optional: items.filter((i) => i.optional), later: all.filter(isLater).sort((a, b) => (a.showOn < b.showOn ? -1 : a.showOn > b.showOn ? 1 : 0)),
      recent: [...(S.todosRecent || []).map((r) => ({ what: r.removed ? 'remove' : 'tick', id: r.id, text: r.text, at: r.doneAt, how: r.removed ? 'removed by you' : 'done, ' + (r.doneBy === 'manager' ? 'ticked by you' + (r.doneVia ? ' on the ' + r.doneVia : '') : 'by ' + r.doneBy) })),
        ...S.tabs.filter((t) => card(t).skipped).map((t) => ({ what: 'skip', id: t.id, text: card(t).skipped, at: (t.skipped || {}).at || 0, how: `from ${nameOf(t)}'s card, removed by you` }))].sort((a, b) => b.at - a.at),
    };
  }

  // ------------------------------------------------------------ the button
  function drawButton(d) {
    const n = d.prompts.length + d.remind.length + d.needs.length + d.ready.length + d.items.length, w = d.prompts.length;
    const more = [d.optional.length && `${d.optional.length} optional`, d.later.length && `${d.later.length} for later`].filter(Boolean).join(', ');
    const num = btn.querySelector('.tn');
    num.textContent = n || ''; num.classList.toggle('hidden', !n);
    if (window.fitTopbar) fitTopbar();
    btn.classList.toggle('wait', !!w);
    btn.title = (w ? `${w === 1 ? d.prompts[0].tab.name + ' waits' : w + ' sessions wait'} for your answer\n` : '') +
      (n ? `${n} open: what only you can do` : 'Nothing for you right now') + (more ? `\nNot counted: ${more}` : '') + '\n(Ctrl+Shift+6)';
    cnt.textContent = n ? String(n) : '';
  }

  // ------------------------------------------------------------ the lines
  // Enter or Space: act when the key is let go, or a held Enter would go on into that terminal and answer its prompt
  function goButton(text, title, tabId, k) {
    const b = h('button', 'go', text); b.title = title; b.dataset.k = k;
    const go = () => {
      close(false); hq.activate(tabId);
      setTimeout(() => { focusTerm(tabId); const t = terms.get(tabId); if (t) t.term.scrollToBottom(); }, 60);
    };
    let down = false;
    b.onclick = (e) => { if (e.detail > 0) go(); };
    b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); down = true; } };
    b.onkeyup = (e) => { if (down && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); down = false; go(); } };
    return b;
  }
  const busy = new Map(); // lines ticked or removed just now, until main's answer is drawn
  async function act(k, what, id, text) {
    if (busy.has(k)) return;
    busy.set(k, what); draw(true);
    const r = await hq.todoDo(what, id, true, text);
    if (r && r.error) { busy.delete(k); draw(true); toast(r.error); return; }
    toast(`${what === 'tick' ? 'Done' : 'Removed'}: ${cut(text)} `, 'Undo', () => bring(k, what, id));
  }
  async function bring(k, what, id) {
    busy.delete(k);
    const r = await hq.todoDo(what, id, false);
    if (r && r.error) toast(r.error);
    draw(true);
  }
  function removeButton(k, what, id, text) {
    const b = h('button', 'tx', '✕'); b.title = 'Remove: I don\'t want to do this'; b.dataset.k = 'x' + k;
    b.setAttribute('aria-label', b.title + ': ' + cut(text)); b.disabled = busy.has(k);
    b.onclick = () => act(k, what, id, text);
    return b;
  }
  // a line: [lead] text [✕], and under it its details and the button that opens its session
  function row(cls, lead, main, meta, go, rm) {
    const r = h('div', 'trow ' + cls), t = h('div', 'tt'), foot = h('div', 'tfoot');
    foot.append(h('div', 'tmeta', meta)); if (go) foot.append(go);
    t.append(...main, foot);
    if (lead) r.append(lead);
    r.append(t); if (rm) r.append(rm);
    return r;
  }
  // "Later" on an item: a line with days to choose from. The date typed so far outlives a redraw
  let choosing = null; // { id, value }
  async function postpone(i, day) {
    const was = i.showOn || '', k = i.id;
    const r = await hq.todoLater(k, day);
    if (r && r.error) { toast(r.error); return; }
    choosing = null; draw(true);
    if (day) toast(`Shown again on ${dayText(day)}: ${cut(i.text)} `, 'Undo', () => hq.todoLater(k, was > inDays(0) ? was : ''));
  }
  function laterRow(i) {
    const r = h('div', 'tlater'), k = i.id, btn1 = (text, day) => { const b = h('button', 'go', text); b.title = dayText(day); b.dataset.k = 'l' + text + k; b.onclick = () => postpone(i, day); return b; };
    const inp = h('input'); inp.type = 'date'; inp.min = inDays(1); inp.value = choosing.value || ''; inp.dataset.k = 'ld' + k; inp.setAttribute('aria-label', 'Show it again on');
    const set = h('button', 'go', 'Set'); set.dataset.k = 'ls' + k; set.title = 'Show it again on this day'; set.disabled = !inp.value;
    set.onclick = () => postpone(i, inp.value);
    inp.oninput = () => { choosing.value = inp.value; set.disabled = !inp.value; };
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (inp.value && !e.repeat) set.click(); } };
    inp.onblur = () => setTimeout(() => draw(), 0);
    r.append(h('span', 'tlt', 'Show again:'), btn1('Tomorrow', inDays(1)), btn1('In a week', inDays(7)), btn1('In a month', inDays(30)), inp, set);
    return r;
  }
  function itemRow(i) {
    const k = i.id, c = h('input');
    c.type = 'checkbox'; c.id = 'todo-' + i.id; c.dataset.k = 'c' + k; c.checked = busy.get(k) === 'tick'; c.disabled = busy.has(k); c.title = 'Done: the Team Lead is told';
    c.onchange = () => act(k, 'tick', i.id, i.text);
    const txt = withLinks(h('label', 'ttext'), i.text); txt.htmlFor = c.id;
    const s = i.session && S.tabs.some((y) => y.id === i.session.id && y.role !== 'lead') ? i.session : null;
    const off = isLater(i), when = off ? 'shown again ' + dayText(i.showOn) : i.showOn ? 'back since ' + dayText(i.showOn) : '';
    const lb = h('button', 'go', off ? 'Show now' : 'Later'); lb.dataset.k = 'l' + k; lb.disabled = busy.has(k);
    lb.title = off ? 'Put it back among the open items' : 'Hide it until a day you choose'; if (!off) lb.setAttribute('aria-expanded', String(!!choosing && choosing.id === k));
    lb.onclick = () => { if (off) { postpone(i, ''); return; } choosing = choosing && choosing.id === k ? null : { id: k, value: '' }; draw(true); };
    const r = row('item' + (busy.has(k) ? ' gone' : ''), c, [txt], [when, i.project, i.session && i.session.name, 'added ' + ago(i.createdAt)].filter(Boolean).join(' · '),
      s && goButton('Open', 'Open that session', s.id, 'g' + k), removeButton(k, 'remove', i.id, i.text));
    r.querySelector('.tfoot').append(lb);
    if (choosing && choosing.id === k && !off) r.querySelector('.tt').append(laterRow(i));
    return r;
  }
  // a reminder: a message to the manager only, so nobody is told of the tick
  const off = { id: null };
  function remindRow(r) {
    const c = h('input'), going = Remind.gone.has(r.id), lb = h('button', 'go', 'Later'); c.type = 'checkbox'; c.id = 'todo-' + r.id; c.dataset.k = 'c' + r.id; c.title = 'Done'; c.checked = c.disabled = going; c.onchange = () => Remind.finish(r, () => { draw(true); renderSection(); });
    const txt = withLinks(h('label', 'ttext'), r.text); txt.htmlFor = c.id;
    lb.dataset.k = 'l' + r.id; lb.title = 'Remind me again at another time'; lb.disabled = going; lb.setAttribute('aria-expanded', String(off.id === r.id)); lb.onclick = () => { off.id = off.id === r.id ? null : r.id; off.pick = false; draw(true); };
    const e = row('need item' + (going ? ' gone' : ''), c, [txt], [Remind.dueText(r), r.repeat === 'once' ? '' : r.repeatText, Remind.madeBy(r)].filter(Boolean).join(' · '), lb);
    if (off.id === r.id) e.querySelector('.tt').append(Remind.laterBox(r, off, () => draw(true), { box: 'tlater', label: 'tlt', go: 'go' }));
    return e;
  }
  let showRecent = false, showLater = false;
  function lines(d) {
    const out = [], group = (name, list, make) => { if (list.length) out.push(h('div', 'tgroup', `${name} · ${list.length}`), ...list.map(make)); };
    // the prompt's whole text: the question is its last line
    group('Waiting for your answer', d.prompts, (p) => {
      return row('wait', null, [h('div', 'twho', nameOf(p.tab)), h('div', 'tq', p.text), ...(p.options && p.options.length ? [h('div', 'topts', p.options.join('   '))] : [])],
        ago(p.since), goButton('Go to it', 'Open that session at its prompt. You answer it there.', p.tabId, 'gp' + p.tabId));
    });
    group('Reminders', d.remind, remindRow);
    group('Asked by a session', d.needs, (n) => {
      const k = 'need:' + n.tab.id + n.text;
      return row('need' + (busy.has(k) ? ' gone' : ''), h('span', 'tic', '!'), [withLinks(h('div', 'ttext'), n.text)], `from ${nameOf(n.tab)}'s card · ${ago(n.at)}`,
        goButton('Open', 'Open that session. This line goes away when its card no longer needs anything.', n.tab.id, 'gn' + n.tab.id), removeButton(k, 'skip', n.tab.id, n.text));
    });
    group('Ready for review', d.ready, (n) => { // finished work: the manager's yes is given in words, never by a button here
      const k = 'need:' + n.tab.id + n.c.needs, yes = h('div', 'tmeta tyes'); yes.append(h('b', null, 'With your yes: ')); withLinks(yes, n.c.ready.yes);
      return row('need ready' + (busy.has(k) ? ' gone' : ''), h('span', 'tic', '✓'), [withLinks(h('div', 'ttext'), n.c.headline || ''), yes], [`from ${nameOf(n.tab)}'s card`, n.closed ? 'closed' : '', n.c.ready.facts, ago(n.c.updatedAt)].filter(Boolean).join(' · '),
        ...(n.closed ? [] : [goButton('Open', 'Open that session. This line goes away when its pull requests are merged or closed, or its card says something else.', n.tab.id, 'gn' + n.tab.id), removeButton(k, 'skip', n.tab.id, n.c.needs)]));
    });
    group('From the Team Lead', d.items, itemRow);
    group('Optional, no hurry', d.optional, itemRow);
    if (!out.length) out.push(h('div', 'tnone', 'Nothing for you right now.'), h('div', 'tmeta tnote', 'What only you can do shows here: items from the Team Lead, what sessions ask on their board cards, sessions waiting at a prompt, and your reminders when they are due.'));
    if (d.later.length) {
      const f = h('button', 'tmore', `${showLater ? '▾' : '▸'} Later · ${d.later.length}${showLater ? '' : ', next ' + dayText(d.later[0].showOn)}`); f.dataset.k = 'later'; f.setAttribute('aria-expanded', String(showLater));
      f.title = 'Postponed: each comes back by itself on its day';
      f.onclick = () => { showLater = !showLater; draw(true); };
      out.push(f);
      if (showLater) out.push(...d.later.map(itemRow));
    }
    if (d.recent.length) {
      const f = h('button', 'tmore', `${showRecent ? '▾' : '▸'} Recently finished`); f.dataset.k = 'recent'; f.setAttribute('aria-expanded', String(showRecent));
      f.onclick = () => { showRecent = !showRecent; draw(true); };
      out.push(f);
      if (showRecent) for (const r of d.recent) {
        const b = h('button', 'go', 'Bring back'); b.title = 'Put it back on the list'; b.dataset.k = 'b' + r.what + r.id;
        b.onclick = () => { b.disabled = true; bring(r.what === 'skip' ? 'need:' + r.id + r.text : r.id, r.what, r.id); };
        out.push(row('past', null, [h('div', 'ttext', r.text)], `${r.how} · ${ago(r.at)}`, b));
      }
    }
    return out;
  }
  // Drawn only while open and only when something changed. Not while a mouse button is down in it (a new line under
  // the pointer would swallow the click); the focused control keeps the focus.
  let key = '', pressed = false;
  function draw(force) {
    if (!S) return;
    const d = data();
    const open = new Set([...d.items, ...d.optional, ...d.later].map((i) => i.id).concat(d.needs.map((n) => 'need:' + n.tab.id + n.text), d.ready.map((n) => 'need:' + n.tab.id + n.c.needs)));
    for (const k of busy.keys()) if (!open.has(k)) busy.delete(k);
    drawButton(d);
    if (!isOpen() || pressed) return;
    if (!force && document.activeElement && /^(date|time)$/.test(document.activeElement.type)) return; // a date half typed in
    if (choosing && !d.items.concat(d.optional).some((i) => i.id === choosing.id)) choosing = null;
    if (off.id && !d.remind.some((r) => r.id === off.id)) off.id = null;
    const k = JSON.stringify([d.remind.map((r) => [r, Remind.dueText(r)]), off, [...Remind.gone], d.prompts.map((p) => [p.tabId, p.tab.name, p.text, p.options, p.since]), d.needs.map((n) => [n.tab.id, n.tab.name, n.text]), d.ready.map((n) => [n.tab.id, n.tab.name, n.c.headline, n.c.needs, n.c.ready.facts, !!n.closed]), d.items, d.optional, d.later, d.recent, [...busy], showRecent, showLater, choosing, inDays(0), S.tabs.map((t) => t.id), Math.floor(Date.now() / 60e3)]);
    if (k === key && !force) return;
    key = k;
    const at = body.scrollTop, had = box.contains(document.activeElement) && document.activeElement !== box, was = had ? document.activeElement.dataset.k : null;
    body.replaceChildren(...lines(d));
    body.scrollTop = at;
    if (had) { const same = was && [...box.querySelectorAll('[data-k]')].find((e) => e.dataset.k === was && !e.disabled); (same || box).focus({ preventScroll: true }); }
  }

  // ------------------------------------------------------------ open and close
  // About as wide as the board; a narrow board is widened to what the lines need
  const WIDE = 360;
  function size() {
    box.style.width = Math.min(innerWidth, Math.max(Math.round($('#board').getBoundingClientRect().width) + 4, WIDE)) + 'px';
  }
  let giveBack = null, backTimer = null;
  function open() {
    if (!S || isOpen() || document.querySelector('.modal-back')) return;
    hideMenu();
    if (window.Search) Search.close(true);
    giveBack = rememberFocus();
    clearTimeout(backTimer);
    showRecent = false; showLater = false; choosing = null; off.id = null; pressed = false; down = false;
    size();
    box.inert = false; box.classList.add('on'); back.classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'true');
    body.scrollTop = 0;
    draw(true);
    box.focus({ preventScroll: true });
  }
  // refocus: give the focus back, unless it went somewhere else by itself meanwhile. A click outside keeps #todoBack
  // for a moment more: the second half of a double click must not press what is under it either
  function close(refocus, byClick) {
    if (!isOpen()) return;
    const ours = box.contains(document.activeElement) || document.activeElement === document.body;
    box.classList.remove('on');
    btn.setAttribute('aria-expanded', 'false');
    clearTimeout(backTimer);
    if (byClick) backTimer = setTimeout(() => back.classList.add('hidden'), 350); else back.classList.add('hidden');
    if (refocus && ours && giveBack) giveBack();
    box.inert = true; giveBack = null; down = false;
  }
  const toggle = () => (isOpen() ? close(true) : open());

  btn.onmousedown = (e) => e.preventDefault(); // the focus stays where it was, so closing can give it back
  btn.onclick = (e) => { if (e.detail < 2) toggle(); }; // the second half of a double click does not close it again
  // the top row beside the drawer: a press there leaves the keyboard with the drawer; an empty spot is "outside"
  const topRow = $('#topbar');
  topRow.addEventListener('mousedown', (e) => { if (isOpen()) e.preventDefault(); });
  topRow.addEventListener('click', (e) => { if (!e.target.closest('button')) close(true); });
  back.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
  back.onclick = (e) => { e.stopPropagation(); if (e.detail < 2) close(true, true); }; // detail 2: the double click that opened it
  back.oncontextmenu = (e) => { e.preventDefault(); close(true, true); };
  // a click on a control leaves the focus on the drawer, so a Space or Enter typed later presses nothing
  box.addEventListener('mousedown', (e) => {
    pressed = true;
    if (/^(date|time)$/.test(e.target.type)) return; // it takes the focus: one types in it
    if (e.target.closest('button, input, label')) { e.preventDefault(); box.focus({ preventScroll: true }); }
  });
  addEventListener('mouseup', () => { if (pressed) setTimeout(() => { pressed = false; draw(); }, 0); }, true);

  // before a terminal, the note editor or the app's shortcuts see the key. Escape closes when it is let go: the focus
  // goes to a terminal then, and a held Escape must not go on into Claude
  let down = false;
  addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'Digit6') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) toggle();
      return;
    }
    if (!isOpen() || e.defaultPrevented || e.isComposing || e.keyCode === 229 || document.querySelector('.modal-back')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) down = true; return; }
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) { // stays in the drawer
      const all = [...box.querySelectorAll('button, input')].filter((b) => !b.disabled), i = all.indexOf(document.activeElement);
      e.preventDefault(); e.stopImmediatePropagation();
      const to = all[i < 0 ? (e.shiftKey ? all.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + all.length) % all.length];
      if (to) { to.focus({ preventScroll: true }); to.scrollIntoView({ block: 'nearest' }); }
      return;
    }
    if (shortcutFor(e)) close(true); // the shortcut then acts as if the drawer had not been there
  }, true);
  addEventListener('keyup', (e) => {
    if (e.key !== 'Escape' || !down) return;
    down = false; e.preventDefault(); e.stopImmediatePropagation();
    close(true);
  }, true);
  addEventListener('blur', () => { down = false; pressed = false; });
  addEventListener('resize', () => { if (isOpen()) size(); });

  setInterval(() => draw(), 60e3); // "5m ago"
  window.renderTodo = (force) => draw(force === true);
  window.Todo = { open, close, isOpen };
})();
