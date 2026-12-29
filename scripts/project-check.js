// npm run test:projects -- [--keep] [--shots <dir>]
// The project list and a project's page (src/renderer/projects.js) on a hidden HQ_DEV instance with made-up data and
// trusted clicks and keys. The tabs point at missing folders, so no claude starts; what a terminal would send to Claude is
// read from xterm's onData.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const D = require('./dev-lib');

const argv = process.argv.slice(2), sleep = D.sleep;
const SHOTS = argv.includes('--shots') ? path.resolve(argv[argv.indexOf('--shots') + 1]) : null;
const dir = path.join(os.tmpdir(), 'hq-project-check-' + Date.now()), root = path.join(dir, 'Code'), dd = ['--data', dir.replace(/\\/g, '/')];
const run = (script, args) => execFileSync(process.execPath, [path.join(__dirname, script), ...args], { encoding: 'utf8', env: D.cleanEnv() });
const cmd = (j) => run('dev-cmd.js', [...dd, JSON.stringify(j)]);
const js = (code) => { const out = cmd({ type: 'js', code: `(async () => { ${code} })()` }); try { return JSON.parse(out); } catch { throw new Error(out.slice(0, 300) + ' in: ' + code.slice(0, 200)); } };
const start = () => run('dev-hidden.js', [...dd, '--claude-dir', path.join(dir, 'claude'), '--no-ci', '--env', 'HQ_DEV_NO_USAGE=1', '--env', 'HQ_DEV_GH=' + path.join(dir, 'gh.json')]);
const stop = () => run('dev-cmd.js', [...dd, 'stop']).trim();
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
let failed = 0, passed = 0;
function ok(name, good, seen) { if (good) { passed++; console.log('  ok    ' + name); } else { failed++; console.log('  FAIL  ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(0, 500))); } }
const shot = (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); run('dev-cmd.js', [...dd, 'shot', path.join(SHOTS, name + '.png').replace(/\\/g, '/')]); } };
// the middle of the first element of `sel` whose text has `text`
const at = (sel, text = '') => js(`const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.includes(${JSON.stringify(text)})); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };`);
async function click(sel, text) { const p = at(sel, text); if (!p) throw new Error('not there: ' + sel + ' ' + text); cmd({ type: 'click', ...p }); await sleep(250); }
async function key(keys, only) { cmd({ type: 'key', keys, ...(only ? { only } : {}) }); await sleep(250); }
const look = () => js(`const p = document.querySelector('#proj'), a = document.activeElement, t = a && a.closest('.term');
  return { open: Projects.isOpen(), title: p ? p.querySelector('h1').textContent : '', text: p ? p.innerText.replace(/\\s+/g, ' ') : '', rows: [...document.querySelectorAll('#prView .prow')].map((e) => [...e.children].map((c) => c.textContent).join('|')), more: (document.querySelector('#prView .more') || {}).textContent || '',
    focus: t ? 'terminal ' + t.dataset.id : p && p.contains(a) ? 'page' : a ? a.id || a.className || a.tagName : '', active: S.activeTabId, section: document.querySelector('.act.on, .act.active') ? document.querySelector('.act.on, .act.active').dataset.sec : '', keys: window.__keys || [], resizes: window.__resizes || 0, errs: window.__errs || [], wide: p ? p.scrollWidth - p.clientWidth : 0 };`);
const WATCH = `window.__keys = []; window.__resizes = 0; for (const [id, x] of terms) { x.term.onData((d) => __keys.push(id + ':' + d)); x.term.onResize(() => __resizes++); } return terms.size;`;

const LONG = 'https://example.com/' + 'abcdefghij'.repeat(12);
function makeData() {
  const now = Date.now(), M = 60e3, D1 = 864e5, f = (n) => path.join(root, n);
  for (const n of ['bakery-site', 'bakery-orders', 'garden-shop', 'old-shop']) fs.mkdirSync(path.join(f(n), '.git'), { recursive: true });
  const gone = (n) => path.join(f(n), 'no-such-folder'); // so no claude starts
  const card = (headline, o = {}) => ({ status: 'working', headline, summary: '', needs: '', next: '', progress: 40, updatedAt: now - 12 * M, history: [], ...o });
  const tab = (id, name, folder, o = {}) => ({ id, name, cwd: gone(folder), sessionId: '00000000-0000-4000-8000-0000' + id, ...o });
  const yes = 'the new hours go live.';
  fs.mkdirSync(path.join(dir, 'claude', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ version: 1, next: 9, seen: {}, items: [['Bakery website', ['bakery-site', 'bakery-orders'], 4 * M], ['garden-shop', ['garden-shop'], 3 * D1], ['old-shop', ['old-shop'], 20 * D1]].map(([name, folders, ago], i) => ({ id: 'P' + (i + 1), name, aka: [], folders: folders.map(f), lastAt: now - ago })) }));
  // as the version before wrote it: the section is one that version knows, no field about projects
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ roots: [root], expanded: [], selected: root, activeTabId: 'a0ead001', layout: { section: 'folders', collapsed: false, widths: {}, board: 380 },
    tabs: [tab('a0ead001', 'Team Lead', 'x', { role: 'lead' }), tab('b0000001', 'Bakery website - front page', 'bakery-site', { assignedBy: 'a0ead001' }), tab('b0000002', 'Bakery website - opening hours', 'bakery-site', { assignedBy: 'a0ead001' }), tab('b0000003', 'Order form', 'bakery-orders', { assignedBy: 'a0ead001' })],
    board: { a0ead001: card('Two projects'), b0000001: card('Photos are up', { status: 'needs_input', needs: 'Which photo: the oven or the counter?' }), b0000002: card('New hours are ready', { status: 'needs_input', needs: 'Ready for review. With your yes: ' + yes, ready: { yes, links: [{ url: 'https://example.com/test', label: 'Test page' }], at: now, by: 'worker' } }), b0000003: card('Testing on a phone ' + LONG) } }));
  fs.writeFileSync(path.join(dir, 'todos.json'), JSON.stringify({ version: 1, items: [['T1001', 'Pay the domain renewal.', 'bakery website'], ['T1002', 'Call the tax office.', 'tax office']].map(([id, text, project], i) => ({ id, text, project, session: null, createdAt: now - i * 1000, createdBy: 'Team Lead', doneAt: null, doneBy: null })) }));
  // GitHub's answers, a repository's own settings, and a document that a session wrote
  const pr = (n, title, state, o = {}) => ({ number: n, title, url: `https://github.com/acme/bakery-site/pull/${n}`, state, isDraft: false, statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }], updatedAt: new Date(now).toISOString(), ...o });
  fs.writeFileSync(path.join(dir, 'gh.json'), JSON.stringify({ 'acme/bakery-site open': [pr(14, 'New opening hours for January', 'OPEN'), pr(15, 'Order form ' + LONG, 'OPEN', { isDraft: true })], 'acme/bakery-site closed': [pr(12, 'Christmas banner', 'MERGED', { mergedAt: new Date(now - 9 * D1).toISOString() })] }));
  fs.writeFileSync(path.join(f('bakery-site'), '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/bakery-site.git\n');
  fs.writeFileSync(path.join(f('bakery-site'), 'README.md'), 'x'); fs.writeFileSync(path.join(f('bakery-site'), 'Opening hours - plan.md'), 'x');
  fs.writeFileSync(path.join(dir, 'project-files.json'), JSON.stringify({ version: 1, items: [['Opening hours - plan.md', 0], ['Gone.pdf', 0]].map(([n]) => ({ path: path.join(f('bakery-site'), n), folder: f('bakery-site'), rel: '', at: now })) }));
  fs.writeFileSync(path.join(dir, 'running.json'), JSON.stringify({ pieces: [{ id: 'R1', name: 'Nightly backup', kind: 'service', status: 'running', project: f('bakery-site'), schedule: 'daily', createdAt: now, updatedAt: now }] }));
}

