// npm run test:reminders -- [--shots <dir>] [--keep]
// Reminders (src/renderer/reminders.js, the drawer, the push messages) on a hidden HQ_DEV instance with made-up data, trusted
// clicks and keys, its own clock (dev-cmd remclock) and a stand-in for ntfy.sh on this PC. The tabs point at missing folders,
// so no claude starts; what a terminal would send to Claude is read from xterm's onData. About a minute and a half.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const D = require('./dev-lib');
const RD = require('../src/reminder-dates');
const { fakeNtfy } = require('../test/helpers/fake-ntfy');

const argv = process.argv.slice(2), sleep = D.sleep;
const SHOTS = argv.includes('--shots') ? path.resolve(argv[argv.indexOf('--shots') + 1]) : null;
const dir = path.join(os.tmpdir(), 'hq-remind-check-' + Date.now()), dd = ['--data', dir.replace(/\\/g, '/')];
// not execFileSync: the stand-in for ntfy.sh lives in this process and must be able to answer meanwhile
const run = (script, args) => new Promise((yes, no) => execFile(process.execPath, [path.join(__dirname, script), ...args], { encoding: 'utf8', env: D.cleanEnv(), windowsHide: true }, (e, out, err) => (e ? no(new Error((err || e.message).slice(-600))) : yes(out))));
const cmd = (j) => run('dev-cmd.js', [...dd, JSON.stringify(j)]);
const js = async (code) => { const out = await cmd({ type: 'js', code: `(async () => { ${code} })()` }); try { return JSON.parse(out); } catch { throw new Error(out.slice(0, 300) + ' in: ' + code.slice(0, 200)); } };
const tool = async (name, args, tab) => { await cmd({ type: 'tool', name, args, ...(tab ? { tab } : {}) }); return fs.readFileSync(path.join(dir, 'tool-out.txt'), 'utf8'); };
const log = () => fs.readFileSync(path.join(dir, 'hq.log'), 'utf8');
let failed = 0, passed = 0, clock = 0, set = 0;
function ok(name, good, seen) { if (good) { passed++; console.log('  ok    ' + name); } else { failed++; console.log('  FAIL  ' + name + (seen === undefined ? '' : ': ' + JSON.stringify(seen).slice(-700))); } }
const shot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await run('dev-cmd.js', [...dd, 'shot', path.join(SHOTS, name + '.png').replace(/\\/g, '/')]); } };
const at = (sel, text = '') => js(`const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.includes(${JSON.stringify(text)}) && x.getClientRects().length); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };`);
async function click(sel, text) { const p = await at(sel, text); if (!p) throw new Error('not there: ' + sel + ' ' + text); await cmd({ type: 'click', ...p }); await sleep(250); }
const key = async (keys) => { await cmd({ type: 'key', keys }); await sleep(200); };
const type = async (text) => { await cmd({ type: 'type', text }); await sleep(text.length * 20 + 250); }; // dev-cmd is back before the last letter
// the reminders' clock: from here it goes on by itself. The stand-in for ntfy.sh keeps the same time
async function time(t) { clock = new Date(t).getTime(); set = Date.now(); await cmd({ type: 'remclock', at: t }); if (ntfy) ntfy.deliver(); await sleep(400); }
let ntfy = null;
const view = () => js(`const v = document.querySelector('#remView'), q = (s, r = v) => [...r.querySelectorAll(s)].filter((e) => e.getClientRects().length).map((e) => e.innerText.replace(/\\s+/g, ' ').trim()), a = document.activeElement, t = a && a.closest('.term');
  return { groups: q('.rgroup'), rows: q('.rem'), sum: q('.sum')[0], warn: q('.rwarn'), phone: q('.rphone')[0], line: v.querySelector('.radd input').value, form: !v.querySelector('.remform').classList.contains('hidden'), toast: document.querySelector('#toast') ? document.querySelector('#toast').innerText : '',
    badge: document.querySelector('.act[data-sec=reminders] .abadge').textContent, n: document.querySelector('#todoBtn .tn').textContent, wide: v.scrollWidth - v.clientWidth, focus: t ? 'terminal' : v.contains(a) ? 'section' : document.querySelector('#todo').contains(a) ? 'drawer' : a ? a.tagName : '', field: a ? a.id : '', foot: (v.querySelector('.rfoot span') || {}).textContent,
    drawer: q('#todo .tgroup, #todo .trow', document), dwide: document.querySelector('#todo .tbody').scrollWidth - document.querySelector('#todo .tbody').clientWidth, keys: window.__keys || [], resizes: window.__resizes, section: LAY.section, errs: window.__errs || [] };`);

