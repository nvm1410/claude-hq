/* Live markdown editor (no framework). A contenteditable where every line is one <div> whose text is
   exactly that line's markdown source: markers (**, #, `, link URLs) are only styled, dimmed on the line
   with the caret and hidden on the others, and checkboxes are drawn over their "- [ ]" text by CSS.
   So the text is always the DOM text, and caret positions map 1:1 to offsets in the markdown. */
(function () {
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  const RX = {
    fence: /^\s*(```|~~~)/,
    hr: /^\s*([-*_])(\s*\1){2,}\s*$/,
    heading: /^(#{1,6})(\s+)(.*)$/,
    task: /^(\s*)([-*+] \[[ xX]\])(\s|$)(.*)$/,
    bullet: /^(\s*)([-*+])(\s)(.*)$/,
    ordered: /^(\s*)(\d+[.)])(\s)(.*)$/,
    quote: /^(\s*>\s?)(.*)$/,
    prefix: /^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)([.)]) |> )/,
  };
  const INLINE = '(`+)([^`]+?)\\1|\\*\\*(?=\\S)([^*]+?)\\*\\*|__(?=\\S)([^_]+?)__|\\*(?=[^\\s*])([^*]+?)\\*|(?<![\\w])_(?=[^\\s_])([^_]+?)_(?![\\w])|\\[([^\\]\\n]+)\\]\\(([^)\\s]+)\\)|(https?:\\/\\/[^\\s<>()\\]]*[^\\s<>()\\].,;:!?\'"])';

  function marker(parent, s) { parent.append(mk('span', 'mk', s)); }
  function inline(s, out) {
    const re = new RegExp(INLINE, 'g');
    let i = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > i) out.append(document.createTextNode(s.slice(i, m.index)));
      if (m[2] != null) { marker(out, m[1]); out.append(mk('span', 'code', m[2])); marker(out, m[1]); }
      else if (m[3] != null || m[4] != null) { const d = m[3] != null ? '**' : '__'; marker(out, d); const b = mk('span', 'b'); inline(m[3] ?? m[4], b); out.append(b); marker(out, d); }
      else if (m[5] != null || m[6] != null) { const d = m[5] != null ? '*' : '_'; marker(out, d); const b = mk('span', 'i'); inline(m[5] ?? m[6], b); out.append(b); marker(out, d); }
      else if (m[7] != null) {
        const url = m[8];
        const tab = url.match(/^hq:tab\/([0-9a-f]+)\/(\d+)$/), lead = url === 'hq:lead', asst = url === 'hq:assistant';
        marker(out, '[');
        const a = mk('span', tab ? 'a sent' : lead || asst ? 'a sent tl' : 'a'); a.dataset.href = url;
        if (tab) { a.dataset.tab = tab[1]; a.title = 'Sent to this session ' + new Date(+tab[2]).toLocaleString() + ' (click to open it)'; }
        else if (lead) { a.dataset.tab = 'lead'; a.title = 'Added by the Team Lead (click to open it)'; }
        else if (asst) { a.dataset.tab = 'assistant'; a.title = 'Added by the Assistant (click to open it)'; }
        else a.title = 'Ctrl+click to open ' + url;
        inline(m[7], a); out.append(a);
        marker(out, ']('); out.append(mk('span', 'mk url', url)); marker(out, ')');
      } else if (m[9]) { const a = mk('span', 'a', m[9]); a.dataset.href = m[9]; a.title = 'Ctrl+click to open'; out.append(a); }
      i = re.lastIndex;
    }
    if (i < s.length) out.append(document.createTextNode(s.slice(i)));
  }

  // one line -> <div>; `code` = inside a fenced block
  function renderLine(src, active, code) {
    const d = mk('div', 'ln' + (active ? ' act' : ''));
    let m;
    if (RX.fence.test(src)) { d.classList.add('fence'); d.append(mk('span', 'mk', src)); }
    else if (code) { d.classList.add('codeblock'); if (src) d.append(document.createTextNode(src)); }
    else if (RX.hr.test(src)) { d.classList.add('hr'); d.append(mk('span', 'mk', src)); }
    else if ((m = src.match(RX.heading))) { d.classList.add('h' + Math.min(m[1].length, 4)); marker(d, m[1] + m[2]); inline(m[3], d); }
    else if ((m = src.match(RX.task))) {
      const on = /\[[xX]\]/.test(m[2]);
      d.classList.add('task'); if (on) d.classList.add('checked');
      if (m[1]) d.append(document.createTextNode(m[1]));
      const box = mk('span', 'box' + (on ? ' on' : ''), m[2]); box.title = 'Click to tick (Ctrl+Enter)'; d.append(box);
      if (m[3]) d.append(document.createTextNode(m[3]));
      const body = mk('span', 'tbody'); inline(m[4], body); d.append(body);
    } else if ((m = src.match(RX.bullet))) {
      d.classList.add('li');
      if (m[1]) d.append(document.createTextNode(m[1]));
      d.append(mk('span', 'bul', m[2]), document.createTextNode(m[3])); inline(m[4], d);
    } else if ((m = src.match(RX.ordered))) {
      d.classList.add('li');
      if (m[1]) d.append(document.createTextNode(m[1]));
      d.append(mk('span', 'oln', m[2]), document.createTextNode(m[3])); inline(m[4], d);
    } else if ((m = src.match(RX.quote))) { d.classList.add('quote'); marker(d, m[1]); inline(m[2], d); }
    else inline(src, d);
    if (!src) d.append(document.createElement('br'));
    return d;
  }

  class MdEditor {
    constructor(host, opts = {}) {
      this.opts = opts;
      this.root = mk('div', 'md');
      this.root.contentEditable = 'true';
      this.root.spellcheck = false;
      host.append(this.root);
      this.lines = [''];
      this.active = -1;
      this.hist = { states: [{ text: '', s: 0, e: 0 }], i: 0, at: 0, kind: '' };
      this.composing = false; this.mouse = false;
      const r = this.root;
      r.addEventListener('beforeinput', (e) => this.onBeforeInput(e));
      r.addEventListener('input', (e) => { if (this.composing || e.isComposing) return; this.sync(e.inputType && e.inputType.startsWith('insert') ? 'type' : 'del'); });
      r.addEventListener('compositionstart', () => { this.composing = true; });
      r.addEventListener('compositionend', () => { this.composing = false; this.sync('type'); });
      r.addEventListener('keydown', (e) => this.onKey(e));
      r.addEventListener('paste', (e) => { e.preventDefault(); const t = e.clipboardData.getData('text/plain'); if (t) this.insert(t.replace(/\r\n?/g, '\n'), 'paste'); });
      r.addEventListener('copy', (e) => { const [s, f] = this.sel(); if (s === f) return; e.preventDefault(); e.clipboardData.setData('text/plain', this.text().slice(Math.min(s, f), Math.max(s, f))); });
      r.addEventListener('cut', (e) => { const [s, f] = this.sel(); if (s === f) return; e.preventDefault(); const a = Math.min(s, f), b = Math.max(s, f); e.clipboardData.setData('text/plain', this.text().slice(a, b)); this.edit(a, b, '', a, a, 'cut'); });
      r.addEventListener('dragstart', (e) => e.preventDefault());
      r.addEventListener('drop', (e) => e.preventDefault());
      r.addEventListener('mousedown', (e) => this.onMouseDown(e));
      r.addEventListener('click', (e) => this.onClick(e));
      r.addEventListener('keyup', () => this.selNotify());
      addEventListener('mouseup', () => {
        if (!this.mouse) return;
        this.mouse = false; this.updateActive(); this.selNotify();
        if (this.hasFocus()) { this.lastSel = this.sel()[1]; if (this.opts.onCursor) this.opts.onCursor(this.lastSel); }
      });
      document.addEventListener('selectionchange', () => {
        if (this.mouse || this.composing || !this.hasFocus()) return;
        this.updateActive();
        this.lastSel = this.sel()[1];
        if (this.opts.onCursor) this.opts.onCursor(this.lastSel);
      });
    }

    // ---------------------------------------------------------- model
    text() { return this.lines.join('\n'); }
    hasFocus() { const s = getSelection(); return s.rangeCount && this.root.contains(s.focusNode); }
    lineStart(li) { let o = 0; for (let i = 0; i < li; i++) o += this.lines[i].length + 1; return o; }
    lc(off) { // offset -> { li, col }
      let o = off;
      for (let i = 0; i < this.lines.length; i++) { if (o <= this.lines[i].length) return { li: i, col: o }; o -= this.lines[i].length + 1; }
      const li = this.lines.length - 1; return { li, col: this.lines[li].length };
    }
    indexOf(lineEl) { return Array.prototype.indexOf.call(this.root.children, lineEl); }

    setDoc(text, cursor = 0, hist = null) {
      this.lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
      const c = Math.max(0, Math.min(cursor || 0, this.text().length));
      this.hist = hist || { states: [{ text: this.text(), s: c, e: c }], i: 0, at: 0, kind: '' };
      this.active = -1;
      this.root.replaceChildren();
      this.render(this.lc(c).li);
      this.setSel(c, c, true);
      return this.hist;
    }
    // an outside change (auto-tick, quick capture): keep the caret where it was
    applyExternal(text) {
      const [s, f] = this.hasFocus() ? this.sel() : [this.lastSel || 0, this.lastSel || 0];
      this.lines = String(text).split('\n');
      const n = this.text().length;
      this.render(this.lc(Math.min(f, n)).li);
      if (this.hasFocus()) this.setSel(Math.min(s, n), Math.min(f, n));
      this.push('ext', Math.min(s, n), Math.min(f, n));
    }

    // ---------------------------------------------------------- DOM <-> text
    // Serialise whatever the browser left in the DOM (normally one div per line) and map DOM points to offsets.
    serialize(points) {
      const lines = [''];
      let len = 0, started = false, afterBlock = false;
      const res = points.map(() => null);
      const root = this.root;
      const isBlock = (n) => n.nodeType === 1 && (n.nodeName === 'DIV' || n.nodeName === 'P');
      const begin = () => { if (started) { lines.push(''); len += 1; } started = true; afterBlock = false; };
      const at = (node, off) => points.forEach((p, k) => { if (res[k] == null && p.node === node && p.offset === off) res[k] = len; });
      const walk = (node) => {
        if (node.nodeType === 3) {
          if (afterBlock) begin(); else started = true;
          const base = len, t = node.data.replace(/ /g, ' ');
          points.forEach((p, k) => { if (res[k] == null && p.node === node) res[k] = base + Math.min(p.offset, t.length); });
          lines[lines.length - 1] += t; len += t.length;
          return;
        }
        if (node.nodeType !== 1) return;
        if (node.nodeName === 'BR') {
          const placeholder = node.parentNode !== root && isBlock(node.parentNode) && node === node.parentNode.lastChild;
          if (placeholder) { if (!started) started = true; return; }
          if (afterBlock) begin();
          started = true; lines.push(''); len += 1;
          return;
        }
        const block = isBlock(node);
        if (block) begin(); else if (afterBlock) begin();
        const kids = node.childNodes;
        for (let i = 0; i < kids.length; i++) { at(node, i); walk(kids[i]); }
        at(node, kids.length);
        if (block) afterBlock = true;
      };
      const kids = root.childNodes;
      for (let i = 0; i < kids.length; i++) { at(root, i); walk(kids[i]); }
      at(root, kids.length);
      return { lines, res };
    }

    // selection as [anchor, focus] offsets, assuming our own one-div-per-line DOM
    sel() {
      const s = getSelection();
      if (!s.rangeCount || !this.root.contains(s.anchorNode)) return [this.lastSel || 0, this.lastSel || 0];
      return [this.pos(s.anchorNode, s.anchorOffset), this.pos(s.focusNode, s.focusOffset)];
    }
    pos(node, offset) {
      if (node === this.root) { const li = Math.min(offset, this.lines.length - 1); return offset >= this.lines.length ? this.text().length : this.lineStart(li); }
      let n = node; while (n && n.parentNode !== this.root) n = n.parentNode;
      if (!n) return 0;
      const li = this.indexOf(n);
      const r = document.createRange(); r.setStart(n, 0);
      try { r.setEnd(node, offset); } catch { return this.lineStart(li); }
      const L = this.lines[li] ? this.lines[li].length : 0, off = Math.min(r.toString().length, L);
      // a line that ends in a link (a → / TL chip) on a line not being edited: its "](url)" is hidden, so a point
      // after the last visible character (Ctrl+A, a click at the line's end) means the end of the whole line
      if (off < L && n.classList && !n.classList.contains('act')) {
        const rest = document.createRange();
        try { rest.setStart(node, offset); rest.setEnd(n, n.childNodes.length); } catch { return this.lineStart(li) + off; }
        const f = rest.cloneContents();
        if (f.querySelector && f.querySelector('.mk.url')) { f.querySelectorAll('.mk').forEach((x) => x.remove()); if (!f.textContent.length) return this.lineStart(li) + L; }
      }
      return this.lineStart(li) + off;
    }
    point(off) { // offset -> DOM point
      const { li, col } = this.lc(off);
      const ln = this.root.children[li];
      if (!ln) return { node: this.root, offset: 0 };
      const w = document.createTreeWalker(ln, NodeFilter.SHOW_TEXT);
      let c = col, t, last = null;
      while ((t = w.nextNode())) {
        if (c <= t.data.length) {
          // at a boundary, prefer the next visible text over a hidden marker
          if (c === t.data.length && t.parentNode.classList && t.parentNode.classList.contains('mk') && !ln.classList.contains('act')) { c -= t.data.length; last = t; continue; }
          return { node: t, offset: c };
        }
        c -= t.data.length; last = t;
      }
      return last ? { node: last, offset: last.data.length } : { node: ln, offset: 0 };
    }
    setSel(a, f, scroll) {
      const n = this.text().length;
      a = Math.max(0, Math.min(a, n)); f = Math.max(0, Math.min(f, n));
      const pa = this.point(a), pf = this.point(f);
      try { getSelection().setBaseAndExtent(pa.node, pa.offset, pf.node, pf.offset); } catch {}
      this.lastSel = f;
      if (scroll) { const ln = this.root.children[this.lc(f).li]; if (ln) ln.scrollIntoView({ block: 'nearest' }); }
    }

    render(activeLi) {
      this.active = activeLi;
      let code = false;
      const want = this.lines.map((src, i) => {
        const isFence = RX.fence.test(src);
        const inCode = code && !isFence;
        if (isFence) code = !code;
        return { src, act: i === activeLi, code: inCode, key: (i === activeLi ? 'A' : 'I') + (inCode ? 'C' : 'N') + src };
      });
      const kids = this.root.children;
      // drop anything that is not one of our line divs (the browser may add stray nodes)
      for (const n of [...this.root.childNodes]) if (n.nodeType !== 1 || n.nodeName !== 'DIV' || !n.dataset.key) n.remove();
      want.forEach((w, i) => {
        const cur = kids[i];
        if (cur && cur.dataset.key === w.key && cur.textContent === w.src) return;
        const d = renderLine(w.src, w.act, w.code); d.dataset.key = w.key;
        if (cur) cur.replaceWith(d); else this.root.append(d);
      });
      while (kids.length > want.length) kids[kids.length - 1].remove();
    }

    // after the browser edited the DOM itself (typing, deleting)
    sync(kind) {
      const s = getSelection();
      const pts = s.rangeCount ? [{ node: s.anchorNode, offset: s.anchorOffset }, { node: s.focusNode, offset: s.focusOffset }] : [];
      const { lines, res } = this.serialize(pts);
      this.lines = lines;
      const a = res[0] ?? 0, f = res[1] ?? a;
      this.render(this.lc(f).li);
      this.setSel(a, f);
      this.push(kind, a, f);
      this.changed();
    }
    updateActive() {
      if (!this.hasFocus()) return;
      const s = getSelection();
      let n = s.focusNode; while (n && n.parentNode !== this.root) n = n.parentNode;
      const li = n ? this.indexOf(n) : -1;
      if (li < 0 || li === this.active) return;
      const [a, f] = this.sel();
      this.render(li);
      this.setSel(a, f);
    }
    selNotify() {
      if (!this.opts.onSelect) return;
      const [a, f] = this.sel();
      this.opts.onSelect(Math.min(a, f), Math.max(a, f));
    }
    changed() { if (this.opts.onChange) this.opts.onChange(this.text()); }

    // ---------------------------------------------------------- edits we make ourselves
    edit(from, to, str, selA, selF = selA, kind = 'cmd') {
      const t = this.text();
      const nt = t.slice(0, from) + str + t.slice(to);
      this.lines = nt.split('\n');
      this.render(this.lc(selF).li);
      this.setSel(selA, selF);
      this.push(kind, selA, selF);
      this.changed();
      const ln = this.root.children[this.lc(selF).li]; if (ln) ln.scrollIntoView({ block: 'nearest' });
    }
    insert(str, kind = 'type') {
      const [a, f] = this.sel(); const s = Math.min(a, f), e = Math.max(a, f);
      this.edit(s, e, str, s + str.length, s + str.length, kind);
    }
    replaceLine(li, str) {
      const s = this.lineStart(li);
      const [a, f] = this.sel();
      const delta = str.length - this.lines[li].length;
      const adj = (o) => (o > s + this.lines[li].length ? o + delta : Math.min(o, s + str.length));
      this.edit(s, s + this.lines[li].length, str, adj(a), adj(f));
    }
    push(kind, s, e) {
      const h = this.hist, now = Date.now(), text = this.text();
      if (h.states[h.i] && h.states[h.i].text === text) { h.states[h.i].s = s; h.states[h.i].e = e; return; }
      h.states.length = h.i + 1;
      if (kind === 'type' && h.kind === 'type' && now - h.at < 1200 && h.i > 0) h.states[h.i] = { text, s, e };
      else { h.states.push({ text, s, e }); h.i++; }
      if (h.states.length > 400) { h.states.shift(); h.i--; }
      h.kind = kind; h.at = now;
    }
    undo(dir) {
      const h = this.hist;
      const j = h.i + dir;
      if (j < 0 || j >= h.states.length) return;
      // the state we leave keeps the caret of where we are now, so redo lands there
      h.i = j; h.kind = '';
      const st = h.states[j];
      this.lines = st.text.split('\n');
      this.render(this.lc(st.e).li);
      this.setSel(st.s, st.e, true);
      this.changed();
    }

    newline() {
      const [a, f] = this.sel(); const s = Math.min(a, f), e = Math.max(a, f);
      const { li, col } = this.lc(s);
      const line = this.lines[li];
      const m = line.match(RX.prefix);
      if (m && s === e && col >= m[0].length) {
        if (line.slice(m[0].length).trim() === '') { // empty item: end the list
          const ls = this.lineStart(li);
          return this.edit(ls, ls + line.length, '', ls, ls);
        }
        let p = m[0];
        if (/\[[ xX]\]/.test(p)) p = m[1] + p.trim().replace(/\[[xX]\]/, '[ ]').replace(/^([-*+]) \[ \]$/, '$1 [ ] ');
        if (m[3]) p = m[1] + (+m[3] + 1) + m[4] + ' ';
        if (!p.endsWith(' ')) p += ' ';
        return this.edit(s, e, '\n' + p, s + 1 + p.length);
      }
      this.edit(s, e, '\n', s + 1);
    }

    selLines() { const [a, f] = this.sel(); return [this.lc(Math.min(a, f)).li, this.lc(Math.max(a, f)).li, a, f]; }
    mapLines(fn) {
      const [l0, l1, a, f] = this.selLines();
      const from = this.lineStart(l0), oldBlock = this.lines.slice(l0, l1 + 1);
      const newBlock = oldBlock.map(fn);
      const d0 = newBlock[0].length - oldBlock[0].length;
      const dAll = newBlock.join('\n').length - oldBlock.join('\n').length;
      const adj = (o) => { const { li } = this.lc(o); return Math.max(from, li === l0 ? o + d0 : o + dAll); };
      this.edit(from, from + oldBlock.join('\n').length, newBlock.join('\n'), adj(a), adj(f));
    }
    wrap(d) {
      const [a, f] = this.sel(); const s = Math.min(a, f), e = Math.max(a, f);
      const t = this.text(), L = d.length;
      if (s === e) return this.edit(s, s, d + d, s + L);
      const inner = t.slice(s, e);
      if (t.slice(s - L, s) === d && t.slice(e, e + L) === d) return this.edit(s - L, e + L, inner, s - L, e - L);
      if (inner.length >= 2 * L && inner.startsWith(d) && inner.endsWith(d)) return this.edit(s, e, inner.slice(L, -L), s, e - 2 * L);
      this.edit(s, e, d + inner + d, s + L, e + L);
    }
    link() {
      const [a, f] = this.sel(); const s = Math.min(a, f), e = Math.max(a, f);
      const inner = this.text().slice(s, e) || 'link';
      const isUrl = /^https?:\/\//.test(inner);
      const str = isUrl ? `[link](${inner})` : `[${inner}](https://)`;
      const urlAt = isUrl ? s + 1 : s + inner.length + 3;
      this.edit(s, e, str, urlAt, isUrl ? s + 5 : urlAt + 8);
    }
    heading(n) {
      this.mapLines((l) => {
        const m = l.match(/^(#{1,6})\s+(.*)$/);
        const body = m ? m[2] : l;
        const cur = m ? m[1].length : 0;
        const next = n == null ? (cur >= 3 ? 0 : cur + 1) : (cur === n ? 0 : n);
        return next ? '#'.repeat(next) + ' ' + body : body;
      });
    }
    bullet() {
      this.mapLines((l) => {
        let m;
        if ((m = l.match(/^(\s*)([-*+]) \[[ xX]\] ?(.*)$/))) return m[1] + '- ' + m[3];
        if ((m = l.match(/^(\s*)[-*+] (.*)$/))) return m[1] + m[2];
        m = l.match(/^(\s*)(?:\d+[.)] )?(.*)$/); return m[1] + '- ' + m[2];
      });
    }
    task() {
      this.mapLines((l) => {
        let m;
        if ((m = l.match(/^(\s*)[-*+] \[[ xX]\] ?(.*)$/))) return m[1] + m[2];
        if ((m = l.match(/^(\s*)[-*+] (.*)$/))) return m[1] + '- [ ] ' + m[2];
        m = l.match(/^(\s*)(?:\d+[.)] )?(.*)$/); return m[1] + '- [ ] ' + m[2];
      });
    }
    toggleCheck(li) {
      if (li == null) {
        const [l0, l1] = this.selLines();
        const allTasks = this.lines.slice(l0, l1 + 1).every((l) => RX.task.test(l));
        if (!allTasks) return this.task();
        return this.mapLines((l) => l.replace(/^(\s*[-*+] )\[([ xX])\]/, (_, p, c) => p + (c === ' ' ? '[x]' : '[ ]')));
      }
      const l = this.lines[li];
      if (!RX.task.test(l)) return;
      this.replaceLine(li, l.replace(/^(\s*[-*+] )\[([ xX])\]/, (_, p, c) => p + (c === ' ' ? '[x]' : '[ ]')));
    }
    indent(dir) {
      this.mapLines((l) => (dir > 0 ? '  ' + l : l.replace(/^ {1,2}|^\t/, '')));
    }

    // ---------------------------------------------------------- events
    onBeforeInput(e) {
      const t = e.inputType || '';
      if (t === 'insertParagraph' || t === 'insertLineBreak') { e.preventDefault(); this.newline(); }
      else if (t === 'historyUndo') { e.preventDefault(); this.undo(-1); }
      else if (t === 'historyRedo') { e.preventDefault(); this.undo(1); }
      else if (t === 'insertFromDrop' || t === 'deleteByDrag') e.preventDefault();
      else if (t.startsWith('format')) e.preventDefault();
      else if ((t.startsWith('delete') || t === 'insertText') && !this.composing) {
        // deleting or typing over a selection: do it on the text, as cut does. The browser skips hidden markdown
        // (the "](url)" of a → / TL chip), which would be left behind after Ctrl+A, Delete.
        const [s, f] = this.sel(); if (s === f) return;
        const a = Math.min(s, f), b = Math.max(s, f), ins = t === 'insertText' ? (e.data || '') : '';
        e.preventDefault();
        this.edit(a, b, ins, a + ins.length, a + ins.length, ins ? 'type' : 'del');
      }
    }
    onKey(e) {
      const k = e.key.toLowerCase(), c = e.ctrlKey || e.metaKey;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (c && !e.shiftKey && !e.altKey) {
        if (k === 'b') { stop(); return this.wrap('**'); }
        if (k === 'i') { stop(); return this.wrap('*'); }
        if (k === 'e' || k === '`') { stop(); return this.wrap('`'); }
        if (k === 'k') { stop(); return this.link(); }
        if (k === 'h') { stop(); return this.heading(); }
        if (k === 'z') { stop(); return this.undo(-1); }
        if (k === 'y') { stop(); return this.undo(1); }
        if (k === 'enter') { stop(); return this.toggleCheck(); }
        if (k === 'u') { stop(); return; } // no underline in markdown
      }
      if (c && e.shiftKey && !e.altKey) {
        if (k === 'z') { stop(); return this.undo(1); }
        if (e.code === 'Digit8') { stop(); return this.bullet(); }
        if (e.code === 'Digit9') { stop(); return this.task(); }
      }
      if (c && e.altKey && /^Digit[1-4]$/.test(e.code)) { stop(); return this.heading(+e.code.slice(5)); }
      if (e.key === 'Tab' && !c && !e.altKey) {
        const [l0] = this.selLines();
        if (RX.prefix.test(this.lines[l0]) || e.shiftKey) { stop(); return this.indent(e.shiftKey ? -1 : 1); }
        stop(); return this.insert('  ');
      }
      if (e.key === 'Backspace' && !c && !e.altKey && !e.shiftKey) {
        // at the start of a list item's text: drop the bullet / checkbox, keep the text
        const [a, f] = this.sel();
        if (a === f) {
          const { li, col } = this.lc(f);
          const m = this.lines[li].match(RX.prefix);
          if (m && col === m[0].length && col > 0) {
            stop();
            const ls = this.lineStart(li);
            return this.edit(ls + m[1].length, ls + m[0].length, '', ls + m[1].length);
          }
        }
      }
    }
    onMouseDown(e) {
      const box = e.target.closest && e.target.closest('.box');
      if (box) {
        e.preventDefault();
        const ln = box.closest('.ln');
        this.toggleCheck(this.indexOf(ln));
        return;
      }
      if (e.button === 0) this.mouse = true;
    }
    onClick(e) {
      const a = e.target.closest && e.target.closest('.a');
      if (!a) return;
      if (a.dataset.tab) { if (this.opts.onOpenTab) this.opts.onOpenTab(a.dataset.tab); return; }
      if ((e.ctrlKey || e.metaKey) && this.opts.onOpenUrl) this.opts.onOpenUrl(a.dataset.href);
    }
    focus() { this.root.focus({ preventScroll: true }); this.setSel(this.lastSel || 0, this.lastSel || 0, true); }
  }

  window.MdEditor = MdEditor;
  window.MdEditor.RX = RX;
})();
