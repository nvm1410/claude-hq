// The Phone window (☰ menu → Phone…): pair a phone with a one-time code, see the paired ones, remove one. What a paired
// phone may do is decided in src/phone-actions.js. Closing the window takes the code away. Its parts stay in place while
// it is open and only their text changes, so a press is never lost to a redraw.
(() => {
  let box = null, close = null, key = '', armed = '', armTimer = null, known = null;
  const LINK = {
    wait: 'Connecting to the small server…',
    ok: 'Connected: what you press on the phone arrives here within seconds.',
    off: 'The phone page is not set up: it needs HQ_PHONE_URL and HQ_PHONE_TOKEN in Keys.',
    old: 'The small server does not know the buttons yet: it has to be updated first.',
    failed: 'No connection to the small server right now (is Tailscale on?).',
  };
  const CAN = 'A paired phone can tick to-dos, approve or reject lessons, read your notes and add a line to one. Nothing else.';

  window.openPhone = function openPhone() {
    if (box) return;
    const restore = rememberFocus();
    const back = h('div', 'modal-back'); back.id = 'phoneBox';
    const b = h('div', 'modal'); b.setAttribute('role', 'dialog'); b.setAttribute('aria-label', 'Phone'); b.tabIndex = -1;
    const p = {};
    const part = (name, cls) => (p[name] = h('div', cls));
    const body = h('div', 'mbody');
    body.append(part('link'), part('can', 'ph2'), part('list'), part('code', 'pcode'), part('left', 'pleft'), part('bad', 'pbad'));
    const row = h('div', 'mrow');
    p.pair = h('button', 'primary', 'Pair a phone'); p.done = h('button', null, 'Close');
    row.append(p.pair, p.done);
    b.append(h('div', 'mtitle', 'Phone'), body, row); back.append(b); document.body.append(back);
    p.can.textContent = CAN;
    p.pair.onclick = async () => { const r = await hq.phonePair(!(S.phone || {}).pairing); if (r && !r.ok) toast(r.error); };
    const keys = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (e.type === 'keyup') close(); } };
    addEventListener('keydown', keys, true); addEventListener('keyup', keys, true);
    const timer = setInterval(draw, 1000);
    close = () => {
      clearInterval(timer); removeEventListener('keydown', keys, true); removeEventListener('keyup', keys, true);
      back.remove(); box = close = null; armed = ''; key = '';
      if ((S.phone || {}).pairing) hq.phonePair(false);
      restore();
    };
    p.done.onclick = () => close();
    back.onclick = (e) => { if (e.target === back) close(); };
    box = p; known = null;
    draw(); p.pair.focus();
  };

  function draw() {
    if (!box || !S) return;
    const d = S.phone || { phones: [], link: 'off' }, c = d.pairing && d.pairing.until > Date.now() ? d.pairing : null;
    const set = (el, t) => { if (el.textContent !== t) el.textContent = t; el.classList.toggle('hidden', !t); };
    set(box.link, LINK[d.link] || LINK.failed);
    set(box.code, c ? c.code.slice(0, 3) + ' ' + c.code.slice(3) : '');
    const s = c ? Math.max(0, Math.round((c.until - Date.now()) / 1000)) : 0;
    set(box.left, c ? `On the phone: open the Claude HQ page, tap Notes and type this code. Good for ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}${c.left < 5 ? `, ${c.left} ${c.left === 1 ? 'try' : 'tries'} left` : ''}.` : '');
    set(box.bad, c ? '' : d.pairNote || '');
    set(box.pair, c ? 'Take the code away' : 'Pair a phone');
    // a phone that was paired just now
    const ids = d.phones.map((x) => x.id);
    if (known) for (const x of d.phones) if (!known.includes(x.id)) toast(`Paired: ${x.name}`);
    known = ids;
    const k = JSON.stringify([d.phones, armed, Math.floor(Date.now() / 60000)]);
    if (k === key) return;
    key = k;
    const rows = new Map([...box.list.children].map((r) => [r.dataset.id, r]));
    if (!d.phones.length) { box.list.replaceChildren(h('div', 'pleft', 'No phone is paired yet.')); return; }
    for (const r of [...box.list.children]) if (!ids.includes(r.dataset.id)) r.remove();
    for (const x of d.phones) {
      let r = rows.get(x.id);
      if (!r) {
        r = h('div', 'prow'); r.dataset.id = x.id;
        const n = h('div', 'pname'); n.append(h('span'), h('span', 'pseen'));
        const b = h('button', null, 'Remove');
        b.onclick = async () => {
          if (armed !== x.id) { armed = x.id; clearTimeout(armTimer); armTimer = setTimeout(() => { armed = ''; draw(); }, 4000); draw(); return; }
          armed = ''; const a = await hq.phoneRemove(x.id); toast(a && a.ok ? `Removed: ${x.name}. It can't do or read anything any more.` : (a && a.error) || 'That did not work.');
        };
        r.append(n, b); box.list.append(r);
      }
      r.querySelector('.pname span').textContent = x.name;
      r.querySelector('.pseen').textContent = `paired ${ago(x.createdAt)} · last used ${ago(x.lastSeen)}`;
      const b = r.querySelector('button'); b.textContent = armed === x.id ? 'Click again to remove' : 'Remove'; b.classList.toggle('arm', armed === x.id);
    }
  }
  window.renderPhone = draw;
})();
