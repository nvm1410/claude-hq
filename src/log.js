// hq.log: one line per event, and the file before it as hq.log.old. Together they have to go back at least two weeks: at
// about 100 KB a day (22 Dec 2026, without the two hooks below) one file of MAX holds a month or more, and both never
// take more than twice MAX. Before 0.23.0 one file held 1 MB and 9 of 10 lines were those hooks: two days.
const fs = require('fs');
const MAX = 4_000_000;

function createLog(file, { max = MAX } = {}) {
  return (...a) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > max) fs.renameSync(file, file + '.old');
      fs.appendFileSync(file, new Date().toISOString() + ' ' + a.join(' ') + '\n');
    } catch {}
  };
}
// hooks that come with every single step of every session and say nothing a later look needs
const ROUTINE = new Set(['PreToolUse', 'PostToolUse', 'PostToolBatch', 'SubagentStop']);
const worthLogging = (event) => !ROUTINE.has(event);

module.exports = { createLog, worthLogging, MAX };
