// The top row (To do, search, usage, Remote): its texts get shorter, in this order, until everything fits the window.
// Measured, not guessed from the window's width: the usage, the to-do count and the switches change their own width.
// No part is ever cut: the grid (#topbar in style.css) gives each at least the width of its text.
(() => {
  const STEPS = ['nokey', 'short', 'noreset', 'tight', 'icon']; // no shortcut hint, "Search", no reset times, ★ ◆, only the lens
  const bar = $('#topbar');
  let width = 0, last = '';
  // called after a part changed its text; a state push that changed none costs no layout
  window.fitTopbar = function fitTopbar() {
    const key = width + '|' + bar.textContent + '|' + bar.querySelectorAll('.hidden').length;
    if (!width || key === last) return;
    last = key;
    bar.classList.remove(...STEPS);
    for (const s of STEPS) { if (bar.scrollWidth <= bar.clientWidth) break; bar.classList.add(s); }
  };
  new ResizeObserver(() => { width = bar.clientWidth; fitTopbar(); }).observe(bar);
})();
