/* The plan usage meter in the top bar: the 5-hour and weekly Claude limits as Claude Code's /usage shows them
   ("5h 42% · 14:00 | Week 31% · Mon"), amber from 80 %, red from 95 %. Hovering shows every limit with its exact
   reset time and when it was last read; a click pins that panel open (click again, Escape or a click elsewhere
   closes it). Main reads the numbers (src/main.js, refreshUsage) and sends them with the normal state push; what to
   show, including "—" with a reason when a reading is missing, failed or too old, is src/usage.js (view). */
(() => {
  const btn = document.getElementById('usage');
  const pop = document.getElementById('usagePop');
  if (!btn || !pop || !window.Usage) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let pinned = false, hoverTimer = null, leaveTimer = null, lastKey = '', popKey = '';

  const current = () => window.Usage.view((typeof S !== 'undefined' && S && S.usage) || null, Date.now());

  function renderBar(v) {
    const segs = el('span', 'segs');
    v.items.forEach((i, n) => {
      if (n) segs.append(el('span', 'sep', '|'));
      const s = el('span', 'seg lv-' + i.level);
      s.append(el('b', null, i.short), document.createTextNode(' ' + i.text));
      if (i.reset) s.append(el('i', null, ' · ' + i.reset));
      segs.append(s);
    });
    btn.replaceChildren(segs);
    btn.dataset.state = v.state;
    btn.dataset.level = v.level || 'none';
    btn.setAttribute('aria-label', 'Claude plan usage: ' + window.Usage.barText(v));
  }

  function renderPop(v) {
    const u = (typeof S !== 'undefined' && S && S.usage) || {};
    const head = el('div', 'uhead');
    head.append(el('span', 'utitle', 'Claude plan usage'), el('span', 'grow'));
    const again = el('button', 'uagain', u.reading ? 'Reading…' : 'Read now');
    again.disabled = !!u.reading;
    again.title = 'Ask Claude Code for the numbers again now';
    again.onclick = (e) => { e.stopPropagation(); hq.usageRefresh(); };
    head.append(again);
    const body = el('div', 'ubody');
    for (const r of v.rows || []) {
      const row = el('div', 'urow lv-' + r.level);
      const top = el('div', 'utop');
      top.append(el('span', 'ulabel', r.label), el('span', 'grow'), el('span', 'upct', r.pct));
      const bar = el('div', 'ubar'); const fill = el('div', 'ufill');
      fill.style.width = r.percent == null ? '0' : Math.max(0, Math.min(100, r.percent)) + '%';
      bar.append(fill);
      row.append(top, bar, el('div', 'ureset', r.reset));
      body.append(row);
    }
    for (const n of v.notes || []) body.append(el('div', 'unote', n));
    body.append(el('div', 'usrc', 'From Claude Code (the same numbers as /usage). Read every 5 minutes and when Claude HQ gets the focus.'));
    pop.replaceChildren(head, body);
  }

  function place() {
    const r = btn.getBoundingClientRect();
    pop.style.top = Math.round(r.bottom + 4) + 'px';
    const w = pop.offsetWidth || 320;
    pop.style.left = Math.round(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))) + 'px';
  }
  const isOpen = () => !pop.classList.contains('hidden');
  function open() {
    const v = current(); renderPop(v);
    popKey = JSON.stringify([v.rows, v.notes, !!(S && S.usage && S.usage.reading)]);
    pop.classList.remove('hidden'); place();
    btn.setAttribute('aria-expanded', 'true');
  }
  function close() {
    pinned = false; pop.classList.add('hidden'); btn.classList.remove('pinned');
    btn.setAttribute('aria-expanded', 'false');
  }

  // called with every state push (app.js render) and every 30 s, so "x min ago", resets and staleness move on
  window.renderUsage = function renderUsage() {
    const v = current();
    const key = JSON.stringify([v.items, v.state, v.level]);
    if (key !== lastKey) { lastKey = key; renderBar(v); }
    // the open panel is rebuilt only when what it says changes: state pushes come with every hook event, and a
    // rebuild between mousedown and mouseup would swallow a click on "Read now"
    const pk = JSON.stringify([v.rows, v.notes, !!(S && S.usage && S.usage.reading)]);
    if (isOpen() && pk !== popKey) { popKey = pk; renderPop(v); place(); }
  };
  setInterval(() => window.renderUsage(), 30e3);
  // a narrow top bar drops the reset times from the bar (they stay in the details)
  const bar = document.getElementById('tabbar');
  if (bar && window.ResizeObserver) new ResizeObserver(() => btn.classList.toggle('tight', bar.clientWidth < 760)).observe(bar);

  btn.addEventListener('mouseenter', () => { clearTimeout(leaveTimer); if (!isOpen()) hoverTimer = setTimeout(open, 250); });
  btn.addEventListener('mouseleave', () => { clearTimeout(hoverTimer); if (!pinned) leaveTimer = setTimeout(() => { if (!pinned && !pop.matches(':hover')) close(); }, 250); });
  pop.addEventListener('mouseenter', () => clearTimeout(leaveTimer));
  pop.addEventListener('mouseleave', () => { if (!pinned) leaveTimer = setTimeout(() => { if (!pinned && !btn.matches(':hover')) close(); }, 250); });
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // a click does not keep the focus (Space / Enter later)
  btn.addEventListener('click', () => {
    clearTimeout(hoverTimer);
    if (pinned) { close(); return; }
    pinned = true; btn.classList.add('pinned'); open();
  });
  addEventListener('mousedown', (e) => { if (isOpen() && !e.target.closest('#usagePop') && !e.target.closest('#usage')) close(); });
  // Escape closes the panel and goes no further: it must not reach the terminal, where it would interrupt Claude
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) { e.stopPropagation(); e.preventDefault(); close(); } }, true);
  addEventListener('resize', () => { if (isOpen()) place(); });
})();
