// A session's calls to HQ's own tools (the hq server in its mcp.json): how long Claude Code waits for an answer, and
// whether an answer really went out.
const { MAX_SECONDS } = require('./keys');

// Without a limit of its own in mcp.json Claude Code gives up after 60 seconds, while HQ goes on working. keys_run may
// take MAX_SECONDS, plus its start and the stop of a late command.
const CALL_LIMIT_MS = (MAX_SECONDS + 60) * 1000;
const serverEntry = ({ port, tabId, headers }) => ({ type: 'http', url: `http://127.0.0.1:${port}/mcp/${tabId}`, headers, timeout: CALL_LIMIT_MS });

// res: the HTTP answer. here(): the Claude that sent the call still runs. onSent(fn): fn(here) runs once the answer has gone
// out to it, never when the session gave up on its call before (a time limit, Esc, its end).
function callOf(res, here = () => true) {
  let hungUp = false;
  res.once('close', () => { hungUp = !res.writableFinished; });
  return { onSent: (fn) => res.once('finish', () => { if (!hungUp && here()) fn(here); }) };
}

module.exports = { CALL_LIMIT_MS, serverEntry, callOf };
