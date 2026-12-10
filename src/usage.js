// Claude plan usage (the numbers Claude Code's /usage shows): the 5-hour session limit and the weekly limits, as a
// percentage used plus the reset time. Shared by the main process (parse what Claude Code answers) and the tab
// window (the meter in the top bar): plain functions, no require; loaded with require() in main and as a <script>
// (window.Usage) in the renderer.
//
// Source: Claude Code's own SDK control request `get_usage` (with skip_behaviors, which its schema describes as "for
// callers that need only the plan rate limits, such as a usage meter"), sent to a short-lived `claude -p` over
// stream-json (src/usage-read.js). Claude Code reads its own sign-in and calls the claude.ai usage endpoint itself;
// HQ never sees a token. What Claude Code 2.1.337 answers (captured live, test/usage.test.js):
//   response.subscription_type: 'max' | 'pro' | 'team' | 'enterprise' | null
//   response.rate_limits_available: false for an API key, Bedrock or Vertex (rate_limits is then null)
//   response.rate_limits.limits[]: { kind: 'session' | 'weekly_all' | 'weekly_scoped' | …, percent, percent_precise,
//     resets_at (ISO), severity, is_active, scope: { model: { display_name } } | null }. The schema says to classify a
//     row on `kind`, never on a label.
//   Older answers have only five_hour / seven_day / seven_day_opus / seven_day_sonnet / model_scoped[], each
//   { utilization, utilization_precise, resets_at }: used when limits[] is missing.
// A window with no row is not reported (e.g. no 5-hour row while that window is not running): it is left out, not
// shown as 0 %.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Usage = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const WARN = 80, CRIT = 95; // percent: the meter turns amber, then red
  const STALE_MS = 15 * 60 * 1000; // a reading older than this is not shown as a number (HQ reads every 5 min)
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  // an ISO string, or epoch seconds / milliseconds, as epoch ms; anything else: null
  function when(x) {
    if (typeof x === 'number' && Number.isFinite(x) && x > 0) return x < 1e12 ? Math.round(x * 1000) : x;
    if (typeof x === 'string' && x) { const t = Date.parse(x); return Number.isFinite(t) ? t : null; }
    return null;
  }
  const clean = (s, n = 40) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
  const ORDER = { session: 0, weekly_all: 1 };

  function describe(kind, scope) {
    if (kind === 'session') return { key: 'session', short: '5h', label: '5-hour session' };
    if (kind === 'weekly_all') return { key: 'weekly_all', short: 'Week', label: 'Week (all models)' };
    const s = scope && typeof scope === 'object' ? scope : {};
    const name = clean((s.model && s.model.display_name) || (s.surface && (s.surface.display_name || s.surface.name)) || (typeof s.surface === 'string' ? s.surface : ''));
    if (kind === 'weekly_scoped') return { key: 'weekly_scoped:' + (name || '?'), short: name || 'Scoped', label: `Week (${name || 'one model'})` };
    const k = clean(kind) || 'limit';
    const words = k.replace(/_/g, ' ');
    return { key: k + (name ? ':' + name : ''), short: name || words.split(' ')[0].replace(/^./, (c) => c.toUpperCase()), label: words.replace(/^./, (c) => c.toUpperCase()) + (name ? ` (${name})` : '') };
  }

  function row(kind, scope, percent, precise, resetsAt, active) {
    const p = num(percent);
    if (p == null) return null;
    return { ...describe(kind, scope), kind: clean(kind), percent: p, precise: num(precise), resetsAt: when(resetsAt), active: active !== false };
  }

  // What Claude Code answered to get_usage (the control_response's response.response) as
  // { plan, available, limits: [{ key, kind, short, label, percent, precise, resetsAt, active }], extra }.
  // Throws on something that is not an answer at all.
  function parse(payload) {
    if (!payload || typeof payload !== 'object') throw new Error('Claude Code sent no usage data');
    const plan = payload.subscription_type ? clean(payload.subscription_type, 20) : null;
    const rl = payload.rate_limits && typeof payload.rate_limits === 'object' ? payload.rate_limits : null;
    const available = payload.rate_limits_available !== false && !!rl;
    const limits = [];
    if (rl && Array.isArray(rl.limits)) {
      for (const l of rl.limits) {
        if (!l || typeof l !== 'object') continue;
        const r = row(l.kind, l.scope, l.percent, l.percent_precise, l.resets_at, l.is_active);
        if (r) limits.push(r);
      }
    } else if (rl) {
      const w = (k) => (rl[k] && typeof rl[k] === 'object' ? rl[k] : null);
      const add = (kind, scope, x) => { const r = x && row(kind, scope, x.utilization, x.utilization_precise, x.resets_at); if (r) limits.push(r); };
      add('session', null, w('five_hour'));
      add('weekly_all', null, w('seven_day'));
      add('weekly_scoped', { model: { display_name: 'Opus' } }, w('seven_day_opus'));
      add('weekly_scoped', { model: { display_name: 'Sonnet' } }, w('seven_day_sonnet'));
      for (const m of Array.isArray(rl.model_scoped) ? rl.model_scoped : []) if (m) add('weekly_scoped', { model: { display_name: m.display_name } }, m);
    }
    // one row per key (two rows for the same window: keep the fuller one)
    const byKey = new Map();
    for (const r of limits) { const o = byKey.get(r.key); if (!o || r.percent > o.percent) byKey.set(r.key, r); }
    const out = [...byKey.values()].sort((a, b) => (ORDER[a.kind] ?? 2) - (ORDER[b.kind] ?? 2) || a.label.localeCompare(b.label));
    const ex = rl && rl.extra_usage && typeof rl.extra_usage === 'object' && rl.extra_usage.is_enabled ? rl.extra_usage : null;
    const extra = ex ? { used: num(ex.used_credits), limit: num(ex.monthly_limit), percent: num(ex.utilization), currency: clean(ex.currency || '', 8) } : null;
    return { plan, available, limits: out, extra };
  }

  // the colour goes by the server's whole percent (it rounds up: 35.1 precise is 36), which its schema says to use to
  // tell whether a limit is reached; the bar shows the precise one rounded, as /usage does ("35% used")
  const level = (p) => (p >= CRIT ? 'crit' : p >= WARN ? 'warn' : 'ok');
  const pad = (n) => String(n).padStart(2, '0');
  const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  // short reset time for the top bar: "14:00" within a day, else the weekday ("Mon")
  function resetShort(t, now) {
    if (t == null) return '';
    const d = new Date(t);
    return t - now < 24 * 3600e3 ? hm(d) : DAYS[d.getDay()];
  }
  // full local time: "Tue 15 Dec, 06:00" (no date when it is today: "today 14:00")
  function resetLong(t, now) {
    if (t == null) return 'unknown';
    const d = new Date(t);
    if (sameDay(d, new Date(now))) return 'today ' + hm(d);
    return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${hm(d)}`;
  }
  // "in 42 min", "in 3 h 5 min", "in 5 d 18 h"; past: "3 min ago"
  function span(ms) {
    const m = Math.round(Math.abs(ms) / 60e3);
    if (m < 1) return 'under a minute';
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60), mm = m % 60;
    if (h < 24) return h + ' h' + (mm ? ' ' + mm + ' min' : '');
    const d = Math.floor(h / 24), hh = h % 24;
    return d + ' d' + (hh ? ' ' + hh + ' h' : '');
  }
  const until = (t, now) => (t - now >= 0 ? 'in ' + span(t - now) : span(t - now) + ' ago');
  const fmtPct = (r) => (r.precise != null ? (Math.round(r.precise * 10) / 10).toFixed(1) : String(Math.round(r.percent))) + '%';

  // What the meter shows for the state main sends: { at, data, error, reading, lastTry } (at = when data was read).
  // Returns { state, items: [{ short, text, reset, level }], title, lines, reason }:
  //   state 'ok': rows are every limit (for the details); items are the 5-hour and all-models weekly limits, plus any other limit at WARN or above;
  //   otherwise items is one "—" and reason says why (never an old or guessed number in the bar).
  // lines are the details: every limit with its exact reset time, and when it was last read.
  function view(u, now) {
    u = u || {};
    const lines = [];
    const dash = (reason, extraLines = []) => ({ state: 'none', items: [{ short: 'Usage', text: '—', reset: '', level: 'none' }], rows: [], notes: [reason, ...extraLines], level: 'none', reason, lines: [reason, ...extraLines], title: 'Claude plan usage: —\n' + [reason, ...extraLines].join('\n') });
    const lastRead = u.at ? `Last read ${hm(new Date(u.at))} (${span(now - u.at)} ago).` : '';
    const lastErr = u.error ? `Last try${u.lastTry ? ' ' + hm(new Date(u.lastTry)) : ''}: ${clean(u.error, 200)}` : '';
    if (!u.data) {
      if (u.error) return { ...dash('No usage reading yet.', [lastErr]), state: 'error' };
      return { ...dash(u.reading ? 'Reading usage from Claude Code…' : 'No usage reading yet.'), state: 'missing' };
    }
    const d = u.data;
    if (!d.available) return { ...dash('Plan limits do not apply to this sign-in (API key, Bedrock or Vertex), or Claude Code could not read them.', [lastRead]), state: 'unavailable' };
    if (now - u.at > STALE_MS) {
      const was = d.limits.map((r) => `${r.label} ${fmtPct(r)}`).join(', ');
      return { ...dash(`The last reading is over ${Math.round(STALE_MS / 60e3)} minutes old, so it may be wrong now.`, [lastRead + (was ? ' It said: ' + was + '.' : ''), lastErr].filter(Boolean)), state: 'stale' };
    }
    if (!d.limits.length) return { ...dash('Claude Code reported no plan limits for this account.', [lastRead]), state: 'missing' };
    const items = [], rows = [];
    for (const r of d.limits) {
      const gone = r.resetsAt != null && r.resetsAt <= now;
      const lv = level(r.percent);
      const row = gone ? { label: r.label, pct: '—', percent: null, level: 'none', reset: `reset ${resetLong(r.resetsAt, now)}; waiting for the next reading` }
        : { label: r.label, pct: fmtPct(r), percent: r.percent, level: lv, reset: `resets ${resetLong(r.resetsAt, now)}${r.resetsAt != null ? ' (' + until(r.resetsAt, now) + ')' : ''}` };
      rows.push(row);
      lines.push(`${row.label}: ${row.pct}${gone ? '' : ' used'} · ${row.reset}`);
      if (r.kind === 'session' || r.kind === 'weekly_all' || (!gone && lv !== 'ok')) {
        items.push(gone ? { short: r.short, text: '—', reset: '', level: 'none', why: 'reset passed' }
          : { short: r.short, text: Math.round(r.precise != null ? r.precise : r.percent) + '%', reset: resetShort(r.resetsAt, now), level: lv });
      }
    }
    if (!items.length) items.push({ short: d.limits[0].short, text: '—', reset: '', level: 'none' });
    const notes = [];
    if (!d.limits.some((r) => r.kind === 'session')) notes.push('5-hour session: not reported right now.');
    if (d.extra) notes.push(`Extra usage: on${d.extra.percent != null ? ', ' + Math.round(d.extra.percent) + '% of the monthly limit used' : ''}.`);
    notes.push(lastRead + (d.plan ? ` Plan: ${d.plan}.` : ''));
    if (lastErr) notes.push(lastErr);
    lines.push(...notes);
    const worst = items.reduce((w, i) => (i.level === 'crit' || (i.level === 'warn' && w !== 'crit') ? i.level : w), 'ok');
    return { state: 'ok', items, rows, notes, level: worst, reason: '', lines, title: 'Claude plan usage\n' + lines.join('\n') };
  }

  // one line for the top bar: "5h 42% · 14:00 | Week 31% · Mon"
  const barText = (v) => v.items.map((i) => `${i.short} ${i.text}${i.reset ? ' · ' + i.reset : ''}`).join(' | ');

  // when to read again because a window resets: the earliest reset still ahead, else null
  function nextReset(data, now) {
    const ts = (data && data.limits || []).map((r) => r.resetsAt).filter((t) => t != null && t > now);
    return ts.length ? Math.min(...ts) : null;
  }

  return { parse, view, barText, nextReset, level, resetShort, resetLong, span, WARN, CRIT, STALE_MS };
}));
