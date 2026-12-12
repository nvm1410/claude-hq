// npm run dev:cmd -- [--data <dir>] <command>
// Sends one command to a hidden HQ_DEV instance (dev-cmd.json in its data folder) and prints its answer.
//   '<json>'          any dev command, e.g. '{"type":"tool","name":"list_sessions"}' or '{"type":"js","code":"1+1"}'
//   shot <file.png>   screenshot: taken twice, the second kept (the first can be an old frame of a hidden window)
//   stop              quit it, wait until it is gone, and end any claude.exe it left behind
// The JSON is checked here first: HQ drops a bad dev-cmd.json silently (a Windows path with backslashes is the usual
// cause: write paths with forward slashes). After sending, the script waits for HQ's "dev <type>" line in hq.log,
// so a command that was not taken is reported instead of looking ignored.
const fs = require('fs');
const path = require('path');
const D = require('./dev-lib');

const OUT = { tool: 'tool-out.txt', js: 'js-out.txt', screen: 'screen.txt', dump: 'dump.txt', rcscreen: 'rcscreen.json', search: 'search-out.json', shot: 'shot.png' };

async function send(dir, cmd) {
  const outFile = OUT[cmd.type] && path.join(dir, OUT[cmd.type]);
  if (outFile) try { fs.unlinkSync(outFile); } catch {}
  const t0 = Date.now();
  fs.writeFileSync(path.join(dir, 'dev-cmd.json'), JSON.stringify(cmd));
  let taken = false;
  for (let i = 0; i < 40 && !taken; i++) {
    await D.sleep(150);
    taken = D.logSince(dir, t0 - 5).some((l) => l.includes(' dev ' + cmd.type));
  }
  if (!taken) throw new Error(`HQ did not take "${cmd.type}" within 6 s: is the dev instance running (pid ${D.readPid(dir) || 'unknown'}) with HQ_DEV=1?`);
  if (!outFile) return '';
  for (let i = 0; i < 200; i++) {
    if (fs.existsSync(outFile)) { await D.sleep(150); return outFile; }
    await D.sleep(100);
  }
  throw new Error(`no ${path.basename(outFile)} after 20 s`);
}

async function main() {
  const argv = process.argv.slice(2);
  const dir = D.dataDir(argv);
  const rest = argv.filter((a, i) => a !== '--data' && argv[i - 1] !== '--data');
  const [first, second] = rest;
  if (!first) throw new Error('usage: dev-cmd [--data <dir>] \'<json>\' | shot <file.png> | stop');
  if (first === 'shot') {
    if (!second) throw new Error('shot needs a file name');
    await send(dir, { type: 'shot' });
    const f = await send(dir, { type: 'shot' });
    const to = path.resolve(second.replace(/\//g, path.sep));
    fs.copyFileSync(f, to);
    return console.log(to);
  }
  if (first === 'stop') {
    const pid = D.readPid(dir);
    if (D.pidAlive(pid)) {
      try { await send(dir, { type: 'quit' }); } catch {}
      for (let i = 0; i < 60 && D.pidAlive(pid); i++) await D.sleep(250);
      if (D.pidAlive(pid)) { try { process.kill(pid); } catch {} console.log('quit did not end it in 15 s: killed pid', pid); }
    }
    await D.sleep(1500);
    const left = D.devClaudes(dir);
    for (const p of left) try { process.kill(p); } catch {}
    return console.log(`stopped${left.length ? '; ended leftover claude.exe ' + left.join(', ') : '; no claude.exe left'}`);
  }
  let cmd;
  try { cmd = JSON.parse(first); } catch (e) { throw new Error('not valid JSON (' + e.message + '). Use forward slashes in paths: "D:/x/y", not "D:\\x\\y".'); }
  if (!cmd || typeof cmd.type !== 'string') throw new Error('a dev command needs a "type"');
  const f = await send(dir, cmd);
  if (f) console.log(fs.readFileSync(f, 'utf8').slice(0, 6000));
  else console.log('sent');
}
main().catch((e) => { console.error('dev:cmd: ' + e.message); process.exit(1); });
