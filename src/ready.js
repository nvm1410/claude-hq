// "Ready for review" (since 0.24.0): work that is finished and checked and waits only for the manager's yes to go live.
// A session says so with board_update status "ready", or the Team Lead for it with mark_ready after its own check. It is a
// REQUEST, not an approval: nothing in HQ merges, deploys or presses anything because of it.
//
// On the card: card.ready = { yes: what the yes starts, links: [{ url, label }], at, by }, under status "needs_input" and
// a "needs" text that says the same. So a version before 0.24.0 (after going back, or the phone server's older page) shows it
// under "Needs you" instead of losing it. Such a version keeps `ready` on the card when the session posts something else:
// isReady() compares, so a leftover never counts.
//
// It leaves the group when the session posts another status, when its pull requests are merged or closed after it asked (HQ
// asks GitHub, src/github.js; one merged before that says nothing about what the yes starts), or when the manager clears it or skips it in the to-do drawer. While the session works it stands under Working.
const { cleanLine } = require('./safe-text');
const { parsePr } = require('./github');

const YES_MAX = 300, LINKS_MAX = 5, URL_MAX = 500, LABEL_MAX = 40;
const HEAD = 'Ready for review. With your yes: ';
const needsText = (r) => HEAD + r.yes;

function link(x) {
  const raw = String((x && typeof x === 'object' ? x.url : x) || '').trim();
  let u; try { u = new URL(raw); } catch { u = null; }
  if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || raw.length > URL_MAX) throw new Error('A link must be a web address (http or https, without a password in it): ' + cleanLine(raw).slice(0, 80));
  const pr = parsePr(u.href), label = cleanLine(String((x && x.label) || '')).trim().slice(0, LABEL_MAX);
  return { url: pr ? pr.url : u.href, label: pr ? 'Pull request ' + pr.number : label || u.host };
}
// a = { on_yes, links } of the tool -> card.ready. prev: the card's own from before, kept where nothing new is said
function make(a, { prev = null, by = '', now = Date.now() } = {}) {
  const yes = cleanLine(String(a.on_yes || (prev && prev.yes) || '')).trim().slice(0, YES_MAX);
  if (!yes) throw new Error('status "ready" needs on_yes: one short sentence, what the manager\'s yes starts (e.g. "The new opening hours go live.").');
  if (a.links != null && !Array.isArray(a.links)) throw new Error('links must be a list.');
  const links = a.links ? a.links.slice(0, LINKS_MAX).map(link) : (prev && prev.links) || [];
  return { yes, links: links.filter((l, i) => links.findIndex((x) => x.url === l.url) === i), at: now, by };
}
const isReady = (c) => !!(c && c.ready && Array.isArray(c.ready.links) && c.status === 'needs_input' && c.needs === needsText(c.ready));
// the card with it, or as any other card that asks the manager something
function put(card, ready) { return { ...card, status: 'needs_input', needs: needsText(ready), ready }; }
function strip(card) { if (!card || !card.ready) return card; const { ready, ...c } = card; return c; }

const prsOf = (c) => (isReady(c) ? c.ready.links.map((l) => parsePr(l.url)).filter(Boolean) : []);
// Which of them were still open after the card asked, kept in card.ready.open. true when one is new.
const LATER_MS = 2 * 60_000; // GitHub's clock against this PC's
function sawOpen(c, github) {
  const l = prsOf(c).map((p) => p.url).filter((u) => !(c.ready.open || []).includes(u) && (github.pr(u) || {}).state === 'open' && github.readAt(u) >= c.ready.at);
  if (l.length) c.ready.open = [...(c.ready.open || []), ...l];
  return l.length > 0;
}
// what GitHub says about its pull requests: null = still open, or not known for one of them, or all of them ended before
// the card asked; else what became of them
function outcome(c, prOf) {
  const l = prsOf(c).map((p) => ({ n: p.number, url: p.url, pr: prOf(p.url) }));
  if (!l.length || l.some((x) => !x.pr || !['merged', 'closed'].includes(x.pr.state))) return null;
  if (!l.some((x) => (c.ready.open || []).includes(x.url) || (x.pr.endedAt || 0) > c.ready.at + LATER_MS)) return null;
  const merged = l.every((x) => x.pr.state === 'merged'), one = l.length === 1;
  return { merged, text: `Pull request${one ? '' : 's'} ${l.map((x) => x.n).join(', ')} ${one ? 'was' : 'were'} ${merged ? 'merged' : l.some((x) => x.pr.state === 'merged') ? 'merged or closed' : 'closed without a merge'}` };
}
// the card after that: done when it was merged, else idle. Its headline stays; the history says why
function settled(c, o, now = Date.now()) {
  const status = o.merged ? 'done' : 'idle';
  return { ...strip(c), status, needs: '', history: [{ at: now, status, headline: o.text }, ...(c.history || [])].slice(0, 30) };
}

// what the page and the phone show: a line about its pull requests, from GitHub only
function facts(c, prOf) {
  const l = prsOf(c).map((p) => prOf(p.url)).filter(Boolean);
  return [...new Set(l.map((p) => [p.draft ? 'draft' : '', p.checks, p.state === 'merged' ? 'merged already' : p.state === 'closed' ? 'closed already' : ''].filter(Boolean).join(', ')).filter(Boolean))].join(' · ');
}
// the card as it is shown: `ready` only when it counts
function view(card, prOf = () => null) {
  if (!card || !card.ready) return card;
  return isReady(card) ? { ...card, ready: { ...card.ready, facts: facts(card, prOf) } } : strip(card);
}

module.exports = { make, isReady, put, strip, prsOf, sawOpen, outcome, settled, facts, view, needsText };
