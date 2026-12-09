// Text that Claude HQ types into a session's terminal, or stores from a session (board cards, lessons, Running
// pieces), must never carry terminal control characters. A board headline holding ESC [ 2 0 1 ~ would end HQ's
// bracketed paste early, and everything after it would arrive in the Team Lead as real keystrokes.
// cleanCtl keeps \n and \t, turns \r\n and a lone \r into \n, and drops every other C0 control (ESC included), DEL and
// the C1 range (U+0080 to U+009F). Printable Unicode (accents, Vietnamese, emoji) is untouched.
// Written as \u escapes on purpose: no raw control bytes in this file.
const CTL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

function cleanCtl(s) {
  if (s == null) return s;
  return String(s).replace(/\r\n?/g, '\n').replace(CTL, '');
}

// same, for a one-line value (a name, a title): line breaks and tabs become spaces
function cleanLine(s) {
  if (s == null) return s;
  return cleanCtl(s).replace(/[\n\t]+/g, ' ');
}

module.exports = { cleanCtl, cleanLine };
