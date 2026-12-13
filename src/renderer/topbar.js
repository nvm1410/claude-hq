// What gets shorter when there is little room, step by step until it fits: the top row (To do, search, usage, Remote)
// and the Board's heading. Measured, not guessed from the window's width: the counts, the usage and the switches change
// their own width. Nothing in them is ever cut or wraps: style.css gives each part at least the width of its text.
(() => {
  // a part of the page that calls back after it changed its text; when nothing changed, that costs no layout
  function fitter(el, steps) {
    let width = 0, last = '';
    const fit = () => {
      const key = width + '|' + el.textContent + '|' + el.querySelectorAll('.hidden').length;
      if (!width || key === last) return;
      last = key;
      el.classList.remove(...steps);
      for (const s of steps) { if (el.scrollWidth <= el.clientWidth) break; el.classList.add(s); }
    };
    new ResizeObserver(() => { width = el.clientWidth; fit(); }).observe(el);
    return fit;
  }
  // no shortcut hint, "Search", no reset times, ★ ◆ instead of names, only the lens
  window.fitTopbar = fitter($('#topbar'), ['nokey', 'short', 'noreset', 'tight', 'icon']);
  // "⚑ 2" instead of "⚑ 2 lessons flagged for you", "⏱ 9" instead of "⏱ 9 running"
  window.fitBoardHead = fitter($('#board .pane-head'), ['fewl', 'fewr']);
})();