const LONG = 'https://example.com/' + 'abcdefghij'.repeat(12);
function makeData() {
  const now = Date.now(), M = 60e3, nowhere = path.join(dir, 'no-such-folder');
  const card = (headline, o = {}) => ({ status: 'working', headline, summary: '', needs: '', next: '', progress: 40, updatedAt: now - 12 * M, history: [], ...o });
  const tab = (id, name, o = {}) => ({ id, name, cwd: nowhere, sessionId: '00000000-0000-4000-8000-0000' + id, ...o });
  fs.mkdirSync(path.join(dir, 'claude', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ roots: [dir], expanded: [], selected: dir, activeTabId: 'a0ead001', layout: { section: 'notes', collapsed: false, widths: {}, board: 380 },
    tabs: [tab('a0ead001', 'Team Lead', { role: 'lead' }), tab('b0000001', 'Bakery website - front page', { assignedBy: 'a0ead001' }), tab('b0000002', 'Assistant', { role: 'assistant' })],
    board: { a0ead001: card('Two projects'), b0000001: card('Photos are up', { status: 'needs_input', needs: 'Which photo: the oven or the counter?' }) } }));
  fs.writeFileSync(path.join(dir, 'todos.json'), JSON.stringify({ version: 1, items: [{ id: 'T1001', text: 'Pay the domain renewal.', project: 'bakery', session: null, createdAt: now - 60 * M, createdBy: 'Team Lead', doneAt: null, doneBy: null }] }));
}

