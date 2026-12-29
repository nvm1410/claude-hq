// Days, times and repeats of a reminder, and reading them from one typed line. Shared by the main process
// (src/reminders.js) and the window (window.ReminderDates). Plain functions, no require, no DOM.
//
// A reminder keeps the local day and time as written ("2026-12-31", "09:00"), never a moment: 9:00 stays 9:00 on the PC's
// clock after a clock change or a journey. A time that the spring change leaves out comes one hour later (that is what
// Date does with it); one that the autumn change repeats comes once, because an occurrence is known by its day.
//
// The parts that say when: { date, time, repeat, days, dom, mon, until }
//   date    the first day it may come (once: the day itself)
//   repeat  once | daily | weekly (days: 0 = Sunday ... 6) | monthly (dom: 1-31) | yearly (mon: 1-12, dom)
//   until   '' or the last day it may come
// In a month without that day it comes on the last day: the 31st on 30 April, 29 February on the 28th.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReminderDates = api;
}(typeof self !== 'undefined' ? self : this, function () {
  const DAY_MS = 864e5;
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], WDL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MOL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const REPEATS = ['once', 'daily', 'weekly', 'monthly', 'yearly'];
  const DEFAULT_TIME = '09:00', EVENING = '18:00', MAX_YEARS = 20;

  const pad = (n) => String(n).padStart(2, '0');
  // days as whole numbers (UTC midnight), so that no clock change can shift one
  const num = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / DAY_MS; };
  const str = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
  const parts = (s) => s.split('-').map(Number);
  const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clamp = (y, m, d) => ymd(y, m, Math.min(d, lastDay(y, m)));
  const weekday = (s) => new Date(num(s) * DAY_MS).getUTCDay();
  const addDays = (s, n) => str(num(s) + n);
  const isDay = (s) => typeof s === 'string' && /^20\d\d-\d\d-\d\d$/.test(s) && str(num(s)) === s;
  const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  const localDay = (t) => { const d = new Date(t); return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
  const localTime = (t) => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  // the moment of a local day and time on this PC's clock
  const at = (day, time) => { const [y, m, d] = parts(day), [h, mi] = time.split(':').map(Number); return new Date(y, m - 1, d, h, mi).getTime(); };

  // ------------------------------------------------------------ occurrences
  // the first day on or after `from` on which it comes, or null
  function onOrAfter(r, from) {
    let d = from > r.date ? from : r.date, res = null;
    if (r.repeat === 'once') res = r.date >= from ? r.date : null;
    else if (r.repeat === 'daily') res = d;
    else if (r.repeat === 'weekly') { for (let i = 0; i < 7 && !res; i++) { const x = addDays(d, i); if (r.days.includes(weekday(x))) res = x; } }
    else {
      let [y, m] = parts(d);
      if (r.repeat === 'yearly') { if (m > r.mon) y++; m = r.mon; }
      res = clamp(y, m, r.dom);
      if (res < d) { if (r.repeat === 'yearly') y++; else if (++m > 12) { m = 1; y++; } res = clamp(y, m, r.dom); }
    }
    return res && !(r.until && res > r.until) ? res : null;
  }
  const after = (r, day) => onOrAfter(r, addDays(day, 1));
  // its days after `from` whose moment is not later than `now`, oldest first
  function past(r, from, now) {
    const out = [];
    let d = from ? after(r, from) : onOrAfter(r, r.date);
    while (d && at(d, r.time) <= now && out.length < 20000) { out.push(d); d = after(r, d); }
    return out;
  }

  // the parts of a reminder, checked: throws with a sentence for the person (or the Team Lead) who gave them
  function clean(p, now) {
    const today = localDay(now);
    const r = { date: String(p.date || '').trim(), time: String(p.time || '').trim() || DEFAULT_TIME, repeat: p.repeat || 'once', until: String(p.until || '').trim() };
    if (/^\d:\d\d$/.test(r.time)) r.time = '0' + r.time;
    if (!isTime(r.time)) throw new Error(`"${r.time.slice(0, 20)}" is not a time. Write it as 09:00 or 16:30.`);
    if (!REPEATS.includes(r.repeat)) throw new Error('repeat must be one of ' + REPEATS.join(', ') + '.');
    const far = (d) => parts(d)[0] > parts(today)[0] + MAX_YEARS;
    if (r.date && (!isDay(r.date) || far(r.date))) throw new Error(`"${r.date.slice(0, 20)}" is not a day this can use. Write it as year-month-day, e.g. ${addDays(today, 1)}.`);
    if (r.repeat === 'once') {
      if (!r.date) r.date = at(today, r.time) > now ? today : addDays(today, 1);
      r.until = '';
      return r;
    }
    const start = r.date;
    if (!r.date) r.date = today;
    if (r.repeat === 'weekly') {
      const days = Array.isArray(p.days) ? [...new Set(p.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort() : [];
      r.days = days.length ? days : [weekday(r.date)];
    }
    const whole = (v, max) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= max ? Number(v) : 0);
    if (r.repeat === 'monthly' || r.repeat === 'yearly') r.dom = whole(p.dom, 31) || parts(r.date)[2];
    if (r.repeat === 'yearly') {
      r.mon = whole(p.mon, 12) || parts(r.date)[1];
      if (r.dom > lastDay(2028, r.mon)) throw new Error(`${MOL[r.mon - 1]} has no day ${r.dom}.`);
    }
    if (r.until && !isDay(r.until)) throw new Error(`"${r.until.slice(0, 20)}" is not a day. Write the last day as year-month-day.`);
    // without a start day it begins with the next time it can come
    if (!start) { const open = { ...r, until: '' }; r.date = onOrAfter(open, at(today, r.time) > now ? today : addDays(today, 1)); }
    if (!onOrAfter(r, r.date)) throw new Error('It ends before the first time it would come.');
    return r;
  }

  // ------------------------------------------------------------ words
  const ordinal = (n) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  const list = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
  const dayText = (s) => { const [, m, d] = parts(s); return `${WD[weekday(s)]} ${d} ${MO[m - 1]}`; };                              // Wed 30 Dec
  const dayYear = (s) => `${dayText(s)} ${parts(s)[0]}`;                                                                         // Wed 30 Dec 2026
  const dayLong = (s) => { const [y, m, d] = parts(s); return `${WD[weekday(s)]} ${d} ${MOL[m - 1]} ${y}`; };                      // Wed 30 December 2026
  // a day in a list: with its year when it is more than half a year away, or has passed in another year
  const dayNear = (s, now) => { const t = localDay(now), n = num(s) - num(t); return parts(s)[0] !== parts(t)[0] && (n > 183 || n < -183) ? dayYear(s) : dayText(s); };
  // with "Today" / "Tomorrow" in front
  const dayWord = (s, now) => { const n = num(s) - num(localDay(now)); return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : ''; };
  function repeatText(r) {
    let t;
    if (r.repeat === 'daily') t = 'Every day';
    else if (r.repeat === 'weekly') {
      const d = [...r.days].sort((a, b) => (a || 7) - (b || 7));
      t = d.length === 7 ? 'Every day' : d.join() === '1,2,3,4,5' ? 'Every weekday, Mon to Fri' : 'Every ' + (d.length === 1 ? WDL[d[0]] : list(d.map((x) => WD[x])));
    } else if (r.repeat === 'monthly') t = `Every month on the ${ordinal(r.dom)}${r.dom > 28 ? ', or on its last day' : ''}`;
    else if (r.repeat === 'yearly') t = `Every year on ${r.dom} ${MOL[r.mon - 1]}${r.mon === 2 && r.dom === 29 ? ', or on the 28th' : ''}`;
    else return 'Once';
    if (r.until) { const [y, m, d] = parts(r.until); t += `, until ${d} ${MOL[m - 1]} ${y}`; }
    return t;
  }

  // ------------------------------------------------------------ reading one line
  // A fixed list of English words, looked for only at the two ends of the line, so that a word in the middle of what you
  // want to remember ("read the Sunday paper to Mum") stays there. What it does not know stays in the text.
  const SHORT = '(?:sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)', FULL = '(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)', ANY = `(?:${FULL}|${SHORT})`;
  const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const TH = '(?:st|nd|rd|th)', PART = '(?:morning|afternoon|evening)', PARTS = { morning: '09:00', afternoon: '14:00', evening: EVENING, night: '20:00' };
  const TOM = '(?:tomorrow|tomorow|tommorow|tommorrow|tmrw|tmr)', HOURS = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'], HOUR = `(?:\\d{1,2}|${HOURS.join('|')})`;
  const N = '(?:\\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten)', NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const FIXED = `\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}/\\d{1,2}(?:/\\d{4})?|\\d{1,2}\\.\\d{1,2}\\.\\d{4}|(?:the )?\\d{1,2}${TH}?(?: of)? ${MONTH}(?:,? \\d{4})?|${MONTH} \\d{1,2}${TH}?(?:,? \\d{4})?`;
  const wdOf = (w) => WD.findIndex((x) => x.toLowerCase() === w.slice(0, 3).toLowerCase());
  const moOf = (w) => MO.findIndex((x) => x.toLowerCase() === w.slice(0, 3).toLowerCase()) + 1;
  // 1/2 is 1 February for one reader and January 2 for another, and 12/31 is not how HQ writes a day: such a one is asked for
  function unclear(s) {
    const m = /^(\d{1,2})\/(\d{1,2})(?:\/\d{4})?$/.exec(s); if (!m) return false;
    const a = +m[1], b = +m[2];
    return a >= 1 && a <= 12 && b >= 1 && b <= lastDay(2028, a) && a !== b;
  }
  // a date in words or numbers -> { y (0: not said), m, d } or null
  function fixed(s) {
    let m;
    const real = (y, mo, d) => (mo >= 1 && mo <= 12 && d >= 1 && d <= lastDay(y || 2028, mo) && (!y || isDay(ymd(y, mo, d))) ? { y, m: mo, d } : null);
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) return real(+m[1], +m[2], +m[3]);
    if ((m = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{4}))?$/.exec(s))) return real(+(m[3] || 0), +m[2], +m[1]); // day first
    if ((m = new RegExp(`^(?:the )?(\\d{1,2})${TH}?(?: of)? (${MONTH})(?:,? (\\d{4}))?$`, 'i').exec(s))) return real(+(m[3] || 0), moOf(m[2]), +m[1]);
    if ((m = new RegExp(`^(${MONTH}) (\\d{1,2})${TH}?(?:,? (\\d{4}))?$`, 'i').exec(s))) return real(+(m[3] || 0), moOf(m[1]), +m[2]);
    return null;
  }
  function clock(s) {
    const m = /^(\d{1,2})(?:[:.h](\d{2})|h)?\s*(am|pm)?$/i.exec(s); if (!m) return '';
    let h = +m[1]; const ap = (m[3] || '').toLowerCase();
    if (ap) { if (h < 1 || h > 12) return ''; h = (h % 12) + (ap === 'pm' ? 12 : 0); }
    const t = pad(h) + ':' + (m[2] || '00');
    return isTime(t) ? t : '';
  }

  // [what it looks like, what it means -> false when it can't be used here]
  function rules(g, now) {
    const today = localDay(now), once = (k, v) => (g[k] === undefined ? ((g[k] = v), true) : false);
    const day = (v) => g.dom === undefined && !g.fixed && !g.ask && once('date', v);
    // a day in full, with what may stand before it: "Tomorrow, Wed 30 December 2026". Words that do not fit it are said
    const full = (s, w, rel) => {
      if (g.date !== undefined || g.dom !== undefined || g.fixed) return false;
      if (unclear(s)) return !w && !rel && once('ask', s);
      const f = fixed(s); if (!f) return false;
      if (w) f.wd = wdOf(w);
      if (rel) f.rel = /^today$/i.test(rel) ? 0 : 1;
      return once('fixed', f);
    };
    const part = (p) => (g.exact ? false : once('part', p.toLowerCase()));
    const hour = (t) => (t && !g.exact ? once('time', t) : false);
    const inTime = (min) => { if (g.time !== undefined || g.part) return false; const t = Math.ceil((now + min * 6e4) / 6e4) * 6e4; return day(localDay(t)) && once('time', localTime(t)) && once('exact', true); };
    const count = (w) => NUM[w.toLowerCase()] || +w;
    const wd = (w) => day({ wd: wdOf(w) });
    const rel = (w) => (/^today$/i.test(w) ? day(today) : /^(tom|tmr)/i.test(w) ? day(addDays(today, 1)) : wd(w));
    return [
      [`(?:until|till|til) (?:(${ANY})[,.]? )?(${FIXED})`, (m) => { if (unclear(m[2])) return once('until', { ask: m[2], raw: m[0] }); const f = fixed(m[2]); return !!f && once('until', { ...f, raw: m[0], ...(m[1] ? { is: wdOf(m[1]) } : {}) }); }],
      [`(?:until|till|til) (${ANY})`, (m) => once('until', { wd: wdOf(m[1]), raw: m[0] })],
      ['every ?day|daily', () => once('repeat', { repeat: 'daily' })],
      ['(?:every|on) (?:week|work|working )days?(?:, mon(?:day)? to fri(?:day)?)?|weekdays', () => once('repeat', { repeat: 'weekly', days: [1, 2, 3, 4, 5] })],
      ['every weekend', () => once('repeat', { repeat: 'weekly', days: [0, 6] })],
      [`every (${ANY}s?(?:(?:, ?and |, ?| and | ?& ?)(?:every )?${ANY}s?)*)`, (m) => once('repeat', { repeat: 'weekly', days: m[1].match(new RegExp(ANY, 'gi')).map(wdOf) })],
      [`(?:on )?(${FULL})s`, (m) => once('repeat', { repeat: 'weekly', days: [wdOf(m[1])] })],
      [`(?:on )?(?:the )?(\\d{1,2})${TH} (?:of )?(?:every|each) month|every (\\d{1,2})${TH}|(?:every month|monthly) on (?:the )?(\\d{1,2})${TH}?(?:, or on its last day)?`, (m) => { const d = +(m[1] || m[2] || m[3]); return d >= 1 && d <= 31 && !g.ask && once('repeat', { repeat: 'monthly' }) && once('dom', d); }],
      [`(?:every year|yearly|annually) on (${FIXED})(?:, or on the 28th)?`, (m) => { const f = !unclear(m[1]) && fixed(m[1]); return !!f && !f.y && once('repeat', { repeat: 'yearly' }) && once('yearly', f); }],
      [`every (${FIXED})`, (m) => { if (unclear(m[1])) return !g.fixed && g.date === undefined && once('repeat', { repeat: 'yearly' }) && once('ask', m[1]); const f = fixed(m[1]); return !!f && !f.y && g.date === undefined && !g.fixed && once('repeat', { repeat: 'yearly' }) && once('fixed', f); }],
      ['every week|weekly', () => once('repeat', { repeat: 'weekly' })],
      ['every month|monthly', () => once('repeat', { repeat: 'monthly' })],
      ['every year|yearly|annually', () => once('repeat', { repeat: 'yearly' })],
      [`in (${N}) hours?,? (?:and )?(?:(a half)|(${N}) min(?:ute)?s?)`, (m) => inTime(count(m[1]) * 60 + (m[2] ? 30 : count(m[3])))],
      ['in half an hour', () => inTime(30)],
      [`in (${N}) (min(?:ute)?|hour|day|week|month)s?`, (m) => {
        const n = count(m[1]), u = m[2].toLowerCase();
        if (!n) return false;
        if (/^(min|hour)/.test(u)) return inTime(n * (u === 'hour' ? 60 : 1));
        if (u !== 'month') return day(addDays(today, n * (u === 'week' ? 7 : 1)));
        const [y, mo, d] = parts(today), k = mo - 1 + n; return day(clamp(y + Math.floor(k / 12), (k % 12) + 1, d));
      }],
      [`(?:(?:on |by )?(today|${TOM})[, ] ?)?(?:on |by )?(?:(${ANY})[,.]? )?(?:the )?(${FIXED})(?:, or on the 28th)?`, (m) => full(m[3], m[2], m[1])],
      [`(?:on )?(today|${TOM}|(?:next |this )?${FULL}) (${PART}|night)`, (m) => g.part === undefined && !g.exact && rel(m[1].replace(/^(next|this) /i, '')) && part(m[2])],
      [`this (${PART})`, (m) => g.part === undefined && !g.exact && day(today) && part(m[1])],
      ['tonight', () => g.part === undefined && !g.exact && day(today) && part('night')],
      [`in the (${PART})`, (m) => part(m[1])],
      ['(?:the )?day after tomorrow', () => day(addDays(today, 2))],
      [`today|${TOM}`, (m) => rel(m[0])],
      ['next week', () => day(addDays(today, 7))],
      [`(?:on |by )?(?:next |this )?(${FULL})|(?:on|by|next|this) (${SHORT})`, (m) => wd(m[1] || m[2])],
      [`(${SHORT})`, (m, loose) => loose && wd(m[1])],
      [`(?:on )?the (\\d{1,2})${TH}`, (m) => g.date === undefined && !g.fixed && !g.ask && +m[1] >= 1 && +m[1] <= 31 && once('dom', +m[1])],
      [`(?:at )?(half past|quarter past|quarter to) (${HOUR}) ?(am|pm)?`, (m) => { const h = HOURS.includes(m[2].toLowerCase()) ? HOURS.indexOf(m[2].toLowerCase()) || 12 : +m[2], t = clock(`${/to$/i.test(m[1]) ? (h === 1 ? 12 : h - 1) : h}:${/^half/i.test(m[1]) ? '30' : /to$/i.test(m[1]) ? '45' : '15'}`); return hour(t) && (!m[3] || once('ap', m[3].toLowerCase())); }],
      [`(?:at )?(${HOUR}) ?o['\u2019]?clock ?(am|pm)?`, (m) => { const w = m[1].toLowerCase(), h = HOURS.includes(w) ? HOURS.indexOf(w) || 12 : +w; return hour(clock(h + (m[2] || ''))) && (!m[2] || once('ap', 'done')); }],
      ['once(?=[.;]|$)', (m, loose, end) => loose && !end], // "..., 09:00. Once.", as HQ writes it
      ['(?:at )?(\\d{1,2}[:h]\\d{2} ?(?:am|pm)?|\\d{1,2} ?(?:am|pm)|\\d{1,2}h)|at (\\d{1,2}(?:\\.\\d{2})?)|(\\d{1,2}\\.\\d{2} ?(?:am|pm))', (m) => { const x = (m[1] || m[2] || m[3]).trim(); return hour(clock(x)) && (!/[ap]m$/i.test(x) || once('ap', 'done')); }],
      ['(?:at )?(?:noon|midday)', () => hour('12:00') && once('ap', 'done')],
    ];
  }

  // what looks like a day or a time and still stands at an end of the text: said, so that nobody saves a half-read one
  const REST = `${FIXED}|${FULL}|${TOM}|today|tonight|\\d{1,2}[:h]\\d{2}|\\d{1,2} ?(?:am|pm)|${HOUR} ?o['\u2019]?clock|\\d{1,3} ?(?:min(?:ute)?s?|h(?:ou)?rs?|days?|weeks?|months?)|midnight|noon|at ${HOUR}|\\d{1,2}/\\d{1,2}|(?:half|quarter) (?:past|to) \\S+`;
  const LEFT = [new RegExp(`^(?:(?:at|on|by|in|and|or|from|next|this) )*(?:${REST}|${SHORT} \\d+)(?=$|[\\s,;:.!])`, 'i'), new RegExp(`(?:^|[\\s,;:])(?:${REST}|(?<!\\bthe )${SHORT})[.!]?$`, 'i')];
  const dayOf = (s) => { const [y, m, d] = parts(s); return `${d} ${MOL[m - 1]} ${y}`; };

  // what was typed -> { text, date ('' when it must be asked for), time, repeat, days, dom, mon, until, read (did it find a
  // day or time?), note (what the person must look at before it is saved), field (which one: date, time, text, kind, until) }
  function parseLine(input, now) {
    const today = localDay(now), g = {}, list = rules(g, now);
    let s = String(input || '').replace(/\s+/g, ' ').trim().replace(/^(?:please )?(?:remind me|reminder|first time(?=:))\b[,:]?\s*/i, '');
    const trimEnds = (t) => t.replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, '');
    for (const end of [false, true]) {
      let loose = false;
      for (let go = true; go && s;) {
        go = false;
        for (const [src, take] of list) {
          const m = new RegExp(end ? `(?:^|[\\s,;:])(?:${src})[.!]?$` : `^(?:${src})(?=$|[\\s,;:.!])`, 'i').exec(s);
          if (!m) continue;
          const rest = end ? s.slice(0, m.index) : s.slice(m[0].length).replace(/^[.!]+(?=\s|$)/, '');
          if (end && /\b(?:until|till|til)$/i.test(rest)) continue; // "until next week": no day it begins on
          m[0] = m[0].trim().replace(/^[,;:\s]+/, '');
          // a short weekday counts next to a time or a date only: "sat nav" and "in the sun" are no days
          if (!take(m, loose || (!end && /^\s+(?:at )?\d/.test(rest)), end)) continue;
          s = trimEnds(rest); loose = go = true;
          break;
        }
      }
    }
    // "to send the report" at the start: how one says it to a person
    if (/^\s*(?:please )?(?:remind me|reminder)\b/i.test(String(input)) || Object.keys(g).length) s = s.replace(/^to (?=\S)/i, '');
    const notes = [], say = (field, note) => notes.push({ field, note }); // field: the one to look at
    // "at 7" with "evening" is 19:00. Without a clock time the word has its own
    let time = g.time || PARTS[g.part] || DEFAULT_TIME;
    if (g.time && !g.exact && g.ap !== 'done' && (g.ap || g.part)) {
      let h = +time.slice(0, 2);
      if (g.ap) h = (h % 12) + (g.ap === 'pm' ? 12 : 0);
      else {
        const [from, to] = { morning: [1, 11], afternoon: [12, 18], evening: [17, 23], night: [18, 23] }[g.part];
        if (h < from && h > 0 && h + 12 >= from && h + 12 <= to) h += 12;
        if (h < from || h > to) say('time', `"${g.part}" and ${time} do not fit together. Check the time.`);
      }
      time = pad(h) + time.slice(2);
    }
    const later = (d) => at(d, time) > now, rep = g.repeat || { repeat: 'once' };
    let text = s;
    const r = { text, time, repeat: rep.repeat, until: '', date: '' };
    const from = later(today) ? today : addDays(today, 1); // the first day on which that time is still to come
    const nextWd = (w) => { let d = from; while (weekday(d) !== w) d = addDays(d, 1); return d; };
    if (typeof g.date === 'string') r.date = g.date;
    else if (g.date) r.date = nextWd(g.date.wd);
    const day = g.fixed || (!g.date && g.yearly);
    if (day) {
      const { y, m, d } = day, [ty, tm, td] = parts(today);
      if (y) r.date = ymd(y, m, d);
      // the day of today named as such stays today, also when its time has passed: the form then says so
      else if (m === tm && d === td && (day.rel === 0 || day.wd === weekday(today))) r.date = today;
      else { const x = { repeat: 'yearly', mon: m, dom: d, date: today, until: '' }; r.date = onOrAfter(x, from); if (r.repeat === 'once' && parts(r.date)[2] !== d) { let yy = ty; while (d > lastDay(yy, m)) yy++; r.date = ymd(yy, m, d); } }
      if (day.wd !== undefined && day.wd !== weekday(r.date)) say('date', `${dayOf(r.date)} is a ${WDL[weekday(r.date)]}, not a ${WDL[day.wd]}. Check the day.`);
      else if (day.rel !== undefined && r.date !== addDays(today, day.rel)) say('date', `${day.rel ? 'Tomorrow' : 'Today'} is ${dayText(addDays(today, day.rel))}, not ${dayText(r.date)}. Check the day.`);
      if (r.repeat === 'yearly') { r.mon = m; r.dom = d; }
      if (r.repeat === 'monthly') r.dom = d;
    }
    if (g.yearly) { r.mon = g.yearly.m; r.dom = g.yearly.d; }
    if (g.dom) {
      if (r.repeat === 'yearly') return parseFail(r, input, now);
      if (r.repeat === 'monthly') r.dom = g.dom;
      if (!r.date) {
        const x = { repeat: 'monthly', dom: g.dom, date: today, until: '' };
        r.date = onOrAfter(x, from);
        if (r.repeat === 'once') while (parts(r.date)[2] !== g.dom) r.date = after(x, r.date);
      }
    }
    if (r.repeat === 'weekly') { r.days = rep.days ? [...new Set(rep.days)].sort() : [weekday(r.date || from)]; }
    if (r.repeat === 'monthly' && !r.dom) r.dom = parts(r.date || from)[2];
    if (r.repeat === 'yearly' && !r.dom) [, r.mon, r.dom] = parts(r.date || from);
    if (r.repeat !== 'once') r.date = onOrAfter({ ...r, until: '' , date: r.date || from }, r.date || from);
    if (!r.date) r.date = from;
    if (g.until && r.repeat === 'once') text = r.text = `${text} ${g.until.raw}`.trim(); // no end of a repeat: it is part of what was typed
    else if (g.until && g.until.ask) say('until', `Is "${g.until.ask}" day/month or month/day? Choose the last day under Ends.`);
    else if (g.until) {
      if (g.until.wd !== undefined) { let d = r.date; while (weekday(d) !== g.until.wd) d = addDays(d, 1); r.until = d; }
      else { const { y, m, d } = g.until; let yy = y || parts(r.date)[0]; if (!y && clamp(yy, m, d) < r.date) yy++; r.until = clamp(yy, m, d); }
      if (g.until.is !== undefined && g.until.is !== weekday(r.until)) say('until', `${dayOf(r.until)} is a ${WDL[weekday(r.until)]}, not a ${WDL[g.until.is]}. Check the last day under Ends.`);
    }
    if (g.ask) { r.date = ''; delete r.mon; delete r.dom; say('date', `Is "${g.ask}" day/month or month/day? Choose the day.`); }
    r.read = Object.keys(g).length > 0;
    if (!g.repeat && /\b(?:every|each)\b/i.test(text)) say('kind', 'Claude HQ does not know this way of repeating. Choose one under Repeat, or save it as one time.');
    if (g.repeat && !g.until && /\b(?:until|till|til) \S/i.test(text)) say('until', 'Claude HQ could not read the end. Choose the last day under Ends.');
    if (!r.read && !notes.length) say('date', `No day or time found, so this is the next ${time}. Change it if you meant another time.`);
    if (r.read && LEFT.some((x) => x.test(s))) say('text', 'A part of the day or time may still stand in the text. Check the fields.');
    // the most important one first: a day that is asked for, a word that does not fit, then the rest
    const top = notes.find((n) => n.field === 'date') || notes[0];
    r.note = top ? top.note : ''; r.field = top ? top.field : '';
    return r;
  }
  function parseFail(r, input, now) {
    return { text: String(input).trim(), date: at(localDay(now), DEFAULT_TIME) > now ? localDay(now) : addDays(localDay(now), 1), time: DEFAULT_TIME, repeat: 'once', until: '', read: false, note: 'Claude HQ could not read the date. Fill it in below.', field: 'date' };
  }

  return { REPEATS, WD, WDL, MO, MOL, DEFAULT_TIME, EVENING, isDay, isTime, localDay, localTime, at, addDays, weekday, num, parts, onOrAfter, after, past, clean, parseLine,
    ordinal, dayText, dayYear, dayLong, dayNear, dayWord, repeatText };
}));
