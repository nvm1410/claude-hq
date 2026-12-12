// npm run test:ui -- [--keep]
// Text boxes wrap the manager's real text: starts a hidden HQ_DEV instance (scripts/dev-hidden.js) on a fresh data
// folder holding COPIES of the installed app's lessons.json and running.json (never state.json: it would resume the
// manager's sessions; the tabs here point at a missing folder, so no claude starts), adds a 120-character URL to a
// lesson, a Running piece and board cards through HQ's own tools, sets the narrowest panel and board widths, unfolds
// every Playbook lesson and Running piece, and fails if any text sticks out of its panel. Screenshots go to the data
// folder (two shots, the second kept). The search box and its read-only conversation are checked too, with a made-up
// conversation and note, at the window's smallest size. --keep leaves the instance running.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const D = require('./dev-lib');

const node = process.execPath;
const run = (script, args) => execFileSync(node, [path.join(__dirname, script), ...args], { encoding: 'utf8', env: D.cleanEnv() });
const URL120 = 'https://example.com/' + 'abcdefghij'.repeat(10); // 120 characters with no break opportunity (no hyphen, slash or dot after the host)

async function main() {
  const keep = process.argv.includes('--keep');
  const dir = path.join(os.tmpdir(), 'hq-ui-check-' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  const real = path.join(process.env.APPDATA || '', 'Claude HQ');
  for (const f of ['lessons.json', 'running.json']) if (fs.existsSync(path.join(real, f))) fs.copyFileSync(path.join(real, f), path.join(dir, f));
  const nowhere = path.join(dir, 'no-such-folder').replace(/\\/g, '/');
  const card = (h) => ({ status: 'working', headline: h, summary: 'Summary ' + URL120, needs: 'Needs ' + URL120, next: 'Next ' + URL120, progress: 40, updatedAt: Date.now(), history: [] });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    roots: [nowhere], expanded: [], selected: nowhere, activeTabId: 'uiwork01',
    tabs: [{ id: 'uilead01', name: 'Team Lead', cwd: nowhere, role: 'lead', sessionId: '00000000-0000-4000-8000-000000000001' },
      { id: 'uiwork01', name: 'Worker ' + 'w'.repeat(40), cwd: nowhere, sessionId: '00000000-0000-4000-8000-000000000002' }],
    board: { uilead01: card('Lead ' + URL120), uiwork01: card('Worker ' + URL120) },
  }));
  const line = (o) => JSON.stringify({ uuid: 'u' + Math.random(), timestamp: new Date().toISOString(), ...o });
  const talk = path.join(dir, 'claude', 'projects', 'made-up');
  fs.mkdirSync(talk, { recursive: true }); fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(talk, '00000000-0000-4000-8000-000000000002.jsonl'), [
    line({ type: 'user', message: { role: 'user', content: 'needle ' + 'n'.repeat(300) } }),
    line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'needle ' + URL120 + ' ' + 'z'.repeat(300) }] } })].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'notes', 'N' + 'o'.repeat(70) + '.md'), 'needle ' + URL120 + URL120 + '\n');
  const dd = ['--data', dir.replace(/\\/g, '/')];
  console.log(run('dev-hidden.js', [...dd, '--claude-dir', path.join(dir, 'claude'), '--no-ci']).trim().split('\n')[0]);
  try {
    const cmd = (j) => run('dev-cmd.js', [...dd, JSON.stringify(j)]);
    cmd({ type: 'tool', name: 'running_upsert', args: { name: 'Piece ' + URL120, kind: 'service', status: 'running', where: URL120, notes: URL120, schedule: URL120 } });
    const prop = cmd({ type: 'tool', name: 'propose_lesson', tab: 'uiwork01', args: { title: 'T' + 'x'.repeat(119), lesson: 'Lesson ' + URL120, why: 'Why ' + URL120, scope: 'all' } });
    const id = (/(L[0-9a-f]{6})/.exec(prop) || [])[1];
    if (id) cmd({ type: 'tool', name: 'lessons_decide', args: { id, decision: 'approve' } });
    cmd({ type: 'tool', name: 'propose_lesson', tab: 'uiwork01', args: { title: 'Pending ' + 'p'.repeat(100), lesson: 'Pending ' + URL120, why: URL120, scope: 'project', folder: nowhere } });
    const check = (sec) => JSON.parse(cmd({ type: 'js', code: `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      document.querySelector('#actbar .act[data-sec="${sec}"]').click(); await wait(300);
      LAY.widths['${sec}'] = SEC_MIN['${sec}']; LAY.board = 240; applyLayout(); await wait(300);
      const view = '${sec}' === 'playbook' ? '#pbView' : '#panel';
      for (let i = 0; i < 400; i++) {
        const h = [...document.querySelectorAll(view + ' .folded > .lhead, ' + view + ' .folded > .rhead')][0];
        if (!h) break; h.click(); await wait(20);
      }
      // board cards too: folded ones cut their lines short with an ellipsis on purpose; open ones must wrap
      for (const t of S.tabs) openCards.add(t.id);
      renderBoard();
      await wait(300);
      const out = [];
      for (const box of ['#panel', '#board']) {
        const b = document.querySelector(box); if (!b) continue;
        const r = b.getBoundingClientRect();
        if (b.scrollWidth > b.clientWidth + 1) out.push(box + ' scrolls sideways: ' + b.scrollWidth + ' > ' + b.clientWidth);
        for (const e of b.querySelectorAll('*')) {
          // a block whose content is wider than itself: unbroken text that does not wrap (whether it shows past the
          // edge or is cut off by a parent). One-line rows that end in an ellipsis on purpose are skipped.
          const cs = getComputedStyle(e);
          if (cs.display === 'inline' || !e.clientWidth) continue;
          if (cs.textOverflow === 'ellipsis' || e.closest('.one')) continue;
          if (/^(auto|scroll)$/.test(cs.overflowX)) continue; // scrolls on purpose (a code box)
          if (e.scrollWidth > e.clientWidth + 1) out.push(box + ' ' + e.tagName.toLowerCase() + '.' + [...e.classList].join('.') + ' content ' + (e.scrollWidth - e.clientWidth) + 'px wider than the box: ' + (e.textContent || '').slice(0, 50));
        }
      }
      return JSON.stringify({ panel: Math.round(document.querySelector('#panel').getBoundingClientRect().width), board: Math.round(document.querySelector('#board').getBoundingClientRect().width),
        open: document.querySelectorAll(view + ' .open').length, cards: document.querySelectorAll('#cards .card.open').length, problems: [...new Set(out)].slice(0, 30) });
    })()` }));
    cmd({ type: 'size', width: 1280, height: 860 });
    let fail = 0;
    for (const sec of ['playbook', 'running']) {
      const r = JSON.parse(check(sec));
      const shot = path.join(dir, `ui-${sec}.png`);
      run('dev-cmd.js', [...dd, 'shot', shot.replace(/\\/g, '/')]);
      console.log(`${sec}: panel ${r.panel}px, board ${r.board}px, ${r.open} rows and ${r.cards} cards unfolded, screenshot ${shot}`);
      for (const p of r.problems) { console.log('  OVERFLOW ' + p); fail++; }
    }
    // the search: results, a query of one long word, the read-only conversation
    for (const [w, hgt] of [[640, 420], [1280, 860]]) {
      cmd({ type: 'size', width: w, height: hgt });
      const r = JSON.parse(JSON.parse(cmd({ type: 'js', code: `(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms)), out = [];
        const inp = document.querySelector('#search input');
        const ask = async (q) => { Search.open(); inp.value = q; inp.dispatchEvent(new Event('input')); await wait(900); };
        const check = (box) => {
          const b = document.querySelector(box), r = b.getBoundingClientRect();
          if (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1) out.push(box + ' leaves the window');
          for (const e of b.querySelectorAll('*')) {
            const cs = getComputedStyle(e), p = e.getBoundingClientRect();
            if (!p.width || cs.textOverflow === 'ellipsis') continue;
            if (p.right > r.right + 1 || p.left < r.left - 1) out.push(box + ' ' + e.tagName.toLowerCase() + '.' + e.className + ' sticks out');
            if (cs.display !== 'inline' && e.clientWidth && e.tagName !== 'INPUT' && e.scrollWidth > e.clientWidth + 1) out.push(box + ' ' + e.tagName.toLowerCase() + '.' + e.className + ' content wider than its box');
          }
        };
        await wait(300);
        check('#searchBar');
        await ask('q'.repeat(300)); check('#search');
        await ask('needle'); check('#search');
        const n = document.querySelectorAll('#search .sres').length;
        for (const e of [...document.querySelectorAll('#search .sres')]) if (!e.querySelector('.skind')) { e.click(); break; }
        await wait(700);
        const shown = !document.querySelector('#convo').classList.contains('hidden');
        check('#convo');
        return JSON.stringify({ n, shown, problems: [...new Set(out)].slice(0, 30) });
      })()` })));
      const shot = path.join(dir, `ui-search-${w}.png`);
      run('dev-cmd.js', [...dd, 'shot', shot.replace(/\\/g, '/')]);
      console.log(`search at ${w}x${hgt}: ${r.n} results, conversation ${r.shown ? 'shown' : 'NOT SHOWN'}, screenshot ${shot}`);
      if (r.n !== 3 || !r.shown) { console.log('  expected 3 results and the conversation'); fail++; }
      for (const p of r.problems) { console.log('  OVERFLOW ' + p); fail++; }
      cmd({ type: 'js', code: "Search.toTerminal()" });
    }
    if (fail) throw new Error(fail + ' element(s) stick out of their panel');
    console.log('ui-check: ok, nothing sticks out');
  } finally {
    if (!keep) console.log(run('dev-cmd.js', [...dd, 'stop']).trim());
  }
}
main().catch((e) => { console.error('ui-check: ' + e.message); process.exit(1); });
