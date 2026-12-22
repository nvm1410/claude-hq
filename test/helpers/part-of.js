// Runs one top-level function of main.js or the page as it stands in the file, with stand-ins for everything it uses:
// for the lines that connect the tested modules, which no module test sees. A name without a stand-in throws.
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', '..', 'src');

// start: how it begins, at the start of a line; it goes to the first line that starts with "}" (or with `end`)
function partOf(file, start, stubs, { end = '\n}', wrap = (s) => s } = {}) {
  const s = '\n' + fs.readFileSync(path.join(SRC, file), 'utf8').replace(/\r\n/g, '\n'), i = s.indexOf('\n' + start);
  if (i < 0 || s.indexOf('\n' + start, i + 1) >= 0) throw new Error(`${file}: "${start}" is not there exactly once`);
  const j = s.indexOf(end, i + 1);
  const code = wrap(s.slice(i + 1, j + end.length));
  const scope = new Proxy(stubs, { has: (o, k) => typeof k === 'string' && (k in o || !(k in globalThis)), get: (o, k) => { if (k === Symbol.unscopables) return undefined; if (k in o) return o[k]; throw new Error('no stand-in for ' + String(k)); } });
  return new Function('scope', `with (scope) { return (${code}); }`)(scope);
}
module.exports = { partOf };
