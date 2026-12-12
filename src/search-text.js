// Text matching for the search (src/search.js): shared by the search worker and the window (window.SearchText).
// Plain functions, no require, no DOM.
//
// How a query matches:
// - capital letters don't matter;
// - a letter typed without an accent also finds the accented one ("tieng viet" finds "tiếng Việt"); a letter typed
//   with an accent finds only that one. Composed and decomposed accents are the same;
// - a space in the query matches any run of spaces, line breaks and Markdown marks (* _ `), so text copied from the
//   terminal is found in the conversation's Markdown;
// - everything else is literal: no wildcards.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SearchText = api;
}(typeof self !== 'undefined' ? self : this, function () {
  const ACCENTED = /[À-ɏḀ-ỿ]/g, MARK = /[̀-ͯ]/, MARKS = /[̀-ͯ]+/g;
  const PLAIN = { 'đ': 'd', 'ð': 'd', 'ł': 'l', 'ø': 'o', 'ı': 'i', 'ħ': 'h', 'ŧ': 't' };
  const bases = new Map(); // accented letter -> its plain letter (one character each)
  function base(c) {
    let b = bases.get(c);
    if (b === undefined) { b = PLAIN[c] || c.normalize('NFD').replace(MARKS, ''); if (b.length !== 1) b = c; bases.set(c, b); }
    return b;
  }
  // lower case, the same length as the input ("İ" alone would become two characters)
  function lower(s) {
    const l = s.toLowerCase();
    if (l.length === s.length) return l;
    let out = '';
    for (let i = 0; i < s.length; i++) { const c = s[i].toLowerCase(); out += c.length === 1 ? c : s[i]; }
    return out;
  }
  // { flat, map }: the text as it is compared. map = null when flat has one character for each of the text's own,
  // else map[i] is where flat[i] stands in the text (and map[flat.length] the text's length)
  function fold(text) {
    const low = lower(String(text));
    if (!MARK.test(low)) return { flat: low.replace(ACCENTED, base), map: null };
    let kept = ''; const map = [];
    for (let i = 0; i < low.length; i++) { const c = low.charCodeAt(i); if (c >= 0x300 && c <= 0x36f) continue; kept += low[i]; map.push(i); }
    map.push(low.length);
    return { flat: kept.replace(ACCENTED, base), map };
  }

  const JOIN = '([\\s*_`]+)';
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // a compiled query, or null when there is nothing to look for
  function query(q) {
    const words = String(q || '').normalize('NFC').split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const low = words.map(lower), flat = words.map((w) => fold(w).flat);
    return { re: new RegExp(flat.map(esc).join(JOIN), 'g'), low, flat, strict: low.some((w, i) => w !== flat[i]) };
  }
  // the accents typed in the query are the ones in the text
  function accentsOk(text, f, q, m) {
    let at = m.index;
    for (let i = 0; i < q.low.length; i++) {
      const a = f.map ? f.map[at] : at, end = at + q.flat[i].length, b = f.map ? f.map[end] : end;
      const own = lower(text.slice(a, b).normalize('NFC'));
      if (own.length !== q.low[i].length) return false;
      for (let k = 0; k < own.length; k++) if (q.low[i][k] !== q.flat[i][k] && own[k] !== q.low[i][k]) return false;
      at = end + (m[i + 1] || '').length;
    }
    return true;
  }
  // every match as [start, end] in the text itself, at most `max`
  function findAll(text, q, max = 1e9, folded = null) {
    const out = [];
    if (!q || !text) return out;
    const f = folded || fold(text);
    q.re.lastIndex = 0;
    let m;
    while (out.length < max && (m = q.re.exec(f.flat))) {
      if (!q.strict || accentsOk(text, f, q, m)) out.push(f.map ? [f.map[m.index], f.map[m.index + m[0].length]] : [m.index, m.index + m[0].length]);
      else q.re.lastIndex = m.index + 1;
    }
    return out;
  }

  // one line around a match: { pre, hit, post }, white space squashed, cut at a word when there is one nearby
  function snippet(text, start, end, before = 70, after = 170) {
    let a = Math.max(0, start - before), b = Math.min(text.length, end + after);
    if (a > 0) { const s = text.slice(a, start).search(/\s/); if (s >= 0 && s < before / 2) a += s + 1; }
    if (b < text.length) { const s = text.slice(end, b).search(/\s\S*$/); if (s > after / 2) b = end + s; }
    // never half an emoji
    if (a > 0 && /[\udc00-\udfff]/.test(text[a])) a++;
    if (b < text.length && /[\ud800-\udbff]/.test(text[b - 1])) b--;
    const sq = (s) => s.replace(/\s+/g, ' ');
    return { pre: (a > 0 ? '…' : '') + sq(text.slice(a, start)).replace(/^ /, ''), hit: sq(text.slice(start, Math.min(end, start + 300))), post: sq(text.slice(end, b)).replace(/ $/, '') + (b < text.length ? '…' : '') };
  }

  // Where a message's match stands on a terminal. Claude draws a message wrapped, indented and without its Markdown
  // marks, so only letters and digits are compared, and always with some of the text around the match: the same word
  // elsewhere on the screen must not be taken for it. Returns { from, to } (rows in `rows`), or null: not there.
  const LETTER = /[\p{L}\p{N}]/u;
  function letters(s) {
    const f = fold(s); let out = ''; const at = [];
    for (let i = 0; i < f.flat.length; i++) { const c = f.flat[i], n = c.charCodeAt(0); if (n < 128 ? (n > 47 && n < 58) || (n > 96 && n < 123) : LETTER.test(c)) { out += c; at.push(f.map ? f.map[i] : i); } }
    return { out, at };
  }
  const MIN_CONTEXT = 14;
  function locate(rows, text, start, end) {
    const from = Math.max(0, start - 400), n = letters(text.slice(from, end + 400));
    let a = n.at.findIndex((p) => p + from >= start); if (a < 0) a = n.at.length;
    let b = n.at.findIndex((p) => p + from >= end); if (b < 0) b = n.at.length;
    const hay = [], ends = []; let len = 0; // ends[i] = characters up to and including row i
    for (const r of rows) { const l = letters(r).out; hay.push(l); len += l.length; ends.push(len); }
    const all = hay.join('');
    const rowAt = (p) => { let lo = 0, hi = ends.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (ends[m] > p) hi = m; else lo = m + 1; } return lo; };
    for (const [l, r] of [[80, 80], [40, 40], [80, 0], [0, 80], [20, 20], [40, 0], [0, 40], [14, 14]]) {
      const x = Math.max(0, a - l), y = Math.min(n.out.length, b + r);
      if (y - x < MIN_CONTEXT) continue;
      const p = all.lastIndexOf(n.out.slice(x, y));
      if (p < 0) continue;
      return { from: rowAt(p + (a - x)), to: rowAt(Math.max(p + (a - x), p + (b - x) - 1)) };
    }
    return null;
  }

  return { fold, query, findAll, snippet, locate };
}));
