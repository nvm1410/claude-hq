// Closing the window is not quitting (since 0.13.0). A misclick on the X used to end every running session and cancel
// the wake-ups they had scheduled. Now the X (and Alt+F4) hides HQ to its tray icon and everything keeps running. A
// real quit is the tray icon's menu or the menu at the bottom of the activity bar, and it asks first while a session
// is busy. What still ends HQ without asking: Windows shutting down or logging off, `"Claude HQ.exe" --quit` (the
// install script) and an installer, which ends HQ's processes itself.

// what the window's close event does: 'close' (let it), 'hide' (tray) or 'minimize' (no tray icon to come back from;
// never in a dev instance, whose window must stay hidden)
function closeAction({ quitting, tray, dev }) {
  if (quitting) return 'close';
  return tray || dev ? 'hide' : 'minimize';
}

// sessions a quit would interrupt. active: at work or at a prompt. waiting: idle, but the card says working or blocked,
// so it waits on something (a cloud or on-chain run, a wake-up it scheduled, which dies with the session).
function quitBusy(tabs) {
  const active = tabs.filter((t) => ['working', 'starting', 'needs_approval'].includes(t.live));
  const waiting = tabs.filter((t) => !active.includes(t) && t.live === 'waiting' && ['working', 'blocked'].includes(t.boardStatus));
  return { active: active.map((t) => t.name), waiting: waiting.map((t) => t.name) };
}

const list = (names) => names.slice(0, 8).join(', ') + (names.length > 8 ? ` and ${names.length - 8} more` : '');
function quitText({ active, waiting }) {
  return {
    title: 'Quit Claude HQ?',
    body: [active.length ? `Working now: ${list(active)}.` : '', waiting.length ? `Waiting on something: ${list(waiting)}.` : '',
      'Quitting stops them and cancels any wake-up they set. To keep them running, close the window with the X instead: Claude HQ stays in the tray, next to the clock.'].filter(Boolean).join(' '),
  };
}

const HINT = ['Claude HQ is still running', 'Your sessions keep working. Click the Claude HQ icon in the tray (next to the clock) to open it again; right-click it to quit.'];

module.exports = { closeAction, quitBusy, quitText, HINT };
