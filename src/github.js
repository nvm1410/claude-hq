// Pull requests as GitHub knows them (since 0.24.0): read only, with the `gh` program and the login it already has on this
// PC. No key of its own, and no command here changes anything on GitHub. Asked only for what is on the screen: the pull
// requests of cards that are ready for review, at most every FRESH_MS. One request at a time. Offline, not logged in, no gh: nothing is shown and HQ goes on; the log
// says so once, not at every try.
const { execFile } = require('child_process');

const FRESH_MS = 5 * 60_000;  // an answer counts this long; a failed try is repeated after the same time
const TIMEOUT_MS = 15_000;
const URL_RX = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9]\d{0,8})(?:[/?#].*)?$/;

function parsePr(url) {
  const m = URL_RX.exec(String(url || ''));
  return m && !/^\.+$/.test(m[2]) ? { owner: m[1], repo: m[2], number: Number(m[3]), url: `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` } : null;
}

// the checks in a word. rollup: gh's statusCheckRollup, check runs and commit statuses mixed
function checksText(rollup) {
  const l = Array.isArray(rollup) ? rollup : [];
  if (!l.length) return '';
  const of = (c) => (c.state ? { SUCCESS: 'ok', PENDING: 'runs', EXPECTED: 'runs' }[c.state] || 'bad' : c.status !== 'COMPLETED' ? 'runs' : ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion) ? 'ok' : 'bad');
  const s = l.map(of), bad = s.filter((x) => x === 'bad').length;
  return bad ? `${bad} check${bad > 1 ? 's' : ''} failed` : s.includes('runs') ? 'checks running' : 'checks passed';
}
const STATES = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' };
const time = (s) => { const t = Date.parse(s || ''); return Number.isFinite(t) ? t : null; };
function toPr(o) {
  const p = parsePr(o && o.url), state = o && STATES[o.state];
  if (!p || !state) return null;
  return { number: p.number, url: p.url, title: String(o.title || '').replace(/\s+/g, ' ').trim().slice(0, 200), state, draft: state === 'open' && !!o.isDraft, checks: state === 'open' ? checksText(o.statusCheckRollup) : '', endedAt: time(o.mergedAt) || time(o.closedAt), updatedAt: time(o.updatedAt) };
}

const FIELDS = 'number,title,url,state,isDraft,mergedAt,closedAt,updatedAt,statusCheckRollup';
function gh(args) {
  return new Promise((ok, no) => execFile('gh', args, { encoding: 'utf8', timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 4e6, env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' } },
    (e, out, err) => (e ? no(new Error(e.code === 'ENOENT' ? 'the gh program is not installed' : /auth login|401/.test(String(err)) ? 'gh is not logged in' : e.killed ? 'no answer in time' : 'refused or offline')) : ok(out))));
}

// run(args) -> its output, as gh() above. onChange(): something new is known
function createGithub({ run = gh, log = () => {}, now = Date.now, onChange = () => {} } = {}) {
  const prs = new Map(); // url -> { pr: toPr() or null, triedAt }
  let line = Promise.resolve(), why = '';
  const failed = (e) => { const m = String(e.message || e).slice(0, 80); if (m !== why) { why = m; log('github: not read:', m); } };
  const inLine = (f) => { const p = line.then(f); line = p.catch(() => {}); return p; };
  // look again at these, those that are due; resolves when the answers are in
  function refresh(urls) {
    const due = [...new Set(urls.map(parsePr).filter(Boolean).map((p) => p.url))].filter((u) => { const x = prs.get(u); return !(x && now() - x.triedAt < FRESH_MS); });
    return Promise.all(due.map((url) => {
      const x = prs.get(url) || { pr: null, triedAt: 0 };
      x.triedAt = now(); prs.set(url, x);
      return inLine(async () => {
        try {
          const pr = toPr(JSON.parse(await run(['pr', 'view', url, '--json', FIELDS])));
          if (!pr || pr.url.toLowerCase() !== url.toLowerCase()) throw new Error('an answer about something else');
          if (why) { why = ''; log('github: read again'); }
          const news = JSON.stringify(pr) !== JSON.stringify(x.pr); x.pr = pr;
          if (news) onChange();
        } catch (e) { failed(e); }
      });
    }));
  }
  const pr = (url) => { const p = parsePr(url), x = p && prs.get(p.url); return x ? x.pr : null; };
  return { refresh, pr };
}

// a dev instance asks GitHub nothing, unless HQ_DEV_GH says "real"; else it names a file: { "<pull request url>": gh's answer }
function devRun(knob) {
  if (knob === 'real') return gh;
  return async (args) => { const o = knob && JSON.parse(require('fs').readFileSync(knob, 'utf8'))[args[2]]; if (!o) throw new Error('refused or offline'); return JSON.stringify(o); };
}

module.exports = { createGithub, devRun, parsePr, checksText, toPr, FRESH_MS };