async function main() {
  fs.mkdirSync(dir, { recursive: true }); makeData();
  ntfy = await fakeNtfy({ now: () => (clock ? clock + Date.now() - set : Date.now()) });
  const t0 = Date.now();
  await run('dev-hidden.js', [...dd, '--claude-dir', path.join(dir, 'claude'), '--no-ci', '--env', 'HQ_DEV_NO_USAGE=1', '--env', 'HQ_DEV_NTFY=' + ntfy.url]);
  try {
    await cmd({ type: 'size', width: 1480, height: 900 }); await sleep(1500);
    await js(`window.__keys = []; window.__resizes = 0; for (const [id, x] of terms) { x.term.onData((d) => __keys.push(id + ':' + d)); } focusTerm(S.activeTabId); return 1;`);
    await time('2026-12-29T14:00');
    console.log('adding');
    let v = await view(); ok('an update does not move the manager to another section', v.section === 'notes', v.section);
    await key('Ctrl+Shift+R'); v = await view(); ok('Ctrl+Shift+R opens it with the keyboard in the line', v.section === 'reminders' && v.focus === 'section' && !v.keys.length, v);
    ok('empty: it says how', v.phone && !v.form && !v.rows.length, v);
    await type('tomorrow 9:00 send the report to the accountant'); v = await view();
    ok('the full date shows before it is saved', v.sum === 'Tomorrow, Wed 30 December 2026, 09:00. Once.', v.sum); await shot('add-once');
    await key('Enter'); v = await view(); ok('Enter saves it and empties the line', v.rows.length === 1 && /^Wed 30 Dec 09:00 send the report/.test(v.rows[0]) && v.line === '' && !v.form && v.focus === 'section', v);
    await type('every Friday 16:00 send the hours to the bookkeeper until 30 June 2027'); v = await view(); ok('a repeat with its end', v.sum === 'First time: Fri 1 January 2027, 16:00. Every Friday, until 30 June 2027.', v.sum); await shot('add-repeat'); await key('Enter');
    await type('every weekday 8:30 read the booking inbox'); await key('Enter'); await type('on the 31st of every month at 10:00 pay the shop rent'); await key('Enter'); await type('every year on 1 March look at the prices for the summer season'); await key('Enter');
    await type('today 9:00 too late'); v = await view(); ok('a time that has passed is said and not saved', /has passed/.test(v.sum), v.sum); await key('Enter'); ok('...also not with Enter', (await view()).rows.length === 5); await key('Escape'); v = await view(); ok('Esc empties the line and goes nowhere', v.line === '' && !v.keys.length && v.focus === 'section', v);
    await type('every 2 weeks water the plants'); v = await view(); ok('a repeat it does not know is said', /does not know this way/.test(v.sum) && v.foot === 'Enter goes to the fields', [v.sum, v.foot]);
    const n0 = v.rows.length; await key('Enter'); v = await view(); ok('Enter then goes to the field and saves nothing', v.rows.length === n0 && v.field === 'rem-kind' && v.foot === 'Enter saves', [v.rows.length, v.field, v.foot]); await key('Escape');
    await type('call the plumber'); v = await view(); ok('no day or time: said, with the time it takes', /Wed 30 December 2026, 09:00.*No day or time found, so this is the next 09:00/.test(v.sum), v.sum); await key('Enter'); v = await view(); ok('...and the first Enter goes to the day', v.rows.length === n0 && v.field === 'rem-date', v.field); await shot('add-unsure'); await key('Escape');
    await type('12/31 order flour'); v = await view(); ok('a day that can mean two is asked for', /^Is "12\/31" day\/month or month\/day\? Choose the day\.$/.test(v.sum), v.sum); await shot('add-ask'); await key('Enter'); await key('Enter'); v = await view(); ok('no Enter saves it without a day', v.rows.length === n0 && v.field === 'rem-date' && v.form, v);
    await js(`const i = document.querySelector('#rem-date'); i.value = '2026-12-31'; i.dispatchEvent(new Event('input')); return 1;`); v = await view(); ok('the day chosen: the question is gone', /^Thu 31 December 2026, 09:00\. Once\.$/.test(v.sum), v.sum); await key('Enter'); v = await view(); ok('and Enter saves it', v.rows.some((r) => /^Thu 31 Dec 09:00 order flour/.test(r)) && v.focus === 'section', v.rows);
    await click('#remView button.tx', 'order flour'); await click('#remView .rbtns button', 'Remove');
    await click('#remView .radd input'); await type('wed 30 dec 10:00 call the bank'); v = await view(); ok('a date as HQ writes it', v.sum === 'Tomorrow, Wed 30 December 2026, 10:00. Once.' && v.foot === 'Enter saves', [v.sum, v.foot]); await key('Escape');
    v = await view(); ok('the list stands in groups by day', JSON.stringify(v.groups) === JSON.stringify(['TOMORROW, WED 30 DEC', 'THE NEXT 7 DAYS', 'LATER']) || v.groups.map((x) => x.toLowerCase()).join() === 'tomorrow, wed 30 dec,the next 7 days,later', v.groups);
    ok('nothing due: no numbers for it', v.badge === '' && v.n === '2', v);

    console.log('the Team Lead and the Assistant');
    let a = await tool('reminder_add', { text: 'Call the bank', date: '2026-12-30', time: '09:00' }); ok('the answer names the full date', /Wed 30 December 2026, 09:00\. Once\./.test(a) && /Now it is Tue 29 Dec 2026, 14:0/.test(a), a);
    a = await tool('reminder_list', {}, 'Assistant'); ok('the Assistant has the tools too', /Call the bank: Wed 30 Dec 2026, 09:00\. Once\. Set by the Team Lead/.test(a), a);
    a = await tool('reminder_add', { text: 'x' }, 'Bakery website - front page'); ok('a worker has not', /Error|Unknown/i.test(a) && !(await view()).rows.some((r) => / x /.test(r)), a);
    a = await tool('reminder_add', { text: 'x', date: '2026-12-01' }); ok('a passed date is refused with a reason', /has passed/.test(a), a);
    v = await view(); ok('the section says who set it', v.rows.some((r) => /Call the bank Once · set by the Team Lead/.test(r)), v.rows); await shot('list');

    console.log('changing');
    await click('#remView button.tx', 'send the hours'); v = await view(); ok('a click on one shows what can be done', v.rows.some((r) => /Change Skip 1 Jan Remove/.test(r)), v.rows); await shot('list-open');
    await click('#remView .rbtns button', 'Skip 1 Jan'); v = await view(); ok('skipped once: the next date shows, and it can be undone', v.rows.some((r) => /^Fri 8 Jan 16:00 send the hours.*Left out: Fri 1 Jan Undo/.test(r)), v.rows); await click('#remView .link', 'Undo'); v = await view(); ok('undone', v.rows.some((r) => /^Fri 1 Jan 16:00 send the hours/.test(r)), v.rows);
    await click('#remView .rbtns button', 'Change'); v = await view(); ok('Change opens the form with what it is', /First time: Fri 1 January 2027, 16:00\. Every Friday, until 30 June 2027/.test(v.sum), v.sum);
    await js(`const i = document.querySelector('#rem-time'); i.value = '15:30'; i.dispatchEvent(new Event('input')); return 1;`); await cmd({ type: 'live', tab: 'Bakery', live: 'working' }); await sleep(300); v = await view(); ok('an update from a session leaves the form as it is', v.form && /15:30/.test(v.sum), v.sum);
    await click('#remView .remform button', 'Save'); v = await view(); ok('saved', v.rows.some((r) => /^Fri 1 Jan 15:30 send the hours/.test(r)) && !v.form, v.rows);
    await click('#remView button.tx', 'look at the prices'); await click('#remView .rbtns button', 'Remove'); v = await view(); ok('removed, with Undo', v.rows.length === 5 && /Removed.*Undo/s.test(v.toast), v.toast); await click('#toast button, #toast a, #toast .act', 'Undo'); v = await view(); ok('brought back', v.rows.length === 6, v.rows.length);

    console.log('push messages');
    ok('off at first: nothing was sent', ntfy.requests.length === 0, ntfy.requests);
    await click('#remView .sw'); await sleep(1500); v = await view(); ok('switched on: the steps show', /Install the app "ntfy"/.test(v.phone) && /passes through ntfy\.sh/.test(v.phone), v.phone);
    const topic = ((v.phone || '').match(/hq-reminders-[-_A-Za-z0-9]{32}/) || [''])[0]; ok('the secret name shows only here', !!topic && !log().includes(topic) && !['state.json', 'reminders.json', 'reminder-push.json'].some((f) => fs.existsSync(path.join(dir, f)) && fs.readFileSync(path.join(dir, f), 'utf8').includes(topic)) && !(await js('return JSON.stringify(S);')).includes(topic));
    await click('#remView .rbtns button', 'Send a test'); await sleep(500); v = await view(); ok('the test message arrives', ntfy.rang.length === 1 && ntfy.rang[0].topic === topic && /should ring now/.test(v.phone), [ntfy.rang, v.phone]);
    await js(`document.querySelector('#remView .rphone').scrollIntoView(); return 1;`); if (SHOTS) { // pictures without the real name
      await js(`document.querySelector('#remView .steps code').textContent = 'hq-reminders-EXAMPLE'; return 1;`); await shot('phone-steps'); }
    for (let i = 0; i < 20 && ntfy.waiting.size < 5; i++) await sleep(700); // one message at a time, about one a second
    const waits = [...ntfy.waiting.values()].map((m) => m.title).sort(); ok('the next 70 hours are handed over, two at one minute as one', waits.join() === ['2 reminders, 09:00', 'Reminder, 08:30', 'Reminder, 08:30', 'Reminder, 08:30', 'Reminder, 10:00'].join(), waits);
    await click('#remView .rbtns button', 'Hide the steps');

    console.log('due');
    const rows0 = await js('return [...terms].map(([id, x]) => [id, x.term.cols, x.term.rows]);');
    await time('2026-12-30T09:00:05'); v = await view();
    const said = () => (log().match(/notification: .*/g) || []); ok('one Windows notification for everything that came due', said().length === 1, said());
    ok('the numbers count it', v.badge === '3' && v.n === '5', [v.badge, v.n]); ok('due ones stand on top', /^due now · 2/i.test(v.groups[0]) || /^due now/i.test(v.groups[0]), v.groups);
    ok('the phone rang for the same minute, once', ntfy.rang.filter((m) => m.title === '2 reminders, 09:00').length === 1, ntfy.rang.map((m) => m.title)); await js(`document.querySelector('#remView').scrollTop = 0; return 1;`); await shot('due');
    await js('focusTerm(S.activeTabId); return 1;'); await click('#todoBtn'); await sleep(300); v = await view(); ok('the drawer has them above the rest', v.drawer[0].toLowerCase() === 'reminders · 3' && v.drawer.some((x) => /send the report/.test(x)) && v.focus === 'drawer', v.drawer); await shot('due-drawer');
    await click('#todo .trow .go', 'Later'); v = await view(); ok('Later offers times', v.drawer.some((x) => /Remind me again: In 1 hour This evening Tomorrow 09:00 Choose…/.test(x)), v.drawer);
    await click('#todo .tlater button', 'In 1 hour'); v = await view(); ok('put off: out of the drawer and the numbers', v.badge === '2' && v.n === '4', [v.badge, v.n]);
    await click('#todo .trow input[type=checkbox]'); await sleep(200); v = await view(); ok('ticked: gone, with Undo; nobody is told', v.badge === '1' && /Done.*Undo/s.test(v.toast) && !/ticked by the manager/.test(log()), [v.badge, v.toast]);
    await key('Escape'); v = await view(); ok('Esc closes the drawer; no key reached a terminal', !v.keys.length && v.focus === 'terminal', [v.keys, v.focus]); ok('no terminal changed its size', JSON.stringify(rows0) === JSON.stringify(await js('return [...terms].map(([id, x]) => [id, x.term.cols, x.term.rows]);')));
    await time('2026-12-30T10:02'); ok('again after an hour, one more notification', said().length === 2, said());

    console.log('locked, asleep, closed');
    await cmd({ type: 'power', name: 'lock-screen' }); await time('2026-12-31T08:31'); v = await view(); ok('locked: on the list, not announced', said().length === 2 && +v.badge >= 2, [said(), v.badge]);
    await cmd({ type: 'power', name: 'unlock-screen' }); await sleep(2200); ok('announced after the unlock', said().length === 3, said());
    await cmd({ type: 'tool', name: 'reminder_add', args: { text: 'A long address ' + LONG, date: '2027-01-02', time: '08:00' } });
    await time('2027-01-04T07:00'); v = await view(); ok('missed ones: one line each that says how often, and one notification', said().length === 4 && /came due while Claude HQ was not running/.test(said()[3]) && v.groups.some((x) => /came due while claude hq was not running/i.test(x)) && v.rows.some((r) => /read the booking inbox.*Missed 2 times|read the booking inbox.*Missed: /.test(r)), [said(), v.rows]);
    ok('a long address widens nothing', v.wide <= 0, v.wide); await shot('missed'); await click('#todoBtn'); await sleep(300); v = await view(); ok('nor the drawer', v.dwide <= 0, v.dwide); await key('Escape');
    for (const w of [900, 660]) { await cmd({ type: 'size', width: w, height: 700 }); await sleep(700); await js(`showSection('reminders', true); return 1;`); await sleep(300); v = await view(); ok(`at ${w} px nothing sticks out`, v.wide <= 0, v.wide); if (w === 660) await shot('narrow'); } await cmd({ type: 'size', width: 1480, height: 900 }); await sleep(500);

    console.log('no network, a broken file');
    ntfy.mode = 'down'; await click('#remView button.tx', 'read the booking inbox'); await click('#remView .rbtns button', 'Change'); await js(`const i = document.querySelector('#rem-text'); i.value = 'read the orders'; i.dispatchEvent(new Event('input')); return 1;`); await key('Enter'); await sleep(4500); v = await view();
    ok('a text changed without internet: the section says that the old one may ring', v.warn.some((x) => /messages? waits? at ntfy\.sh as .* before your last change, so your phone may still ring with/.test(x)), v.warn); await shot('old-text');
    await click('#remView .rbtns button', 'Remove'); await sleep(4500); v = await view(); ok('a push that fails is one line, and the list goes on', v.warn.filter((x) => /was not sent: no connection/.test(x)).length === 1 && !v.rows.some((r) => /read the orders/.test(r)), v.warn); await shot('push-failed'); ntfy.mode = '';
    ok('no page error', !v.errs.length, v.errs); ok('nothing was typed into a session', !v.keys.length && !/typed|sendText/.test(log().split('\n').filter((l) => /remind/i.test(l)).join()), v.keys);
    const before = (await view()).rows.length;
    await run('dev-cmd.js', [...dd, 'stop']); fs.writeFileSync(path.join(dir, 'reminders.json'), '{"version":1,"items":[{"id":"M1","te');
    await run('dev-hidden.js', [...dd, '--claude-dir', path.join(dir, 'claude'), '--no-ci', '--env', 'HQ_DEV_NO_USAGE=1', '--env', 'HQ_DEV_NTFY=' + ntfy.url]); await sleep(1500); await cmd({ type: 'size', width: 1480, height: 900 }); await time('2027-01-04T07:05'); v = await view();
    ok('a broken file: the last good copy, and it is said', v.section === 'reminders' && v.rows.length === before && /last good copy/.test(v.warn[0] || ''), [v.rows.length, before, v.warn]); await shot('broken-file');
  } finally {
    if (!argv.includes('--keep')) { console.log((await run('dev-cmd.js', [...dd, 'stop'])).trim().split('\n').pop()); await ntfy.close(); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch {} }
  }
  console.log(`${passed} ok, ${failed} failed, ${Math.round((Date.now() - t0) / 1000)} s`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error('test:reminders: ' + e.message); process.exit(1); });
