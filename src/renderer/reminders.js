/* Reminders: the section with the bell. On top one line to type ("tomorrow 9:00 send the report"); what HQ reads from it
   stands in plain fields under it, with the full date in words, before anything is saved (src/reminder-dates.js). The
   same form changes a reminder. Below it the list: due, coming, done lately; and at the bottom the push messages to the phone.
   The add box and the form are made once and stay; only the list is drawn again when something changes, so a state push
   never takes a letter or the focus away. The due ones also stand in the to-do drawer (todo.js), which uses window.Remind. */
(() => {
  const D = window.ReminderDates, box = document.querySelector('#remView');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = (text, k, title, go, cls) => { const b = el('button', cls, text); b.type = 'button'; b.dataset.k = k; if (title) b.title = title; b.onclick = go; return b; };
  const R = () => (S && S.reminders) || { items: [], done: [], push: {}, shift: 0 };
  const now = () => Date.now() + (R().shift || 0); // shift: a dev instance's own clock
  const cut = (s) => (s.length > 60 ? s.slice(0, 59) + '…' : s);
  const DAYS = [1, 2, 3, 4, 5, 6, 0], REPEAT = { once: 'Once', daily: 'Every day', weekdays: 'Every weekday, Mon to Fri', weekly: 'On chosen weekdays', monthly: 'Every month', yearly: 'Every year' };
  const at = (x) => x.day + ' ' + x.time;
  async function call(what, ...args) { const r = await hq.remind(what, ...args); if (!r.ok) toast(r.error); return r; }

  // ------------------------------------------------------------ the form
  let editing = null;            // the reminder being changed, or null: a new one
  let read = null;               // what the line says
  let hand = new Set();          // fields the manager set by hand: the line no longer changes them
  let f = { text: '', date: '', time: '', kind: 'once', days: [], until: '' }, busy = false;
  const line = el('input'); line.placeholder = 'tomorrow 9:00 send the report'; line.setAttribute('aria-label', 'New reminder: the day, the time and what'); line.maxLength = 500;
  const add = btn('Add', 'add', '', () => fromLine());
  const addRow = el('div', 'radd'); addRow.append(line, add);
  const hint = el('div', 'rhint', 'Write the day, the time and what. You see the date before it is saved.');
  const form = el('div', 'remform hidden'), I = {}, dayBtns = new Map();
  const field = (label, node) => { const l = el('label', null, label); if (node.id) l.htmlFor = node.id; form.append(l, node); return [l, node]; };
  const input = (k, type) => { const i = el(type === 'select' ? 'select' : 'input'); if (type !== 'select') i.type = type; i.id = 'rem-' + k; I[k] = i; const ev = type === 'select' ? 'onchange' : 'oninput'; i[ev] = () => { hand.add(k); f[k] = i.value; changed(k); }; return i; };
  field('What', input('text', 'text')); I.text.maxLength = 300;
  const two = el('div', 'two'); two.append(input('date', 'date'), input('time', 'time')); field('When', two); I.date.setAttribute('aria-label', 'Day'); I.time.setAttribute('aria-label', 'Time');
  field('Repeat', input('kind', 'select')); for (const [k, v] of Object.entries(REPEAT)) I.kind.append(new Option(v, k));
  const days = el('div', 'days'), dayRow = field('', days);
  for (const d of DAYS) { const b = btn(D.WD[d].slice(0, 2), 'day' + d, D.WDL[d], () => { hand.add('days'); f.days = f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d]; changed('days'); }); dayBtns.set(d, b); days.append(b); }
  const untilRow = field('Ends', input('until', 'date')); I.until.title = 'The last day it may come. Empty: it goes on';
  const sum = el('div', 'sum'), bar = el('div', 'rfoot'), foot = el('span'), cancel = btn('Cancel', 'cancel', 'Esc', () => reset(true)), ok = btn('Save', 'save', 'Enter', () => save(), 'primary');
  bar.append(foot, cancel, ok); form.append(sum, bar); sum.setAttribute('role', 'status');
  const top = el('div', 'rtop'), title = el('div', 'rgroup hidden', 'Change this reminder'); top.append(title, addRow, hint, form);

  // the form's fields -> what main saves. The 31st of a month stays the 31st as long as nobody touches the day
  function parts() {
    const repeat = f.kind === 'weekdays' ? 'weekly' : f.kind, p = { text: f.text, date: f.date, time: f.time, repeat, until: repeat === 'once' ? '' : f.until };
    if (repeat === 'weekly') p.days = f.kind === 'weekdays' ? [1, 2, 3, 4, 5] : f.days;
    const src = editing || read;
    if (src && src.repeat === repeat && (repeat === 'monthly' || repeat === 'yearly') && f.date === f.shown) { p.dom = src.dom; if (repeat === 'yearly') p.mon = src.mon; if (editing) p.date = editing.date; }
    return p;
  }
  function check() { // -> { p, first, says } or { why }
    if (!f.text.trim()) return { why: 'Write what you want to be reminded of.' };
    if (!f.date || !f.time) return { why: 'Choose a day and a time.' };
    if (f.kind === 'weekly' && !f.days.length) return { why: 'Choose at least one weekday.' };
    try {
      const p = parts(), w = D.clean(p, now());
      let d = D.onOrAfter(w, w.date);
      while (d && w.repeat !== 'once' && D.at(d, w.time) <= now()) d = D.after(w, d);
      if (!d) return { why: 'Its last day has passed.' };
      if (D.at(d, w.time) <= now()) return { why: `${D.dayYear(d)}, ${w.time} has passed. Choose a later time.` };
      return { p, w, first: d };
    } catch (e) { return { why: e.message }; }
  }
  const fromParts = (r, day) => { const wk = r.repeat === 'weekly' && [...r.days].sort().join() === '1,2,3,4,5'; return { text: r.text, date: day, shown: day, time: r.time, kind: wk ? 'weekdays' : r.repeat, days: r.days ? [...r.days] : [], until: r.until || '' }; };
  function changed(k) {
    if (k === 'kind' && f.kind === 'weekly' && !f.days.length && f.date) f.days = [D.weekday(f.date)];
    if (k === 'date') f.shown = '';
    show();
  }
  // fields that have the focus are left alone: a date half typed in must not be written over
  // what HQ is not sure of in the line, until the manager changes that field or saves from the fields
  const unsure = () => !editing && !!read && !!read.note && !hand.has(read.field);
  // Enter in the line and Add: they save only what HQ is sure of. Else the first one goes to the field to look at
  function fromLine() {
    if (!unsure()) return save();
    show(); const i = read.field === 'until' && f.kind === 'once' ? I.kind : I[read.field]; i.focus({ preventScroll: true }); show();
  }
  function show() {
    const on = !!editing || !!line.value.trim();
    title.classList.toggle('hidden', !editing); addRow.classList.toggle('hidden', !!editing);
    form.classList.toggle('hidden', !on); hint.classList.toggle('hidden', on); line.classList.toggle('on', on); add.classList.toggle('primary', on); add.disabled = !on || busy;
    if (!on) return;
    for (const k of ['text', 'date', 'time', 'kind', 'until']) if (I[k].value !== f[k] && !(document.activeElement === I[k] && hand.has(k))) I[k].value = f[k];
    for (const x of dayRow) x.classList.toggle('hidden', f.kind !== 'weekly');
    for (const x of untilRow) x.classList.toggle('hidden', f.kind === 'once');
    for (const [d, b] of dayBtns) { b.classList.toggle('on', f.days.includes(d)); b.setAttribute('aria-pressed', String(f.days.includes(d))); }
    const c = check(), word = c.first && D.dayWord(c.first, now());
    sum.classList.toggle('bad', !!c.why); sum.replaceChildren();
    const ask = unsure();
    if (c.why) { if (!ask || (f.date && f.time)) sum.textContent = c.why; } // an empty day that is asked for: the question says it
    else { sum.append(el('b', null, `${word ? word + ', ' : ''}${D.dayLong(c.first)}, ${c.w.time}.`), document.createTextNode(` ${D.repeatText(c.w)}.`)); if (c.w.repeat !== 'once') sum.firstChild.prepend('First time: '); }
    if (ask) sum.append(el('div', 'note', read.note));
    ok.disabled = !!c.why || busy; foot.textContent = ask && document.activeElement === line ? 'Enter goes to the fields' : c.why ? '' : 'Enter saves';
  }
  function parse() {
    if (!line.value.trim()) hand.clear();
    read = D.parseLine(line.value, now());
    const n = fromParts(read, read.date), old = f; f = n;
    for (const k of hand) if (k in old) f[k] = old[k];
    if (hand.has('date')) f.shown = '';
    show();
  }
  function reset(focus) {
    const was = editing; editing = null; read = null; hand = new Set(); line.value = ''; f = fromParts({ text: '', time: '', repeat: 'once' }, '');
    show(); draw(true); if (focus) (was ? box : line).focus({ preventScroll: true });
  }
  async function save() {
    if (busy) return;
    const c = check(); if (c.why) { show(); return; }
    busy = true; show();
    const id = editing && editing.id, r = await call(id ? 'update' : 'add', ...(id ? [id] : []), c.p);
    busy = false; if (!r.ok) { show(); return; }
    reset(!id); toast(`${id ? 'Changed' : 'Reminder set'}: ${D.dayText(c.first)}, ${c.w.time}`);
  }
  function edit(r) {
    editing = r; hand = new Set(); const d = (r.next && !r.next.moved && r.next.day) || r.date; f = fromParts(r, d);
    show(); draw(true); box.scrollTop = 0; I.text.focus({ preventScroll: true });
  }
  line.oninput = parse;
  top.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); if (!e.repeat) (e.target === line ? fromLine : save)(); }
    if (e.key === 'Escape' && (editing || line.value)) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) reset(true); }
  });

  top.addEventListener('focusin', () => { if (unsure()) show(); }); // what Enter does depends on where it is pressed

  // ------------------------------------------------------------ later: used here and in the drawer
  const gone = new Set(); // ticked or put off just now, until main's answer is drawn
  function undoToast(text, back) { toast(text + ' ', 'Undo', back); }
  async function finish(r, redraw) {
    if (gone.has(r.id)) return;
    gone.add(r.id); redraw();
    const a = await call('finish', r.id); gone.delete(r.id); redraw();
    if (a.ok) undoToast(`Done: ${cut(r.text)}`, async () => { const x = R().done.find((y) => y.id === r.id); if (x) await call('undo', x.key); });
  }
  async function later(r, to, st, redraw) {
    const a = await call('later', r.id, to); if (!a.ok) return;
    st.id = null; redraw(); toast(`Again ${D.dayWord(a.at.date, now()).toLowerCase() || D.dayText(a.at.date)}, ${a.at.time}: ${cut(r.text)}`);
  }
  // st: { id, pick, date, time } of the place it stands in, so that what was typed outlives a redraw
  function laterBox(r, st, redraw, c) {
    const b = el('div', c.box), t = now(), one = (text, to, title) => btn(text, 'L' + to + r.id, title, () => later(r, to, st, redraw), c.go);
    b.append(el('span', c.label, 'Remind me again:'), one('In 1 hour', 'hour', 'Only this one time'));
    if (D.at(D.localDay(t), D.EVENING) > t) b.append(one('This evening', 'evening', 'Today, ' + D.EVENING));
    b.append(one('Tomorrow 09:00', 'tomorrow', D.dayText(D.addDays(D.localDay(t), 1)) + ', 09:00'));
    if (!st.pick) { b.append(btn('Choose…', 'Lc' + r.id, 'Another day or time', () => { st.pick = true; st.date = D.localDay(t); st.time = ''; redraw(); }, c.go)); return b; }
    const d = el('input'), m = el('input'), set = btn('Set', 'Ls' + r.id, '', () => later(r, { date: d.value, time: m.value }, st, redraw), c.go);
    d.type = 'date'; m.type = 'time'; d.value = st.date; m.value = st.time; d.min = D.localDay(t); d.dataset.k = 'Ld' + r.id; m.dataset.k = 'Lt' + r.id; d.setAttribute('aria-label', 'Day'); m.setAttribute('aria-label', 'Time');
    const ready = () => { st.date = d.value; st.time = m.value; set.disabled = !d.value || !m.value; }; ready(); d.oninput = m.oninput = ready;
    d.onkeydown = m.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat && !set.disabled) set.click(); } };
    b.append(d, m, set);
    return b;
  }
  const missedText = (r) => (!r.missed ? '' : r.missed > 1 ? `Missed ${r.missed} times, the last on ${D.dayNear(r.missedLast.day, now())}, ${r.missedLast.time}` : `Missed: ${D.dayNear(r.due.day, now())}, ${r.due.time}`);
  const dueText = (r) => missedText(r) || (r.due.day === D.localDay(now()) ? `Due today, ${r.due.time}` : `Due since ${D.dayNear(r.due.day, now())}, ${r.due.time}`);
  const madeBy = (r) => (r.lead ? 'set by ' + r.lead : '');
  const dues = () => R().items.filter((r) => r.due).sort((a, b) => (at(a.due) < at(b.due) ? -1 : 1));

  // ------------------------------------------------------------ the list
  const st = { id: null }, open = new Set(); let showDone = false, pressed = false, key = '';
  const list = el('div', 'rlist');
  const fold = (r) => { open.has(r.id) ? open.delete(r.id) : open.add(r.id); draw(true); };
  function textOf(r) { const t = btn(r.text, 't' + r.id, open.has(r.id) ? '' : 'Show what you can do with it', () => fold(r), 'tx'); t.setAttribute('aria-expanded', String(open.has(r.id))); return t; }
  async function remove(r) { const a = await call('remove', r.id); if (a.ok) undoToast(`Removed: ${cut(r.text)}`, async () => { const x = R().done.find((y) => y.id === r.id); if (x) await call('undo', x.key); }); }
  function buttons(r) {
    const b = el('div', 'rbtns'); b.append(btn('Change', 'e' + r.id, '', () => edit(r)));
    if (r.next && !r.next.moved && r.repeat !== 'once' && !r.due) b.append(btn('Skip ' + D.dayText(r.next.day).replace(/^\S+ /, ''), 's' + r.id, 'Leave out this one time', async () => { await call('skip', r.id, r.next.day); }));
    b.append(btn('Remove', 'x' + r.id, 'It can be brought back under "Done lately"', () => remove(r)));
    return b;
  }
  function dueRow(r) {
    const e = el('div', 'rem due' + (gone.has(r.id) ? ' gone' : '')), c = el('input'), t = el('div', 'tt'); c.type = 'checkbox'; c.title = 'Done'; c.setAttribute('aria-label', 'Done: ' + r.text); c.dataset.k = 'c' + r.id; c.checked = c.disabled = gone.has(r.id); c.onchange = () => finish(r, both);
    t.append(textOf(r), el('div', 'm w', dueText(r)), el('div', 'm', [r.repeatText, madeBy(r)].filter(Boolean).join(' · ')));
    if (st.id === r.id) t.append(laterBox(r, st, both, { box: 'rbtns', label: 'lt' })); else { const b = el('div', 'rbtns'); b.append(btn('Later', 'l' + r.id, 'Remind me again at another time', () => { st.id = r.id; st.pick = false; draw(true); })); t.append(b); }
    if (open.has(r.id)) t.append(buttons(r));
    e.append(c, t); return e;
  }
  function row(r) {
    const e = el('div', 'rem'), w = el('div', 'when'), t = el('div', 'tt'); w.append(el('b', null, D.dayNear(r.next.day, now())), el('span', null, r.next.time));
    t.append(textOf(r), el('div', 'm', [r.next.moved ? 'Put off by you' : '', r.repeatText, madeBy(r)].filter(Boolean).join(' · ')));
    for (const d of r.skip) { const s = el('div', 'm skipd', `Left out: ${D.dayText(d)} `); s.append(btn('Undo', 'u' + r.id + d, 'It comes on that day after all', () => call('unskip', r.id, d), 'link')); t.append(s); }
    if (open.has(r.id)) t.append(buttons(r));
    e.append(w, t); return e;
  }
  const NOTE = { copy: 'The file with your reminders was broken, so the last good copy is in use. Look whether your latest change is there.', lost: 'The file with your reminders was broken, and so was its copy. The list starts empty. The broken files are kept in Claude HQ\'s data folder.',
    locked: 'The file with your reminders could not be read. Changes are not saved until you restart Claude HQ.' };
  function lines() {
    const s = R(), t = now(), today = D.localDay(t), out = [], group = (name, l, make) => { if (l.length) out.push(el('div', 'rgroup', name), ...l.map(make)); };
    const warn = (text, close) => { const d = el('div', 'rwarn'); d.append(el('span', null, text)); if (close) d.append(btn('✕', 'nx', 'I have seen it', close, 'link')); out.push(d); };
    if (s.note) warn(s.note.kind === 'dropped' ? `${s.note.n} ${s.note.n > 1 ? 'reminders' : 'reminder'} in the file could not be read and ${s.note.n > 1 ? 'are' : 'is'} missing here. The file as it was is kept in Claude HQ's data folder.` : NOTE[s.note.kind], s.note.kind === 'locked' ? null : () => call('closeNote'));
    if (s.notSaved) warn('Claude HQ can\'t write the file with your reminders right now. Is the disk full? What you ticked may come back after a restart.');
    const p = s.push || {};
    if (p.on && p.problem) warn(`A push message was not sent: ${p.problem.text}.${p.problem.next ? ` Next try at ${D.localTime(Math.ceil(p.problem.next / 6e4) * 6e4)}.` : ''}`); else if (p.problem) warn(p.problem.text);
    if (p.stray && (p.problem || p.soon)) warn(`${p.stray > 1 ? p.stray + ' messages wait' : 'One message waits'} at ntfy.sh as ${p.stray > 1 ? 'they were' : 'it was'} before your last change, so your phone may still ring with ${p.stray > 1 ? 'an old text' : 'the old text'} or for something you removed. Claude HQ takes ${p.stray > 1 ? 'them' : 'it'} back as soon as it can.`);
    const d = dues(), missed = d.filter((r) => r.missed), fresh = d.filter((r) => !r.missed), next = s.items.filter((r) => !r.due && r.next).sort((a, b) => (at(a.next) < at(b.next) ? -1 : 1));
    group(`Due now · ${fresh.length}`, fresh, dueRow); group(`Came due while Claude HQ was not running · ${missed.length}`, missed, dueRow);
    const day = (n) => D.addDays(today, n), range = (a, b) => next.filter((r) => r.next.day >= a && (!b || r.next.day < b));
    group('Today, ' + D.dayText(today), range(today, day(1)), row); group('Tomorrow, ' + D.dayText(day(1)), range(day(1), day(2)), row); group('The next 7 days', range(day(2), day(8)), row); group('Later', range(day(8)), row);
    if (!s.items.length) out.push(el('div', 'rnone', 'No reminders yet.'), el('div', 'm', 'You can also tell the Team Lead: "Remind me tomorrow at 9 to send the report."'));
    if (s.done.length) {
      const b = btn(`${showDone ? '▾' : '▸'} Done lately · ${s.done.length}`, 'done', '', () => { showDone = !showDone; draw(true); }, 'rmore'); b.setAttribute('aria-expanded', String(showDone)); out.push(b);
      if (showDone) for (const x of s.done) { const e = el('div', 'rem past'), tt = el('div', 'tt'); tt.append(el('div', 'tx', x.text), el('div', 'm', [x.how === 'removed' ? 'Removed' : 'Done' + (x.via ? ' on the phone' : ''), D.dayNear(D.localDay(x.at), t) + ', ' + D.localTime(x.at), x.day && x.how !== 'removed' ? `was due ${D.dayNear(x.day, t)}, ${x.time}` : ''].filter(Boolean).join(' · '))); const bb = el('div', 'rbtns'); bb.append(btn('Bring back', 'b' + x.key, 'Put it back on the list', () => call('undo', x.key))); tt.append(bb); e.append(tt); out.push(e); }
    }
    return out;
  }

  // ------------------------------------------------------------ push messages to the phone (src/reminder-push.js)
  const phone = el('div', 'rphone'); let steps = false, kind = 'android', address = null, testing = '', phoneKey = '';
  function qr(text) {
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount(), c = el('canvas', 'qr'), px = 4, x = c.getContext('2d'); c.width = c.height = (n + 8) * px; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#000';
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (q.isDark(i, j)) x.fillRect((j + 4) * px, (i + 4) * px, px, px);
    c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Code to scan with the phone'); return c;
  }
  async function toggleSteps(on) { steps = on; address = null; drawPhone(true); if (!on) return; const a = await call('pushAddress'); if (a.ok) address = a; else steps = false; drawPhone(true); }
  const choice = (name, value, now, text, go) => { const l = el('label', 'pick'), i = el('input'); i.type = 'radio'; i.name = name; i.checked = value === now; i.dataset.k = name + value; i.onchange = go; l.append(i, el('span', null, text)); return l; };
  function drawPhone(force) {
    const p = R().push || {}, k = JSON.stringify([p.on, p.mode, p.ahead, p.stray, p.hasAddress, p.available, steps, kind, !!address, testing]);
    if (!force && (k === phoneKey || pressed)) return; phoneKey = k;
    const had = phone.contains(document.activeElement) ? document.activeElement.dataset.k : null, out = [];
    const sw = el('label', 'sw'), c = el('input'); c.type = 'checkbox'; c.setAttribute('role', 'switch'); c.checked = !!p.on; c.dataset.k = 'push';
    c.onchange = async () => { c.disabled = true; const on = c.checked, a = await call('pushOn', on); if (!a.ok) c.checked = !on; if (a.ok) toggleSteps(on); else drawPhone(true); };
    sw.append(c, el('b', null, 'Send to my phone')); out.push(sw);
    out.push(el('div', 'm', 'Each due reminder also comes as a message in the free app "ntfy" on your phone. Claude HQ hands them over up to three days ahead, so the phone rings on time also when this PC is off.'));
    out.push(el('div', 'm', 'The message passes through ntfy.sh, a public service that is not ours. ntfy.sh, and Google or Apple who deliver it, can read what it says. ntfy.sh keeps it for some hours, and in backups for up to two weeks.'));
    if (p.on) {
      const m = el('div', 'picks col'), set = (v) => () => call('pushMode', v); m.append(el('span', 'lt', 'What is sent:'), choice('mode', 'full', p.mode, 'The text of the reminder', set('full')), choice('mode', 'short', p.mode, 'Only "A reminder is due."', set('short'))); out.push(m);
      const b = el('div', 'rbtns'); b.append(btn(steps ? 'Hide the steps' : 'Set up the phone', 'steps', '', () => toggleSteps(!steps)), btn('Send a test message', 'test', '', async () => { testing = 'Sending…'; drawPhone(true); const a = await call('pushTest'); testing = a.ok ? 'Sent. Your phone should ring now.' : a.error; drawPhone(true); })); out.push(b);
      if (testing) out.push(el('div', 'm said', testing));
      if (steps && address) {
        const ol = el('ol', 'steps'), li = (...n) => { const x = el('li'); x.append(...n); ol.append(x); return x; }, and = kind === 'android', url = and ? `ntfy://${address.server}/${address.topic}?display=Claude%20HQ` : `https://${address.server}/${address.topic}`;
        const pk = el('div', 'picks'); pk.append(el('span', 'lt', 'Your phone:'), choice('kind', 'android', kind, 'Android', () => { kind = 'android'; drawPhone(true); }), choice('kind', 'iphone', kind, 'iPhone', () => { kind = 'iphone'; drawPhone(true); })); out.push(pk);
        li(`Install the app "ntfy" from the ${and ? 'Play Store' : 'App Store'}, open it once and allow notifications.`);
        li(and ? 'Scan this code with the camera of the phone. The app opens and adds Claude HQ.' : 'Scan this code with the camera. A web page opens: copy the last part of its address, from "hq-reminders" on. In the app, press + and paste it.', qr(url));
        const copy = btn('Copy', 'copy', 'Copy the address', () => { navigator.clipboard.writeText(address.topic); toast('Copied.'); }), a = el('div', 'addr'); a.append(el('code', null, address.topic), copy);
        li('No camera? In the app, press + and type this name:', a);
        li('Press "Send a test message" here.');
        out.push(ol, el('div', 'm', `This name works like a password: who knows it can read the messages, so show it to nobody.${and ? ' If a message comes late, switch on "Instant delivery" for Claude HQ in the app.' : ''}`));
      }
      out.push(el('div', 'm', p.ahead ? `${p.ahead} ${p.ahead > 1 ? 'messages are' : 'message is'} handed over for the next three days.` : 'Nothing is due in the next three days, or it is being handed over now.'));
    } else if (p.hasAddress) {
      const b = el('div', 'rbtns'); b.append(btn('Make a new secret name', 'forget', 'When somebody else may know the old one. You then set up the phone again', async () => { const a = await call('pushForget'); if (a.ok) toast('The next time you switch it on, it gets a new name.'); })); out.push(b);
    }
    phone.replaceChildren(...out);
    if (had) { const x = [...phone.querySelectorAll('[data-k]')].find((y) => y.dataset.k === had && !y.disabled); if (x) x.focus({ preventScroll: true }); }
  }

  // ------------------------------------------------------------ drawing
  // Not while a mouse button is down in it (the line under the pointer would move away), nor while a time is typed in
  function draw(force) {
    if (!S || !panelShows('reminders')) return;
    if (pressed) return;
    const a = document.activeElement;
    if (!force && list.contains(a) && /^(date|time)$/.test(a.type)) return;
    for (const id of [...open]) if (!R().items.some((r) => r.id === id)) open.delete(id);
    if (st.id && !R().items.some((r) => r.id === st.id && r.due)) st.id = null;
    if (editing && !R().items.some((r) => r.id === editing.id)) { editing = null; line.value = ''; show(); toast('That reminder is not there any more.'); }
    const { push: p = {}, ...s } = R(), k = JSON.stringify([s, p.problem, p.stray, p.soon, D.localDay(now()), [...open], [...gone], st, showDone]);
    if (force || k !== key) {
      key = k; const had = list.contains(a) ? a.dataset.k : null;
      list.replaceChildren(...lines());
      if (had) { const x = [...list.querySelectorAll('[data-k]')].find((y) => y.dataset.k === had && !y.disabled); (x || box).focus({ preventScroll: true }); }
    }
    drawPhone();
  }
  const both = () => { draw(true); if (window.renderTodo) window.renderTodo(true); };
  box.append(top, list, phone);
  box.addEventListener('mousedown', (e) => { if (e.target.closest('.rlist, .rphone')) pressed = true; });
  addEventListener('mouseup', () => { if (pressed) setTimeout(() => { pressed = false; draw(); }, 0); }, true);
  addEventListener('blur', () => { pressed = false; });
  setInterval(() => { if (line.value.trim() || editing) show(); draw(); }, 20_000); // "tomorrow" becomes "today" at midnight
  hq.onShowSection((k) => { showSection(k, true); box.scrollTop = 0; });

  registerSection('reminders', { render: () => { draw(); }, box, focus: () => (editing ? I.text : line).focus({ preventScroll: true }) });
  window.Remind = { dues, dueText, madeBy, laterBox, finish, gone };
  show();
})();
