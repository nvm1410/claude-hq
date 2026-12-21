/* A worker's tab: the coloured strip with its name, and the bar that shows when the manager starts to type there while
   it is locked. What is locked and what is kept is decided in the main process (src/type-lock.js); here are only the two
   elements, made once (only their text changes, so a click never lands on a replaced button). Loaded before app.js, which
   makes it before its first render, and uses the globals of app.js. */
function createWorkerLock() {
  const views = {}; // tab id -> what the bar shows: { kind: 'locked' | 'waiting', text, question }
  const strip = h('div', 'hidden'), bar = h('div', 'hidden');
  strip.id = 'wstrip'; bar.id = 'wlock';
  const tag = h('span', 'wtag', 'Worker'), name = h('span', 'wname'), state = h('span', 'wstate');
  strip.append(tag, name, state);
  const head = h('b', 'whead'), sub = h('span', 'wsub'), text = h('div', 'wtext'), say = h('div', 'wsay'), row = h('div', 'wrow');
  const lead = h('button', 'primary', 'Write to Team Lead'), here = h('button', null, 'Type here anyway'), drop = h('button', 'wdrop', 'Throw away');
  lead.dataset.do = 'lead'; here.dataset.do = 'here'; drop.dataset.do = 'drop';
  lead.title = 'Opens the Team Lead\'s tab and puts what you typed into its input box. Nothing is sent.';
  here.title = 'Unlocks this tab until you leave it and puts what you typed into its input box. Nothing is sent.';
  drop.title = 'Deletes what is kept here';
  say.append(head, sub, text); row.append(lead, here, drop); bar.append(say, row);
  bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'This is a worker');
  $('#terms').append(strip, bar);

  const tabOf = (id) => S && S.tabs.find((t) => t.id === id);
  const isWorker = (id) => { const t = tabOf(id); return !!t && !!t.typing; };
  const isLocked = (id) => { const t = tabOf(id); return !!t && t.typing === 'locked'; };
  const set = (el, s) => { if (el.textContent !== s) el.textContent = s; };

  function render() {
    for (const [id, x] of terms) if (x.el.classList.contains('worker') !== isWorker(id)) { x.el.classList.toggle('worker'); fitTerm(x); }
    const t = tabOf(S.activeTabId), v = t && views[t.id];
    strip.classList.toggle('hidden', !t || !t.typing);
    if (t && t.typing) {
      set(name, t.name); name.title = t.name;
      set(state, t.typing === 'locked' ? 'Typing is locked' : 'You can type here until you leave this tab');
      strip.classList.toggle('open', t.typing === 'open');
    }
    const had = bar.contains(document.activeElement);
    bar.classList.toggle('hidden', !v);
    if (!v) { if (had && t) focusTerm(t.id); return; }
    const wait = v.kind === 'waiting';
    bar.classList.toggle('wait', wait);
    bar.classList.toggle('top', !!v.question); // never over a question
    set(head, wait ? 'Your text is kept' : 'This is a worker');
    set(sub, wait ? 'It goes into the input box as soon as that is back.' : v.text ? (v.question ? 'Kept here, not sent. Enter waits until you pick an answer:' : 'Kept here, not sent:') : 'Nothing reached it. Enter, Esc and Ctrl+C are locked too.');
    if (text.textContent !== (v.text || '')) { set(text, v.text || ''); text.scrollTop = text.scrollHeight; } // the newest words in sight
    drop.classList.toggle('hidden', !v.text);
    row.classList.toggle('hidden', wait);
  }

  // what is still on its way into the terminal: a picture being saved, a letter an input method has not finished
  async function settle(x) {
    if (!x) return;
    const half = x.el.querySelector('.composition-view.active');
    if (half && half.textContent) {
      // xterm forgets it when the focus goes: taken from what it shows, unless it does pass it on
      const s = half.textContent;
      let came = false;
      const sub = x.term.onData((d) => { if (d.includes(s)) came = true; });
      x.term.blur(); await new Promise((r) => setTimeout(r, 40)); sub.dispose();
      if (!came) hq.input(x.id, s);
      x.term.focus();
    }
    for (let i = 0; x.pasting && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
  }
  let busy = false;
  async function press(what) {
    const id = S.activeTabId;
    if (busy || !isLocked(id)) return;
    busy = true;
    try {
      await settle(terms.get(id));
      hq.lockPress(id, what);
      if (what !== 'lead') focusTerm(id); // the Team Lead's terminal gets the focus when its tab comes up
    } finally { busy = false; }
  }
  bar.addEventListener('mousedown', (e) => e.preventDefault()); // the terminal keeps the keyboard: what is typed meanwhile is kept too
  bar.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && e.detail) press(b.dataset.do); });
  // by keyboard: Tab goes from the terminal to the buttons. Enter and Space act when let go, or a held Enter would go on
  // into the Team Lead's input box and send what is there
  let down = null;
  bar.addEventListener('keydown', (e) => {
    const id = S.activeTabId, b = e.target.closest('button');
    if (e.key === 'Tab') {
      const all = [lead, here, drop].filter((x) => !x.classList.contains('hidden')), i = all.indexOf(b) + (e.shiftKey ? -1 : 1);
      e.preventDefault(); e.stopPropagation();
      if (e.ctrlKey) { appShortcut(e); return; }
      if (all[i]) all[i].focus(); else focusTerm(id);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') { e.preventDefault(); if (!e.repeat) down = e.key; return; }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); hq.input(id, e.key); focusTerm(id); } // typing on
  });
  bar.addEventListener('keyup', (e) => {
    if (e.key !== down) return;
    down = null; e.preventDefault();
    const b = e.target.closest('button');
    if (e.key === 'Escape') { hq.input(S.activeTabId, '\x1b'); focusTerm(S.activeTabId); } else if (b) press(b.dataset.do);
  });
  // a key in a terminal; true: it is not for the terminal
  function key(id, e) {
    if (e.type !== 'keydown' || e.key !== 'Tab' || e.ctrlKey || e.altKey || !isLocked(id)) return false;
    const v = views[id];
    if (!v || v.kind !== 'locked' || v.question) return false;
    e.preventDefault();
    (e.shiftKey ? here : lead).focus();
    return true;
  }
  function start(first) {
    Object.assign(views, first);
    hq.onLockView((id, v) => { if (v) views[id] = v; else delete views[id]; if (S && id === S.activeTabId) render(); });
  }
  return { render, start, key, isWorker, isLocked };
}
