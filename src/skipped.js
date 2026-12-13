// What a board card asks of the manager (needs_from_manager) and the manager does not want to do: removed in the to-do
// drawer (src/renderer/todo.js). It stays hidden everywhere HQ says "needs you" for it (card, drawer, badges, phone
// view, Windows notification) until that card asks for something different. Kept on the tab (tab.skipped, in
// state.json), so it holds across a restart and a reopen; the card itself is not changed.
const squash = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const keyOf = (s) => squash(s).toLowerCase();

const sameAsk = (a, b) => !!keyOf(a) && keyOf(a) === keyOf(b);
const isSkipped = (tab, needs) => !!(tab && tab.skipped && keyOf(needs) && keyOf(needs) === tab.skipped.key);
function skip(tab, needs, now = Date.now()) {
  if (!keyOf(needs)) return false;
  tab.skipped = { key: keyOf(needs), text: squash(needs), at: now, told: false };
  return true;
}
// the manager wants it after all; true if the Team Lead had been told that it was skipped
function unskip(tab) {
  const told = !!(tab.skipped && tab.skipped.told);
  delete tab.skipped;
  return told;
}
// the card asks for something else now: the skip is over, also for the old text. An ask that only went away keeps it
const isOver = (tab, needs) => !!(tab && tab.skipped && keyOf(needs) && !isSkipped(tab, needs));

// the card as the manager sees it
function view(tab, card) {
  if (!card || !isSkipped(tab, card.needs)) return card;
  return { ...card, needs: '', skipped: card.needs, status: card.status === 'needs_input' || card.status === 'blocked' ? 'idle' : card.status };
}

module.exports = { sameAsk, isSkipped, skip, unskip, isOver, view };
