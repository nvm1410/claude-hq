// What the manager types into a locked worker tab (src/type-lock.js), kept as text: an edit buffer that takes the same
// data a terminal would send to Claude. Vietnamese input methods type a letter, then Backspaces and the letter with its
// marks, so the Backspaces must act on the text, never be replayed. One item is one character as a person counts it
// (a letter with all its marks), or one attachment: a picture's or file's path, or a long paste, which goes on whole.
const { cleanCtl } = require('./safe-text');

const SEG = new Intl.Segmenter();
const split = (s) => [...SEG.segment(s)].map((x) => x.segment);
const PASTE = /^\x1b\[200~([\s\S]*)\x1b\[201~$/;
const PATH = /^\s*"?(?:[A-Za-z]:\\|\\\\[^\\\s])/; // a dropped file, or a picture saved as a file
const TOKEN = /\x1b\[[\d;?<>=]*[ -/]*[@-~]|\x1bO[A-Za-z]|\x1b[\s\S]|[\s\S]/y;
const LONG = 200;
const wrap = (s) => '\x1b[200~' + cleanCtl(s) + '\x1b[201~';

function createHeld() {
  let items = [], cur = 0; // items: a string (one character) or { raw, label }
  const put = (s) => {
    // a mark typed after its letter joins it
    const before = cur > 0 && typeof items[cur - 1] === 'string' ? items[cur - 1] : '';
    const add = split(before + s);
    items.splice(cur - (before ? 1 : 0), before ? 1 : 0, ...add);
    cur += add.length - (before ? 1 : 0);
  };
  const attach = (raw, label) => { items.splice(cur, 0, { raw, label }); cur++; };
  const back = (n) => { n = Math.min(n, cur); items.splice(cur - n, n); cur -= n; };
  function wordBack() {
    let i = cur;
    while (i > 0 && typeof items[i - 1] === 'string' && !items[i - 1].trim()) i--;
    if (i > 0 && typeof items[i - 1] !== 'string') i--;
    else while (i > 0 && typeof items[i - 1] === 'string' && items[i - 1].trim()) i--;
    back(cur - i);
  }
  const KEYS = {
    '\x7f': () => back(1), '\b': () => back(1), '\x17': wordBack, '\x1b\x7f': wordBack, '\x15': () => back(cur),
    '\x0b': () => items.splice(cur), '\x1b[3~': () => items.splice(cur, 1),
    '\x1b[D': () => { cur = Math.max(0, cur - 1); }, '\x1b[C': () => { cur = Math.min(items.length, cur + 1); },
    '\x1b[H': () => { cur = 0; }, '\x01': () => { cur = 0; }, '\x1b[F': () => { cur = items.length; }, '\x05': () => { cur = items.length; },
    '\x1b\r': () => put('\n'), '\n': () => put('\n'), '\t': () => {},
    // Ctrl+V and Alt+V reach Claude only when HQ could not read the clipboard itself: Claude looks there on its own
    '\x16': () => attach('\x16', 'pasted'), '\x1bv': () => attach('\x1bv', 'picture'),
  };
  for (const k of 'DCHF') KEYS['\x1bO' + k] = KEYS['\x1b[' + k];

  function feed(data) {
    const p = data.match(PASTE), body = p ? cleanCtl(p[1]) : '';
    if (p) {
      if (PATH.test(body) || body.length > LONG || body.split('\n').length > 2) attach(wrap(body), label(body));
      else if (body) put(body);
      return;
    }
    if (data.length > 1 && PATH.test(data)) { const s = cleanCtl(data); attach(s, label(s)); return; }
    if (data === '\r') return; // Enter: sends nothing here
    // several characters at once (a paste into a terminal without paste marks): its line breaks are text
    TOKEN.lastIndex = 0;
    let text = '';
    const flush = () => { if (text) put(text); text = ''; };
    for (let m; (m = TOKEN.exec(data)); ) {
      const t = m[0];
      if (t === '\r') text += '\n';
      else if (Object.hasOwn(KEYS, t)) { flush(); KEYS[t](); } else if (t[0] >= ' ' && !/^[\x7f-\x9f]/.test(t)) text += t;
    }
    flush();
  }
  function label(s) {
    const one = s.trim().replace(/\s+/g, ' ');
    if (PATH.test(one) && (one.match(/[A-Za-z]:\\/g) || []).length < 2) return one.replace(/^"|"$/g, '').split('\\').pop() || one;
    return one.length > 60 ? one.slice(0, 59) + '…' : one;
  }
  return {
    feed,
    empty: () => !items.length,
    count: () => items.length,
    // for the bar: the text with [name] for an attachment
    text: () => items.map((x) => (typeof x === 'string' ? x : `[${x.label}]`)).join(''),
    // everything, as the writes that bring it into a Claude input box: typed text as a paste (a paste never presses
    // Enter), each attachment on its own. Empties the buffer
    take() {
      const out = [];
      let t = '';
      for (const x of items) if (typeof x === 'string') t += x; else { if (t) out.push({ text: t }); t = ''; out.push({ raw: x.raw }); }
      if (t) out.push({ text: t });
      items = []; cur = 0;
      return out;
    },
  };
}

module.exports = { createHeld, wrap };
