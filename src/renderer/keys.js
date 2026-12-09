/* Keys: the fifth section in the side panel (the key icon, Ctrl+Shift+5). The manager's secrets, env-style
   (NAME = value), encrypted by main. This page gets names, descriptions, folder limits and usage only; a value
   comes here only for Reveal (one key, on a click, shown for a few seconds). Copy happens in main, so the value
   never even passes through the page. Sessions use keys through keys_run and never see values. */
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
  const when = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const DOTS = '••••••••••••';
  const REVEAL_MS = 5000;
  let editing = null;        // key name being edited, or 'new'
  const usageOpen = new Set();
  const open = new Set();    // keys the manager unfolded; every key starts as one line (name, last used)
  let revealed = null;       // { name, value } for a few seconds after Reveal
  let revealTimer = null;
  let lastBox = null, dirty = false, lastSig = '', seenAsked = 0;
  let folderList = null;     // folder suggestions for the "limit to" field
  // An open Add / Edit form is rebuilt only by its own Save / Cancel. When something else re-renders the list (a click on
  // another key, Reveal), what was typed is copied over to the new form at once; the copy is dropped right after.
  let carry = null;          // { key, name, value, desc, projects } only during one re-render
  let focusForm = null;      // the form to focus once, right after it was opened
  function carryForm(box) {
    const f = box && box.querySelector('.kform'); if (!f) return;
    const g = (k) => { const x = f.querySelector(`[data-k="${k}"]`); return x ? x.value : ''; };
    carry = { key: f.dataset.form, name: g('name'), value: g('value'), desc: g('desc'), projects: g('projects'), plain: !!f.querySelector('.kval.plain') };
  }

  const all = () => (S && S.keys) || [];

  async function folders() {
    if (folderList) return folderList;
    const set = new Map();
    const add = (p) => { if (p) set.set(p.toLowerCase(), p); };
    for (const t of (S ? S.tabs : [])) add(t.cwd);
    for (const k of all()) for (const p of k.projects) add(p);
    for (const r of (S ? S.roots : [])) {
      try { for (const e of await hq.listDir(r)) if (e.dir && !e.name.startsWith('.') && e.name !== 'node_modules') add(join(r, e.name)); } catch {}
    }
    folderList = [...set.values()].sort((a, b) => a.localeCompare(b));
    return folderList;
  }

  // ------------------------------------------------------------ add / edit form
  function form(k) {
    const isNew = !k;
    const f = el('div', 'rform kform'); f.dataset.form = isNew ? 'new' : k.name;
    const row = (label, node, wide) => { const r = el('label', 'rrow' + (wide ? ' wide' : '')); r.append(el('span', null, label), node); f.append(r); return node; };
    const name = row('Name (like an environment variable)', el('input'), true);
    name.dataset.k = 'name'; name.value = k ? k.name : ''; name.placeholder = 'e.g. BASE_RPC_URL'; name.spellcheck = false; name.autocomplete = 'off';
    name.oninput = () => { const p = name.selectionStart; name.value = name.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'); name.setSelectionRange(p, p); };
    // the value box is masked like a password; multi-line values (a PEM key) work too
    const val = el('textarea', 'kval'); val.rows = 2; val.spellcheck = false; val.autocomplete = 'off'; val.dataset.k = 'value';
    val.placeholder = isNew ? 'the secret value' : 'leave empty to keep the current value; type or paste to replace it';
    const vwrap = el('div', 'kvalrow');
    const show = el('button', 'kshow', 'show'); show.type = 'button'; show.title = 'Show what you are typing';
    show.onmousedown = (e) => e.preventDefault();
    show.onclick = () => { const on = val.classList.toggle('plain'); show.textContent = on ? 'hide' : 'show'; };
    vwrap.append(val, show);
    row(isNew ? 'Value' : 'New value (optional)', vwrap, true);
    const desc = row('Description (optional)', el('input'), true); desc.dataset.k = 'desc'; desc.value = k ? k.desc : ''; desc.placeholder = 'what it is for, e.g. Base mainnet RPC (Alchemy)';
    const proj = el('textarea'); proj.rows = 2; proj.dataset.k = 'projects'; proj.value = k ? k.projects.join('\n') : ''; proj.placeholder = 'empty = every project may use it; or one folder per line, e.g. D:\\Code\\liquidity';
    const pick = el('select', 'kpick'); pick.append(new Option('Add a folder…', ''));
    folders().then((list) => { for (const x of list) pick.append(new Option(x, x)); });
    pick.onchange = () => { if (pick.value) { proj.value = (proj.value.trim() ? proj.value.trim() + '\n' : '') + pick.value; pick.value = ''; } };
    const pw = el('div', 'kprojrow'); pw.append(proj, pick);
    row('Only for these project folders (optional)', pw, true);
    if (carry && carry.key === f.dataset.form) {
      name.value = carry.name; val.value = carry.value; desc.value = carry.desc; proj.value = carry.projects;
      if (carry.plain) { val.classList.add('plain'); show.textContent = 'hide'; }
    }
    carry = null;
    const act = el('div', 'lact');
    const cancel = el('button', null, 'Cancel');
    const save = el('button', 'primary', isNew ? 'Add key' : 'Save');
    const wipe = () => { val.value = ''; };
    cancel.onclick = () => { wipe(); editing = null; rerender(true); };
    save.onclick = async () => {
      save.disabled = true;
      const r = await hq.keysSet({ oldName: k ? k.name : null, name: name.value, value: val.value, desc: desc.value, projects: proj.value });
      save.disabled = false;
      if (!r.ok) { toast(r.error); return; }
      wipe(); editing = null; rerender(true);
      toast(isNew ? `Added ${r.name}. Sessions can now use it with keys_run.` : `Saved ${r.name}.`);
    };
    f.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel.click(); } if (e.key === 'Enter' && e.ctrlKey) save.click(); };
    act.append(el('span', 'kformnote', 'Encrypted on this PC (Windows DPAPI). Sessions see the name, never the value.'), el('span', 'grow'), cancel, save);
    f.append(act);
    if (focusForm === f.dataset.form) { focusForm = null; setTimeout(() => (isNew ? name : val).focus(), 0); }
    return f;
  }

  // ------------------------------------------------------------ one key
  function usageRow(u) {
    const r = el('div', 'kurow' + (u.hidden || u.refused ? ' flag' : ''));
    r.append(el('span', 'kuw', when(u.at)), el('span', 'kub', u.by || ''));
    if (u.what) r.append(el('span', 'kuc', u.what));
    else {
      r.append(el('span', 'kuc', u.cmd || ''));
      const res = u.refused ? `refused: ${u.refused}` : `exit ${u.exit}${u.ms != null ? ' · ' + (u.ms / 1000).toFixed(1) + ' s' : ''}`;
      r.append(el('span', 'kux', res));
      if (u.hidden) r.append(el('span', 'kuf', `⚑ value hidden ${u.hidden}× in its output`));
      if (u.cwd) r.append(el('span', 'kud', 'in ' + u.cwd));
    }
    return r;
  }
  function card(k) {
    if (editing === k.name) { const c = el('div', 'kkey editing'); c.append(form(k)); return c; }
    const recentFlags = k.usage.filter((u) => u.hidden || u.refused).length;
    const isOpen = open.has(k.name) || (revealed && revealed.name === k.name);
    const c = el('div', 'kkey' + (isOpen ? ' open' : ' folded'));
    const head = el('div', 'khead');
    head.append(el('span', 'chev', isOpen ? '▾' : '▸'), el('span', 'kname', k.name));
    const used = el('span', 'kused', k.lastUsed ? 'used ' + ago(k.lastUsed.at) : 'not used yet');
    if (k.lastUsed) used.title = `last used ${when(k.lastUsed.at)} by ${k.lastUsed.by}`;
    head.append(used);
    if (recentFlags) { const fl = el('span', 'chip flag', `⚑ ${recentFlags}`); fl.title = 'Uses whose output contained the value (hidden) or that were refused: see Usage'; head.append(fl); }
    head.onclick = () => { if (open.has(k.name)) open.delete(k.name); else open.add(k.name); rerender(true); };
    if (k.desc && !isOpen) head.title = k.desc;
    c.append(head);
    if (!isOpen) return c;
    if (k.desc) c.append(el('div', 'kdesc', k.desc));
    if (k.projects.length) c.append(el('div', 'kprojs', 'Only for: ' + k.projects.join(' · ')));
    const vr = el('div', 'kvalue');
    const shown = revealed && revealed.name === k.name;
    const v = el('code', 'kv' + (shown ? ' on' : ''), shown ? revealed.value : (k.hasValue ? DOTS : '(no value: edit to enter it)'));
    vr.append(v);
    const B = (label, fn, cls, title) => { const b = el('button', cls || null, label); b.onclick = fn; if (title) b.title = title; return b; };
    vr.append(
      B(shown ? 'Hide' : 'Reveal', () => (shown ? hideReveal() : reveal(k.name)), 'ksm', `Show the value for ${REVEAL_MS / 1000} seconds`),
      B('Copy', () => copy(k.name), 'ksm', 'Copy the value to the clipboard; it is kept out of Windows clipboard history and cleared after about 30 seconds'),
    );
    c.append(vr);
    const meta = el('div', 'kmeta');
    meta.append(el('span', null, `added ${when(k.createdAt)}`));
    if (k.updatedAt && k.updatedAt !== k.createdAt) meta.append(el('span', null, `changed ${when(k.updatedAt)}`));
    meta.append(el('span', null, k.lastUsed ? `last used ${when(k.lastUsed.at)} by ${k.lastUsed.by}` : 'not used yet'));
    c.append(meta);
    const act = el('div', 'lact');
    act.append(B('Edit', () => { editing = k.name; focusForm = k.name; rerender(true); }, null, 'Change the name, description or folders, or replace the value (the old one is never shown)'));
    act.append(B(`Usage (${k.usage.length})`, () => { if (usageOpen.has(k.name)) usageOpen.delete(k.name); else usageOpen.add(k.name); rerender(true); }));
    act.append(el('span', 'grow'));
    act.append(B('Delete', async () => {
      const ok = await modal(`Delete the key ${k.name}?`, 'Its encrypted value and its usage log are deleted from this PC and cannot be restored. Sessions that use it will get "no key named ' + k.name + '" until you add it again.', ['Delete key', 'Cancel']);
      if (ok === 0) { if (revealed && revealed.name === k.name) hideReveal(); await hq.keysRemove(k.name); toast(`Deleted ${k.name}.`); }
    }, 'rdel'));
    c.append(act);
    if (usageOpen.has(k.name)) {
      const u = el('div', 'kusage');
      const list = k.usage.slice().reverse();
      if (!list.length) u.append(el('div', 'lempty', 'Not used yet.'));
      for (const x of list) u.append(usageRow(x));
      c.append(u);
    }
    return c;
  }

  async function reveal(name) {
    const r = await hq.keysReveal(name);
    if (!r.ok) { toast(r.error); return; }
    revealed = { name, value: r.value };
    clearTimeout(revealTimer);
    revealTimer = setTimeout(hideReveal, REVEAL_MS);
    rerender(true);
  }
  // hide it again; also scrub it from the page when the section is not on screen (no re-render happens then)
  function hideReveal() {
    clearTimeout(revealTimer); revealed = null;
    for (const v of document.querySelectorAll('#keysView .kv.on')) { v.textContent = DOTS; v.classList.remove('on'); }
    lastSig = '';
    // the value is scrubbed above; an open Add / Edit form is left alone (it redraws on its Save / Cancel)
    if (!(editing && lastBox && lastBox.querySelector('.kform'))) rerender(true);
  }
  async function copy(name) {
    const r = await hq.keysCopy(name);
    toast(r.ok ? `Copied ${name}. The clipboard is cleared in ${r.seconds} s (if it still holds it); it is kept out of clipboard history.` : r.error);
  }

  function render(box) {
    lastBox = box;
    // seeing the section clears the badge (uses whose output had to be hidden, refusals)
    if (S && S.keysFlagged && Date.now() - seenAsked > 2000) { seenAsked = Date.now(); hq.keysSeen(); }
    const ae = document.activeElement;
    if (ae && box.contains(ae) && /^(TEXTAREA|INPUT|SELECT)$/.test(ae.tagName)) { dirty = true; return; }
    if (editing && box.querySelector('.kform')) { dirty = true; return; }
    dirty = false;
    const sig = JSON.stringify([all(), editing, [...usageOpen], [...open], revealed && revealed.name]);
    if (sig === lastSig && box.firstChild && box.firstChild.classList.contains('keys')) return;
    lastSig = sig;
    const keep = box.scrollTop;
    const wrap = el('div', 'pbook keys');
    const top = el('div', 'rtop');
    // the long explanation lives in a tooltip (ⓘ); the list itself is one line per key
    const info = el('span', 'linfo', 'ⓘ');
    info.title = 'Secrets that act like environment variables. Sessions see the names (keys_list) and use them through keys_run: Claude HQ runs their command with the key set, and hides the value everywhere in the output. No session can read a value.\n\nHiding the value protects against accidents (a stack trace or debug print showing an RPC URL). It is not a sandbox: a command written to leak a value on purpose can. Values are encrypted for your Windows user, so a copy of the disk is useless, but programs running as you could decrypt them.\n\nClick a key for its description, folder limits, Reveal / Copy and its usage log.';
    top.append(info, el('span', 'grow'));
    const add = el('button', 'primary', '+ Add key'); add.onclick = () => { editing = 'new'; focusForm = 'new'; rerender(true); };
    top.append(add);
    wrap.append(top);
    if (editing === 'new') { const c = el('div', 'kkey editing'); c.append(form(null)); wrap.append(c); }
    const list = all();
    if (!list.length && editing !== 'new') wrap.append(el('div', 'lempty', 'No keys yet. + Add key to store one (e.g. BASE_RPC_URL).'));
    for (const k of list) wrap.append(card(k));
    box.replaceChildren(wrap);
    box.scrollTop = keep;
  }
  function rerender(force) {
    if (!lastBox || !panelShows('keys')) return;
    if (force) { const ae = document.activeElement; if (ae && lastBox.contains(ae)) ae.blur(); dirty = false; if (!editing) lastBox.replaceChildren(); }
    if (force && lastBox.querySelector('.kform')) { carryForm(lastBox); lastBox.replaceChildren(); }
    render(lastBox);
    carry = null; // never kept past this re-render
  }
  document.addEventListener('focusout', () => setTimeout(() => {
    if (!dirty || !lastBox || !panelShows('keys')) return;
    const ae = document.activeElement;
    if (ae && lastBox.contains(ae)) return;
    if (!editing) render(lastBox);
  }, 0));

  registerSection('keys', { render, box: document.querySelector('#keysView') });
})();