async function main() {
  fs.mkdirSync(dir, { recursive: true }); makeData();
  console.log(start().trim().split('\n')[0]);
  try {
    cmd({ type: 'size', width: 1480, height: 900 }); await sleep(2000); cmd({ type: 'live', tab: 'b0000003', live: 'working' }); await sleep(300); js(WATCH);
    let v = look();
    console.log('the list');
    ok('an update does not move the manager to another section, and no page is open', v.section === 'folders' && !v.open, v);
    js('focusTerm(S.activeTabId); return 1;'); await key('Ctrl+Shift+7'); v = look();
    ok('Ctrl+Shift+7 shows the projects', v.section === 'projects' && !v.keys.length, v);
    ok('who waits stands first, with its counts; the quiet ones are folded, "No project" is last', JSON.stringify(v.rows) === JSON.stringify(['Bakery website|2|1|1 at work', 'garden-shop|3 d', 'No project|1']) && /^▸ 1 more/.test(v.more), v);
    await click('#prView .more'); v = look(); ok('a click unfolds them', v.rows.length === 4, v.rows); await click('#prView .more', '▾');

    console.log('the page'); await sleep(1500); js('__resizes = 0; return 1;');
    const seen = () => js(`return [...terms].map(([id, x]) => [id, x.term.cols, x.term.rows]);`), before = JSON.stringify(seen());
    await click('#prView .prow', 'Bakery'); v = look();
    ok('a click on a project opens its page', v.open && v.title === 'Bakery website' && v.focus === 'page', v);
    ok('it shows the question, what is ready with its yes, the to-do and who works', ['Which photo: the oven', 'With your yes: the new hours go live.', 'Pay the domain renewal.', 'Testing on a phone', 'Keeps running 1'].every((x) => v.text.includes(x)), v.text);
    ok('a long address does not make it wider', v.wide === 0, v.wide); shot('projects-page');
    cmd({ type: 'type', text: 'yes' }); await key('Enter'); v = look(); ok('typed letters and Enter reach no terminal', !v.keys.length && v.open, v.keys);
    await click('#proj .fh', 'Keeps', ''); await sleep(100); v = look();
    ok('a row unfolds', v.text.includes('Nightly backup'), v.text);
    await click('#proj .it button', 'Done'); await sleep(500); v = look();
    ok('Done ticks the to-do as the manager\'s own click', !v.text.includes('To do Pay the domain') && read('todos.json').items.find((x) => x.id === 'T1001').doneBy === 'manager', v.text);
    await click('#proj .ph button', 'Ask'); v = look(); ok('Ask the Team Lead only puts the cursor in the Ask box', v.focus === 'askText' && js(`return document.querySelector('#askText').value;`) === 'About Bakery website: ', v.focus);
    js(`document.querySelector('#askText').value = ''; return 1;`);

    console.log('pull requests, decisions, files');
    for (const x of ['Pull requests', 'Decisions', 'Files']) await click('#proj .fh', x); v = look();
    ok('pull requests with their checks, a draft, a merged one, and when they were read', ['Pull requests 2', '14 New opening hours for January checks passed', 'draft · checks passed', '12 Christmas banner merged', 'Read from GitHub just now.'].every((x) => v.text.includes(x)), v.text);
    ok('documents that are there and the README, not one that is gone', v.text.includes('Opening hours - plan.md') && v.text.includes('README.md') && !v.text.includes('Gone.pdf'), v.text);
    ok('the tick is there as the manager\'s own', v.text.includes('You ticked: "Pay the domain renewal." your own click, today'), v.text);
    const said = (o) => cmd({ type: 'tool', name: 'board_update', tab: 'b0000001', args: { status: 'working', headline: 'Putting the photo in', ...o } });
    ok('a question off the card: the session is asked for the answer', /manager_answer/.test(said({}))); await sleep(300);
    ok('without one the page says so', look().text.includes('Which photo: the oven or the counter? The answer was not written down.'), look().text);
    said({ manager_answer: 'the oven photo.' }); await sleep(400); v = look();
    ok('with one it is marked as the session\'s words', v.text.includes('Which photo: the oven or the counter? The session wrote: the oven photo.') && v.wide === 0, v.text); shot('projects-more');
    said({ status: 'needs_input', headline: 'Photos are up', needs_from_manager: 'Which photo: the oven or the counter?' }); await sleep(400);

    console.log('leaving it');
    js(`document.querySelector('#proj').focus(); return 1;`); await key('Escape', 'down'); v = look(); ok('a held Escape does nothing yet', v.open, v);
    await key('Escape', 'up'); v = look(); ok('Escape let go closes it, the focus is back in the terminal, and Claude never saw it', !v.open && /^terminal/.test(v.focus) && !v.keys.length, v);
    await key('Escape'); ok('(the same Escape does reach the terminal now, so this check can fail)', look().keys.length === 1, look().keys); js('__keys.length = 0; return 1;');
    await click('#prView .prow', 'Bakery'); await click('#proj .it button', 'Open tab'); for (let i = 0; i < 15 && look().focus !== 'terminal b0000001'; i++) await sleep(200); v = look();
    ok('Open tab goes to the session that asks, and types nothing', !v.open && v.active === 'b0000001' && v.focus === 'terminal b0000001' && !v.keys.length, v);
    await click('#prView .prow', 'Bakery'); js(`const r = document.querySelector('#proj .it.w'); r.focus(); return 1;`);
    await key('Enter', 'down'); v = look(); ok('a held Enter on a session at work does nothing yet', v.open, v);
    await key('Enter', 'up'); for (let i = 0; i < 15 && look().focus !== 'terminal b0000003'; i++) await sleep(200); v = look(); ok('let go it opens the session, and the Enter never reaches it', v.active === 'b0000003' && !v.open && !v.keys.length, v);
    await click('#prView .prow', 'Bakery'); await click('#prView .prow', 'Bakery'); ok('a second click on the project closes the page', !look().open);
    ok('no terminal changed its size', JSON.stringify(seen()) === before && look().resizes === 0, { before, now: seen() });

    console.log('while it changes');
    await click('#prView .prow', 'Bakery'); const p = at('#proj .fh', 'Keeps'); cmd({ type: 'click', kind: 'down', ...p });
    cmd({ type: 'tool', name: 'todo_add', tab: 'a0ead001', args: { text: 'Choose a frame.', project: 'bakery website' } }); await sleep(400);
    ok('nothing is redrawn under a pressed mouse', !look().text.includes('Choose a frame.')); cmd({ type: 'click', kind: 'up', ...p }); await sleep(400); v = look();
    ok('let go it counts as a click, and the page is up to date', v.text.includes('Choose a frame.') && !v.text.includes('Nightly backup'), v.text);
    cmd({ type: 'tool', name: 'project_update', tab: 'a0ead001', args: { project: 'garden-shop', name: 'Garden shop' } }); await sleep(500);
    ok('the Team Lead names a project', look().rows.some((r) => r.startsWith('Garden shop|')) && read('projects.json').items.some((x) => x.name === 'Garden shop'), look().rows);
    const no = cmd({ type: 'tool', name: 'project_update', tab: 'b0000001', args: { project: 'garden-shop', name: 'Mine' } }); await sleep(300);
    ok('a worker cannot', !read('projects.json').items.some((x) => x.name === 'Mine'), no);

    console.log('narrow, and after a restart');
    cmd({ type: 'size', width: 900, height: 760 }); await sleep(2000); v = look(); ok('nothing sticks out at 900 px', v.wide === 0 && js(`const e = document.querySelector('#prView'); return e.scrollWidth - e.clientWidth;`) === 0, v.wide); shot('projects-narrow');
    ok('no errors in the window', !v.errs.length, v.errs);
    stop(); start(); cmd({ type: 'size', width: 1480, height: 900 }); await sleep(2000); v = look(); ok('after a restart the projects are still there, and no page is open', v.section === 'projects' && !v.open && v.rows[0].startsWith('Bakery website|'), v);
  } finally {
    if (!argv.includes('--keep')) { console.log(stop()); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} } else console.log(dir);
  }
  console.log(`project-check: ${passed} ok, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
main().catch((e) => { console.error('project-check: ' + e.message.slice(0, 1500)); process.exit(1); });
