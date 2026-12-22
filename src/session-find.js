// Finds a session by the id or name another session gives: among the open ones for everything that acts on a session,
// and for reading only (read_session, since 0.23.0) also among the closed ones HQ still has on its closed list.
// A partial name counts only when it matches exactly one; names of closed sessions can repeat, so those ask for the id.
const low = (s) => String(s || '').trim().toLowerCase();
const exact = (tabs, r) => tabs.filter((t) => t.id === r || t.name.toLowerCase() === r);
const partial = (tabs, r) => tabs.filter((t) => t.id.startsWith(r) || t.name.toLowerCase().includes(r));
const day = (t) => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unknown');

function findOpen(tabs, ref) {
  const r = low(ref); if (!r) return null;
  const e = exact(tabs, r).sort((a, b) => (b.id === r) - (a.id === r))[0];
  if (e) return e;
  const some = partial(tabs, r);
  if (some.length > 1) throw new Error(`"${ref}" matches ${some.length} sessions (${some.map((t) => `${t.name} [id ${t.id}]`).join(', ')}). Use the exact name or id.`);
  return some[0] || null;
}
// closed: [{ tab, closedAt, … }], as in state.closedWorkers
function findClosed(closed, ref, only = null) {
  const r = low(ref); if (!r) return null;
  const e = closed.filter((c) => exact([c.tab], r).length), some = only === 'exact' ? e : only === 'partial' ? closed.filter((c) => partial([c.tab], r).length) : e.length ? e : closed.filter((c) => partial([c.tab], r).length);
  if (some.length > 1) throw new Error(`"${ref}" matches ${some.length} closed sessions (${some.slice(0, 8).map((c) => `${c.tab.name} (id ${c.tab.id}, closed ${day(c.closedAt)})`).join(', ')}${some.length > 8 ? ', …' : ''}). Use the id.`);
  return some[0] || null;
}
// for reading: { tab } of an open session, { closed } of a closed one, or null. A full name or id wins over a part of
// one, an open session over a closed one
function findToRead(tabs, closed, ref) {
  const r = low(ref); if (!r) return null;
  if (exact(tabs, r).length) return { tab: findOpen(tabs, ref) };
  const c = findClosed(closed, ref, 'exact'); if (c) return { closed: c };
  const t = findOpen(tabs, ref); if (t) return { tab: t };
  const p = findClosed(closed, ref, 'partial'); return p ? { closed: p } : null;
}
const closedLine = (c, more = '') => `- ${c.tab.name} (closed ${day(c.closedAt)}, id ${c.tab.id}), folder ${c.tab.cwd}${more}${c.summary ? ': ' + c.summary.slice(0, 120) : ''}`;

module.exports = { findOpen, findClosed, findToRead, closedLine, day };
