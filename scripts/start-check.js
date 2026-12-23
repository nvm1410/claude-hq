// npm run test:start -- [--keep]
// Sessions that do not come up (src/start-watch.js), in a hidden HQ_DEV instance with a stand-in for claude.exe
// (test/helpers/fake-claude.cs, compiled here): no model and little memory. First Claude Code's own update, as npm does it:
// claude.exe is gone for a moment, then a text file, then the new program, while sessions are woken one after the other.
// Then starts that hang, end early, are slow or ask something. The page never shows these tabs. About a minute.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const D = require('./dev-lib');

const sleep = D.sleep;
const dir = path.join(os.tmpdir(), 'hq-start-check-' + Date.now() + '-' + process.pid);
const bin = path.join(dir, 'bin'), exe = path.join(bin, 'claude.exe'), real = path.join(bin, 'real.exe');
const run = (script, args) => execFileSync(process.execPath, [path.join(__dirname, script), '--data', dir.replace(/\\/g, '/'), ...args], { encoding: 'utf8', env: D.cleanEnv() });
async function cmd(c, out) {
  const f = path.join(dir, 'dev-cmd.json'), o = out && path.join(dir, out);
  const until = async (p, want, what) => { for (let i = 0; fs.existsSync(p) !== want; i++) { if (i > 600) throw new Error(what + ': ' + JSON.stringify(c).slice(0, 200)); await sleep(20); } };
  if (o) fs.rmSync(o, { force: true });
  await until(f, false, 'HQ is busy');
  fs.writeFileSync(f + '.new', JSON.stringify(c)); fs.renameSync(f + '.new', f);
  await until(f, false, 'HQ did not take it');
  if (!o) return '';
  await until(o, true, 'no answer'); await sleep(40);
  return fs.readFileSync(o, 'utf8');
}
const tool = (name, args) => cmd({ type: 'tool', name, args }, 'tool-out.txt');
let failed = 0, passed = 0;
function ok(name, good, seen) { if (good) { passed++; console.log('  ok    ' + name); } else { failed++; console.log('  FAIL  ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 700))); } }

// what npm leaves at claude.exe while it updates Claude Code: a text file (its install script then puts the program there)
const STUB = 'echo "Error: claude native binary not installed." >&2\nexit 1\n';
const put = (what) => { fs.rmSync(exe, { force: true }); if (what === 'stub') fs.writeFileSync(exe, STUB); else if (what === 'real') fs.linkSync(real, exe); };

const NAMES = ['Wake 1', 'Wake 2', 'Wake 3', 'Wake 4', 'Wake 5', 'Hang once', 'Hang always', 'Ends once', 'Ends always', 'Slow', 'Asks', 'Theme', 'Text', 'Banner', 'Never clicked'];
const MODES = { 'Hang once': 'hang', 'Hang always': 'hang\nhang\nhang', 'Ends once': 'exit 3', 'Ends always': 'exit 3\nexit 3\nexit 3', Slow: 'slow 27', Asks: 'ask\nask', Theme: 'theme\ntheme', Text: 'text\ntext', Banner: 'banner', 'Team Lead': 'exit 1' };
const id = (i) => 'b' + String(i).padStart(7, '0'), sid = (i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const home = (name) => path.join(dir, 'work', name.replace(/ /g, '-'));
const lines = (name, file) => { try { return fs.readFileSync(path.join(home(name), file), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const starts = (name) => lines(name, 'starts.txt'), got = (name) => lines(name, 'got.txt');
const log = () => fs.readFileSync(path.join(dir, 'hq.log'), 'utf8').split('\n');
const live = async (name) => { const t = await tool('list_sessions', {}); return (t.split(/\n(?=- )/).find((b) => b.startsWith('- ' + name + ' [')) || '').split('\n').slice(3).join(' | '); };
const note = (n) => got('Team Lead').filter((l) => l.includes(`"${n}"`) && /not (been )?delivered/i.test(l));
async function until(what, ms) { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(250)) if (what()) return true; return false; }

function makeData() {
  fs.mkdirSync(bin, { recursive: true });
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(csc, ['-nologo', '-platform:x64', '-out:' + real, path.join(D.REPO, 'test', 'helpers', 'fake-claude.cs')], { windowsHide: true });
  const old = path.join(dir, 'claude', 'projects', 'x'); fs.mkdirSync(old, { recursive: true });
  const all = ['Team Lead', ...NAMES];
  all.forEach((n, i) => { fs.mkdirSync(home(n), { recursive: true }); if (MODES[n]) fs.writeFileSync(path.join(home(n), 'mode.txt'), MODES[n]); fs.writeFileSync(path.join(old, sid(i) + '.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: 'before' } }) + '\n'); });
  fs.mkdirSync(home('New'), { recursive: true });
  const off = { on: false, owed: false };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ roots: [path.join(dir, 'work')], expanded: [], selected: home('Wake 1'), activeTabId: id(0), layout: { section: 'folders', collapsed: false, widths: {}, board: 380 },
    remoteControl: off, remoteAssistant: off, remoteWorkers: { on: false },
    tabs: all.map((n, i) => ({ id: id(i), name: n, cwd: home(n), sessionId: sid(i), role: i ? 'worker' : 'lead', assignedBy: i ? id(0) : null })), board: {} }));
}
const send = (name, message) => tool('send_to_session', { session: name, message });

async function main() {
  makeData(); put('real'); put('stub');
  const env = ['--env', 'HQ_DEV_CLAUDE=' + exe, '--env', 'HQ_DEV_NO_USAGE=1', '--env', 'HQ_DEV_CLAUDE_WAIT=12', '--claude-dir', path.join(dir, 'claude')];
  try {
    console.log('HQ starts while Claude Code updates itself');
    run('dev-hidden.js', ['--no-ci', '--cheap-lead', ...env]);
    await sleep(3000); put('real');
    ok('the Team Lead comes up', await until(() => starts('Team Lead').length, 15000), starts('Team Lead'));
    ok('its Claude ends at once with an error: tried once more, in its own conversation', await until(() => starts('Team Lead').length === 2, 8000) && starts('Team Lead').every((l) => l.includes('resume ' + sid(0))), starts('Team Lead'));
    await sleep(3000);

    // these take up to 45 s, so they are woken first; what became of them comes further down
    const some = Object.keys(MODES).filter((n) => n !== 'Team Lead'); for (const n of some) await send(n, 'message for ' + n);
    const t1 = Date.now();

    console.log('sessions are woken one after the other, and Claude Code updates itself in the middle');
    const said = {}; let during = ''; const t0 = Date.now();
    const upd = (async () => { await sleep(700); put('none'); await sleep(900); put('stub'); await sleep(4000); put('real'); })();
    for (const n of NAMES.slice(0, 5)) { said[n] = await send(n, 'message for ' + n); if (n === 'Wake 2') said.New = await tool('spawn_session', { folder: home('New'), name: 'New', task: 'count the boxes' }); if (n === 'Wake 3') during = await live(n); await sleep(n === 'Wake 3' ? 500 : 900); }
    await upd;
    for (const n of NAMES.slice(0, 5)) ok(`${n}: its message arrives once, without a click`, await until(() => got(n).length, 15000) && got(n).length === 1 && starts(n).length === 1, { got: got(n), starts: starts(n), live: await live(n) });
    ok('a new session gets its task, once', await until(() => starts('New').length, 5000) && starts('New').length === 1 && /BRIEF .*count the boxes/.test(starts('New')[0]), starts('New'));
    ok('no answer sounds like success while nothing runs', Object.entries(said).every(([n, t]) => n === 'New' ? !/^Started/.test(t) : /not delivered yet/i.test(t) && !/handed to/i.test(t)), said);
    ok('list_sessions says what a waiting session waits for', /updat/i.test(during), during);
    console.log('  (from the first message to the last delivery: ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');

    await sleep(Math.max(0, 26000 - (Date.now() - t1))); // the second starts are over: the program may go again
    console.log('an update that never ends');
    put('stub'); await send('Never clicked', 'first message');
    ok('the Team Lead is told', await until(() => note('Never clicked').length, 25000), { lead: got('Team Lead').slice(-2), live: await live('Never clicked') });
    put('real'); await send('Never clicked', 'second message');
    ok('a later message starts it, and both arrive, in order', await until(() => got('Never clicked').length === 2, 20000) && /first message/.test(got('Never clicked')[0]), got('Never clicked'));
    ok('the note went out once', note('Never clicked').length === 1);

    console.log('starts that hang, end early, are slow or ask something');
    ok('one that ends at once is started again, message delivered once', await until(() => got('Ends once').length, 20000) && starts('Ends once').length === 2, { starts: starts('Ends once'), got: got('Ends once') });
    ok('one that hangs is started again after about 20 s, message delivered once', await until(() => got('Hang once').length, 45000) && starts('Hang once').length === 2 && Date.now() - t1 > 18000, { ms: Date.now() - t1, starts: starts('Hang once'), got: got('Hang once') });
    ok('a slow one that still prints is left alone, message delivered once', await until(() => got('Slow').length, 20000) && starts('Slow').length === 1, { starts: starts('Slow'), got: got('Slow') });
    ok('the Team Lead is told once of one that never comes up: its name, not delivered', await until(() => note('Hang always').length && note('Ends always').length, 40000) && note('Hang always').length === 1 && note('Ends always').length === 1, got('Team Lead'));
    await sleep(3000);
    ok('two starts each, no more', starts('Hang always').length === 2 && starts('Ends always').length === 2, [starts('Hang always'), starts('Ends always')]);
    ok('list_sessions says so too', /not start|did not come up/i.test(await live('Ends always')), await live('Ends always'));
    ok('one that asks a question is never started again', starts('Asks').length === 1 && !got('Asks').length, starts('Asks'));
    const asks = (n) => got('Team Lead').filter((l) => l.includes(`"${n}"`));
    for (const n of ['Theme', 'Text']) ok(`${n}: a question HQ does not know is left alone; the Team Lead hears that it waits for the manager, once`, await until(() => asks(n).length, 30000) && starts(n).length === 1 && asks(n).length === 1 && /manager/.test(asks(n)[0]) && /not (been )?delivered/.test(asks(n)[0]) && !/did not come up/.test(asks(n)[0]), { starts: starts(n), notes: asks(n), live: await live(n) });
    const tabOf = (n) => id(['Team Lead', ...NAMES].indexOf(n));
    await cmd({ type: 'activate', tab: tabOf('Theme') }); await cmd({ type: 'input', tab: tabOf('Theme'), text: '\r' }); await sleep(6000);
    ok('when the manager ends it at its question, it stays ended', starts('Theme').length === 1 && /stopped/.test(await live('Theme')), { starts: starts('Theme'), live: await live('Theme') });
    // a start that hangs with some text on its screen: no question, but HQ can't know that
    ok('one that hangs with text on its screen: the note names the way out', await until(() => asks('Banner').length, 20000) && /Restart Claude \(resume\)/.test(asks('Banner')[0]), asks('Banner'));
    const more = await send('Banner', 'second message for Banner');
    ok('sending again does not claim that it is being started', /not delivered yet/i.test(more) && /Restart Claude \(resume\)/.test(more) && !/being started now|starts it once more/.test(more), more);
    await cmd({ type: 'activate', tab: tabOf('Banner') }); await cmd({ type: 'js', code: `hq.lockPress('${tabOf('Banner')}', 'here')` }, 'js-out.txt'); await sleep(500); await cmd({ type: 'input', tab: tabOf('Banner'), text: '\r' }); await sleep(3000);
    ok('Enter there does not make it look at work', /waiting for the manager/.test(await live('Banner')), await live('Banner'));
    await cmd({ type: 'js', code: `hq.restart('${tabOf('Banner')}')` }, 'js-out.txt');
    ok('Restart Claude brings it up, both messages arrive in order', await until(() => got('Banner').length === 2, 15000) && /second/.test(got('Banner')[1]) && starts('Banner').length === 2, { got: got('Banner'), starts: starts('Banner') });
    ok('nothing else was reported as not delivered', !NAMES.filter((n) => !/always|Never|Theme|Text|Asks|Banner/.test(n)).some((n) => note(n).length), got('Team Lead'));
    ok('hq.log names each failed start', ['Hang once', 'Hang always', 'Ends once', 'Ends always'].every((n) => log().some((l) => / start: /.test(l) && l.includes(n))));

    console.log('the Team Lead\'s Claude ends at once every time');
    fs.writeFileSync(path.join(home('Team Lead'), 'mode.txt'), 'exit 1\nexit 1'); const was = starts('Team Lead').length;
    await cmd({ type: 'activate', tab: id(0) }); await cmd({ type: 'js', code: `hq.restart('${id(0)}')` }, 'js-out.txt'); await until(() => starts('Team Lead').length === was + 2, 12000); await sleep(4500);
    ok('it stops after the second try, with its conversation', starts('Team Lead').length === was + 2 && /stopped/.test(await live('Team Lead')), { starts: starts('Team Lead'), live: await live('Team Lead') });
    await cmd({ type: 'input', tab: id(0), text: '\r' });
    ok('Enter starts it again, in the same conversation', await until(() => starts('Team Lead').length === was + 3, 8000) && starts('Team Lead').every((l) => l.includes('resume ' + sid(0))), starts('Team Lead'));
    const file = path.join(dir, 'claude', 'projects', 'x', sid(0) + '.jsonl'), n0 = starts('Team Lead').length;
    fs.renameSync(file, file + '.away'); await cmd({ type: 'js', code: `hq.restart('${id(0)}')` }, 'js-out.txt'); await sleep(5000);
    ok('its conversation file is gone: nothing is started, no empty conversation', starts('Team Lead').length === n0 && /stopped/.test(await live('Team Lead')), { starts: starts('Team Lead').slice(n0), live: await live('Team Lead') });
    fs.renameSync(file + '.away', file); await cmd({ type: 'input', tab: id(0), text: '\r' });
    ok('the file is back: Enter starts it with its conversation', await until(() => starts('Team Lead').length === n0 + 1, 8000) && starts('Team Lead').at(-1).includes('resume ' + sid(0)), starts('Team Lead').slice(n0));
    // Windows notifications (a test copy only writes them into hq.log)
    const told = log().filter((l) => / notification: /.test(l)).map((l) => l.split(' notification: ')[1].trim());
    ok('no notification for a worker that finished', got('Wake 1').length > 0 && !told.some((l) => /finished$|needs you$|blocked$/.test(l) && !/^Team Lead/.test(l)), told);
    ok('one for each session that waits at a question', ['Asks', 'Theme', 'Text'].every((n) => told.filter((l) => l === n + ' needs your approval').length === 1), told);
    ok('nothing went in twice anywhere', NAMES.every((n) => new Set(got(n)).size === got(n).length));
  } finally {
    try { console.log(run('dev-cmd.js', ['stop']).trim().split('\n').pop()); } catch (e) { console.log('stop: ' + String(e.message).slice(0, 200)); }
    if (process.argv.includes('--keep') || failed) console.log('data: ' + dir); else fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  console.log(`start-check: ${passed} ok, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error('start-check: ' + e.message); process.exit(1); });
