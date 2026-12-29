# Working on Claude HQ

Rules for anyone changing this repo. Most old Playbook lessons for this folder are now scripts and tests, listed first.
Use them instead of doing the steps by hand. What can't be code is below them, grouped by topic.

## Scripts and checks (use these)

| Need | Use |
|---|---|
| Start a hidden dev instance | `npm run dev:hidden -- [--data <dir>] [--cheap-lead] [--env HQ_DEV_X=v]`: runs npm ci if packages are missing, checks electron.exe and node-pty, strips the Claude shell's variables, hidden only |
| Drive it | `npm run dev:cmd -- [--data <dir>] '<json>'`, `shot <file.png>` (two shots, keeps the second), `stop` (quits it, ends leftover claude.exe) |
| Install a build over the running HQ | `npm run dist`, then `npm run install:hq` from an HQ session (`--dry-run` first): refuses while others are busy, calls `announce_restart`, relaunches without Claude shell variables, checks grey text and auto-resume in hq.log |
| Text boxes wrap the manager's real text | `npm run test:ui`: copies of the real lessons.json and running.json, a 120-character unbroken URL, narrowest widths |
| The to-do drawer (focus, Esc, clicks outside, terminal size, remove, restart) | `npm run test:todo` (`-- --shots <dir>` for pictures): made-up data, trusted clicks and keys |
| The project list and a project's page (counts, Esc, held keys, pressed mouse, restart) | `npm run test:projects` (`-- --shots <dir>`), under a minute |
| Reminders: adding, due, later, missed, locked, push messages, a broken file | `npm run test:reminders` (`-- --shots <dir>`), about 2 minutes: its own clock, a stand-in for ntfy.sh |
| The top row and the Board's heading (what shortens at six window sizes, pop-ups, terminals still fit) | `npm run test:top` (`-- --shots <dir>`), about 4 minutes |
| The phone page the whole way (pairing, buttons, notes while typing, PC off, 360 and 390 px, light and dark) | `npm run test:phone` (`-- --shots <dir>`), about 2 minutes: hidden HQ, real `server.py`, headless browser |
| A worker's tab: strip, bar, keyboard, narrow windows | `npm run test:lock` (`-- --shots <dir>`; `-- --no-lock` must fail), about 1 minute. What reaches a worker: `test/type-lock.test.js` (`HQ_TEST_NO_LOCK=1` must fail) |
| Sessions that do not come up, and waking many during an update of Claude Code | `npm run test:start`, about 1 minute: hidden HQ, a stand-in for claude.exe (`test/helpers/fake-claude.cs`), no model |
| Unit tests and repo rules | `npm test`: also checks CSS scoping, `overflow-wrap` on text boxes, secrets deleted from the environment, no stray control characters or mixed line endings |
| Read a Claude terminal / drive its input box | `test/helpers/pty-screen.js` (`screenOf`, `createDriver`) |
| Capture Claude's real cursor walk | `node scripts/capture-walk.js "<text>" --out test/fixtures/x.json`, then `test/helpers/fake-claude.js` |
| Tests that put data on the clipboard | `test/helpers/clipboard.js` `withSavedClipboard(fn)` (saves and restores text, HTML, RTF, image and files) |

## Repo facts

- **Line endings:** the working copy is CRLF (`core.autocrlf=true`, the index is LF). A script that edits files must
  match on text with CRLF turned into LF and write CRLF back, or use the Edit tool. `npm test` fails on mixed endings.
- **Electron 45:** check an API in `node_modules/electron/electron.d.ts` before calling it. Its clipboard is async and
  has no `readImage`.
- **CSS:** scope new rules under their component's id (`#actbar .act`), and grep `src/renderer` for a class name before
  reusing a short one. `test/fixtures/css-unscoped.json` lists old unscoped selectors; never add to it.
- **Text boxes** (board cards, needs box, Playbook and Running rows, Keys) get `overflow-wrap: anywhere`. Add new ones to
  `WRAPPING` in `test/repo-rules.test.js` and check them with `npm run test:ui`.
- **Secrets in the environment:** HQ's main process passes its whole environment to every tab and `keys_run` command
  (startPty copies `process.env`). Read a secret once at startup and `delete process.env.NAME`; the tests enforce it.
- **Rules that shorten or fold text:** check them against copies of the real data files (`lessons.json`,
  `running.json` in `%APPDATA%\Claude HQ`), never made-up samples. Never copy `state.json`: it would resume the
  manager's sessions.

## Hidden dev instance (HQ_DEV)

- **Hidden only:** never `HQ_DEV_SHOW`, UI Automation, SendKeys, real clicks or focus changes. List any test that needs
  the visible window or real input for the manager.
- **Restart, don't reload, after a CSS change** (`dev:cmd stop`, then `dev:hidden`).
- **Clicking by position:** get coordinates from `getBoundingClientRect` in a `js` command. Screenshots are about 1.5
  times CSS pixels.
- **Painting:** don't time it with `requestAnimationFrame` in a hidden window (it rarely fires). Log when the DOM changed
  instead. It draws about once a second: mouse moves, `ResizeObserver` and the terminals' refit come that late (1.5 s after a
  board resize, in old versions too), so wait for the result, never a fixed time (`SETTLE` in scripts/top-check.js).
  `dev:cmd shot` already keeps the second of two shots.
- **Page code in a script's template string** (`js(`...`)`) loses single backslashes (`\s` arrives as `s`): double them.
- **Commands:** `dev:cmd` checks the JSON and waits for HQ's `dev <type>` line in hq.log. Write paths with forward
  slashes: a backslash path is bad JSON and HQ drops it silently.
- **Testing hq tools:** use `{"type":"tool","name":...,"tab":...}` and `{"type":"reopen"}`. Put test workers in a
  trusted folder on Sonnet, low effort (`--cheap-lead` does that for the Team Lead). Take results from the transcripts,
  not the screen.
- **Conversations in a dev instance:** `dev:hidden -- --claude-dir <dir>` reads `<dir>/projects` (copies or made-up
  .jsonl files) instead of `~/.claude`; give those tabs a folder that does not exist, so no claude starts. Tab ids in a
  made-up state.json must be hex: HQ's server takes no others, and the session then stays "starting".
- **Knobs** (README "Dev"): `--env HQ_DEV_IDLE=0`, `HQ_DEV_RESUME_DELAY`, `HQ_DEV_RESUME_WAIT`, `HQ_DEV_IDLE_NOTE`, `HQ_DEV_RC_GRACE` (seconds a finished worker stays in the Claude app), and the dev commands
  `idle`, `focus`, `power`, `size`.

## Testing session states and timing

- **An action that waits for a hook-reported state** (idle, done): test live that the state is also reached after an Esc
  interrupt and after a denied prompt, not only after a normal turn.
- **An on/off switch for something in a session:** test turning it off while the session is busy, while it is closed,
  and across an app restart. A resumed Claude session can bring the old state back by itself.
- **A feature that waits on the manager or on timing** (not typing, the moment a session starts):
  - First add a dev-only knob: an `HQ_DEV_*` variable that sets it from the start, plus a dev command that changes it.
    Don't race timers.
  - Test with the PC in use the whole time, as it is while the manager works.
  - Block only on activity that could really clash (keys into that one tab), never on the whole PC being idle.
  - Give up after tens of minutes, not seconds, and show that it gave up.
- **Does a session still have something running?** Claude Code's Stop hook says it: `background_tasks` and `session_crons`. One
  that ends starts a new turn with a new Stop. No Stop comes after an Esc. `src/idle-note.js` uses it; don't guess from the
  transcript or the process tree.
- **A real permission prompt in a test session:** start it with `--permission-mode default` and ask for a Write outside
  its folder. The manager's settings run auto mode, and `echo` needs no approval even in default mode.
- **Telling a UI Automation click from a real one:** don't use event fields. Chromium delivers a Toggle/Invoke as a
  trusted mouse click (pointerdown, pointerType mouse, detail 1, at the element's centre). Use the system idle time
  (`powerMonitor.getSystemIdleTime`).
- **Leftover child processes:** before claiming a fix stops them, run the same check without the fix and keep the parent
  alive while counting. The Bash tool can kill children by itself, which makes "nothing left running" meaningless.
  `dev:cmd stop` lists claude.exe processes by the dev data folder in their command line.

## Claude Code's terminal

- Everything HQ types into a session goes through `sendText` (main.js, src/typing.js): it waits for an empty input box and
  keeps the manager's draft. Never write a message to a pty directly. `test/draft.test.js` and `test/remotes.test.js` have
  fake Claudes on a real headless screen.
- The one other way in: `send_to_session` messages to a busy session travel in HQ's answer to its `PostToolBatch` hook
  (src/step-delivery.js). That answer holds `additionalContext` and `systemMessage` only, never a decision, and only
  `send_to_session` may mark a message `{ lead: true }`; tests enforce both. Hooks also fire in helper agents
  (`agent_id` in the event): never answer those. Claude Code cuts hook text at 10,000 characters.
- A message of the Team Lead never looks like the manager's own words: `FROM` (src/step-delivery.js) is the first line of each typed
  one, and the hook text says it is no approval. Claude Code stores whatever HQ types as typed by a person, so that line is the
  only difference. Approvals go with `when_idle` (typed): Claude Code's auto-mode check seems not to count hook text as consent.
  Don't change either to get past that check; that is the manager's decision.
- A handed message counts as delivered only when the transcript has the `hook_additional_context` attachment and an
  assistant entry after it. After a Claude Code update check that with one message to a busy worker in a dev instance:
  hq.log must say `steps: … is in the conversation`.
- What a card asks and the note to the Team Lead are held while messages wait (src/note-hold.js). Show a card to the
  manager through `cardView` (main.js), never `state.board` directly. Test such timing with
  `test/helpers/fake-worker.js` (real modules, a clock the test moves).
- Claude Code's npm update leaves claude.exe missing, then a text file, for some seconds. Whatever starts it must look with
  `notStartable` (src/claude-bin.js) first. A process with number 0 at its exit never began: that says nothing about the
  conversation. A session is up only after `startWatch.up` (SessionStart or its first hq call); give up nothing (its task) before.
- HQ ends a session that does not come up only while its screen is empty: any text may be a question, in words HQ does not know.
- Windows notifications: the manager wants few. Which session causes one is decided in src/notices.js only; a worker's news never does,
  a question only the manager can answer does once. A dev instance writes them into hq.log (`notification:`).
- A key in a tab that is not up yet is no answer to a permission prompt: never set `r.ready` there (managerKeys).
- HQ shows waiting prompts (src/prompt-watch.js) and never answers one: no code may send a key to a permission, trust or
  question prompt, pre-accept it, or change permission settings. `test/fixtures/prompt-screens.json` has real prompt
  screens; take new ones with `dev:cmd '{"type":"screen","tab":...}'` after a Claude Code update.
- Claude Code rewords its menus between versions ("Enter to select" became "enter to select"): match them ignoring case,
  and after a Claude Code update try both Remote switches off and on in a dev instance.
- Never regex raw pty bytes. Replay them through `@xterm/headless` (`screenOf`). Claude redraws only the characters
  that changed, draws spaces as cursor-right moves (`ESC[1C`), draws the prompt as `>` or `❯`, writes the session name
  into the input box's rule, and reuses `[Image #N]` numbers after a resume.
- To drive the input box with keys, send each step as ONE pty write that visibly moves the cursor (Home = start of the
  visual row). Read the screen once after Claude's redraw plus 15 ms of quiet (`createDriver().step`). Claude redraws
  once per write and draws nothing when nothing changed, and a read mid-redraw can show the cursor elsewhere.
- Before code that moves the cursor or maps screen columns to it, capture the real cursor walk (wraps, multi-line, wide
  and accented letters) with `scripts/capture-walk.js` and use it as the fake Claude. After an emoji, don't trust
  columns: xterm (Unicode 6 widths) draws most emoji one cell wide while Claude Code counts two, so the rest of that
  row is off by one. Check the box for emoji.
- Claude's tabs use the terminal's alternate screen and keep no scrollback, only the rows on screen. Before building on a
  terminal's history, read xterm's `buffer.active.type` and `buffer.active.length` on a live session. To show older text,
  read the transcript (src/search-read.js says which entries are messages), not the terminal.

## The lock on a worker's tab

- `managerInput` (main.js) is the one way for the manager's keys, pastes and drops into a session, and `src/type-lock.js` decides
  there. The page never does: a new way to put something into a terminal goes through `hq.input`, never around it.
- What HQ types itself never passes the lock, and kept keys never set `r.lastManagerInput`: nothing reached that session.
- A question is what `questionOn` can read (no input box, and answers to choose from). Anything unclear stays locked. Claude draws
  nothing for a letter a question has no use for: that is how words are told from an answer. After a Claude Code update try
  words plus Enter, and a real answer, on a permission prompt, a choice with its text field, a plan and the trust question.
- Read `screen.snap()` for a key only after `settle()` when `busyParsing()`: a settle per key takes about 15 ms and typing lags.
- The strip is always there on a worker's tab and the bar lies over the terminal, so no terminal changes its size.
- The page's boot can run before the scripts after app.js have loaded: what the first render needs is loaded before it.

## Long tool calls, and what a session knows of the Playbook

- Claude Code (2.1.355) gives up on an HTTP tool call after 60 s unless the server has a `timeout` in mcp.json (`CALL_LIMIT_MS`,
  main.js), moves a call to the background after 2 minutes and brings the result when it ends. Tried live with 4, 6 and 9.5 minutes and
  from a helper agent (22 Dec 2026). After a Claude Code update try one call of 3 minutes.
- A command goes through `runs.begin` (src/key-runs.js) before anything is awaited, or two calls at one moment both start it.
  Its output is kept only after the values are hidden, and only in memory: `key-runs.json` never holds output.
- An answer counts as seen or told only through `call.onSent` (src/hq-call.js), never when it is returned: the call may be cut off.
- Lines in main.js or app.js that only connect tested modules: run them in test/connections.test.js (`partOf`), and see the
  test fail once with the line removed.
- What is in a system prompt in full is on the tab (`lessonsHad`, src/lesson-memory.js) and `lessons_read` leaves it out. When it is
  not sure what a conversation holds, everything is given: keep it that way.

## Session names

- Never give a session others write to with SendMessage a spelling of `main`, `team-lead`, `user` or `system`: Claude Code
  reserves them "in any spelling", so "Team Lead" was never reached. The lead's Claude session is `HQ Lead` (`HQ Dev Lead`
  in a dev instance; src/roles.js), passed on resume too; the tab still says "Team Lead". A dev instance's sessions share
  Claude Code's session list with the installed HQ's, and two of one name are not delivered to.
- A resumed conversation keeps the system prompt it began with (seen with a test worker, 2.1.346): a new line in
  src/prompts.js reaches new conversations only. Tell sessions that are already running with send_to_session.

## Remote Control on the workers

- Claude Code (2.1.351) has no supported way to connect a session that already sits at a prompt: the documented ways are the
  launch flag, typing `/remote-control`, and the setting `remoteControlAtStartup`, which is read at the start only (tried live).
  Its internal session socket has an undocumented message for it; don't use that. So a worker is connected before a prompt can
  come up (src/worker-remote.js).
- A worker's controller never starts its tab (`startTab` is empty) and only types when idle; keep both. What it owes is
  `tab.rcUp` ("its Claude may be connected"), set before the Enter and cleared only when Claude confirms the disconnect.
- What comes before a prompt (measured live, 2.1.351): a turn that starts by itself (background command done, message from
  another session, also over Remote Control) sends UserPromptSubmit about 2 s before; a background agent's prompt in a session
  at rest only PermissionRequest, about 14 ms before, and that answer is not waited for. PreToolUse comes before both, and
  Claude Code waits for its answer. `src/step-gate.js` builds on that: never answer PreToolUse while `r.rcTyping`, never with
  anything but `{}`, and every key of src/remote.js goes through `key()`. Check again after a Claude Code update: start with
  `--env HQ_DEV_TRACE=1`, ask for a background agent that runs `sleep 12` and then writes a file outside its folder, and read
  `trace.jsonl` in the data folder (every key, every hook and all output with its time).
- A prompt answered in the Claude app sends no key through HQ, and a *No* no hook: `answeredElsewhere` (src/prompt-watch.js).
- Live check after a Claude Code update: a worker in a trusted folder whose `.claude/settings.json` sets `defaultMode: default`,
  a Write outside its folder, then `rcscreen` and `screen` with `"tab"`. The dev Team Lead closes finished workers it spawned:
  use `{"type":"new"}` for a worker that should stay.

## The phone page

- `ACTIONS` in src/phone-actions.js is the whole list of what a phone can do. Never add prompts, messages to sessions, Keys,
  files, or opening and closing sessions. Every check is there, never only in `phone-view/`: the server is not trusted to decide.
- Deciding a lesson and ticking a to-do go through `twice` in `phone-view/app.js` (a second tap on the same item, as it reads
  now): the page redraws by itself under the finger. A new button that decides something needs it too.
- What counts for a decision belongs in `lessonRev` / `todoRev` (src/phone-data.js): everything the manager should have seen.
- Whatever somebody outside can cause a log line with goes through `capped` (src/phone-actions.js).
- An action runs the function of the same button on the PC, with `'phone'` as its last argument for the record. No second copy.
- The snapshot (`phoneSnapshot`, src/phone-data.js) lies on the server's disk and needs no pairing: never a note, a prompt's text
  or a Keys name in it. Notes go out one at a time as answers marked `private`.
- A text added to a note goes through the window (`phoneAppend`, renderer/notes.js), never `notes.setText` in main: the
  editor can be some letters ahead and would write over it.
- HQ and the server are updated at different times: a new field needs a page that does without it, and the other way round.
- A refused request on the server goes through `refuse()`: closing with unread bytes, or without `Connection: close`, loses the
  answer or the browser's next request.
- The phone browser may open the page over http: no `crypto.randomUUID`, no clipboard.

## The top row (#topbar)

- General controls go there, never into `#tabbar`: that row belongs to the tabs. Search, usage, Remote and To do are one group at the
  right end, To do last (the manager scans them together); the room left of it stays empty. The search field is 460 px at
  most and shrinks first. The To do button never gets shorter. `--toph` is its height; anything
  `position: fixed` that must not cover it starts at `var(--toph)`.
- Apart from the search field, its parts never shrink, and none cuts its text. When one can change its width, call `fitTopbar()` after changing it, and give a new
  part a shorter form as a step in src/renderer/topbar.js. Measure there; no pixel widths.
- The names on the tabs: `tabFloors` (app.js) gives each tab its least width, measured, so a new mark on a tab takes nothing
  from the name. Check with long names: `npm run test:top -- --names` (1 minute).
- Keep a switch's elements and change only their text: an element replaced between mouse down and up loses the click.

## What opens over the page (the to-do drawer, the search)

- The drawer and its click-catcher (`#todoBack`) start at `var(--toph)`: the top row stays usable while it is open. A new
  control or pop-up in that row must work with the drawer open (check it in scripts/top-check.js).
- It lies outside `#app`'s grid, so no terminal changes size. Never give it room in `#terms`: every resize redraws Claude.
- Focus: take `rememberFocus()` before opening and call it on closing. Esc is caught on `window` in the capture phase and acts
  on keyup. App shortcuts go through `shortcutFor(e)` (app.js): the drawer closes first, then the shortcut acts. A new
  shortcut belongs there, or a held key and an open drawer disagree.
- What a terminal would send to Claude can be read without a Claude: `terms.get(id).term.onData` in a `js` command.
- Hiding something a card asks: do it in `cardView` (main.js) only, or the drawer, badges and phone view disagree.
- `todos.json` must stay readable by the version before: there only `doneAt` decides what is open.

## Ready for review, GitHub and the plan limit

- A card in "Ready for review" is a request: no code may merge, deploy, press or type anything because of it, and there is no button for a yes.
- It is stored as `needs_input` with a fixed text plus `card.ready` (src/ready.js), so a version before 0.24.0 shows it. Ask `ready.isReady(card)`,
  never `card.ready` alone, in main; the page and the phone get the card through `ready.view`.
- `src/github.js` runs `gh` with reading commands only (a test checks it), no shell, addresses only through `parsePr`.
- A card settles by itself only through a pull request that ended after the card asked (`card.ready.open`, `LATER_MS`), and that never ticks the manager's note:
  the merge may be only a part of what the yes starts.
- The plan limit: a session that says "continue automatically" (`tab.limit.auto`) gets HQ's messages during the wait, one that does not say so gets them after the
  reset. This rests on what Claude Code 2.1.358 does (src/plan-limit.js, top). After a Claude Code update check with a made-up account and a stand-in server
  (`ANTHROPIC_BASE_URL`) that a limit still sends `StopFailure` (`rate_limit`), writes `quotaLimits.resetsAt` and says "continue automatically", and that a
  message typed in the wait is refused, leaves the wait on, and is in the request that comes right after the reset.
- Data files with `items` are read with `loadItems` (src/fsutil.js): one bad entry must never stop HQ.

## The project pages

- What a page shows is worked out once, in main (src/project-view.js, no Electron in it), from `cardView` and the lists there are; the window and the phone only draw it.
  A new part of a page belongs there. `forPhone` picks each field by name: never key names, file names, folder paths or tab ids.
- Decisions (src/decisions.js): the answer to a question is what a session wrote (`manager_answer`). Show it as the session's words everywhere; "You" only for the manager's
  own clicks (`ticked`, `removed`). Nothing may act on a decision: it is a note, not an approval.
- Which folders belong together: src/projects.js. Reading the disk or git happens there in the background, never while the page is drawn (`publicState` runs many times a minute).
  GitHub and the documents are read only while a page is open (`project:look`, src/renderer/projects.js).
- What cannot be put with a project goes under "No project": never drop it, a question would be lost.
- The page (`#proj`) lies over the terminals inside `#terms` and changes no size. `focusTerm` closes it. It is not redrawn while the mouse is pressed on it.
- Its buttons are the ones that exist elsewhere (open a tab, tick a to-do). No answering, approving or merging from here.

## Reminders

- A reminder is only a message to the manager. The block between `// ---- reminders` and `// ---- end of reminders` in main.js, and the
  three modules, never type into a session, tell one, start or approve anything; `test/reminders.test.js` reads the code for that.
- All date sums are in src/reminder-dates.js, with local day and time as text (`2026-12-30`, `09:00`), never added milliseconds: a day is not
  always 24 hours. The window, the tools and the push use the same file.
- Push: tests and dev instances send only to `test/helpers/fake-ntfy.js`; `serverFor` (src/reminder-push.js) refuses every other address there.
  The topic is a secret: never in a log line, `publicState`, the phone snapshot or a tool's answer. It goes to the window only through `remind:do`.
- A form in which HQ writes a day, a time or a repeat must be read back by `parseLine`: "every form in which HQ writes" in
  `test/reminder-dates.test.js` takes each one. A new form goes into that test. What HQ is not sure of gets a `note` and a `field`, never a guess.
- `st.sent` (src/reminder-push.js) keeps every message that may be the one that rings. Compare it with `wrong()`; a message is only told or
  replaced for certain after ntfy's own answer.
- What ntfy holds must be taken back when a reminder changes: every change goes through `remindDo` or `remindTool`, which wake the push. A new way to
  change a reminder has to do so too.

## Search

- All reading is in the worker thread (src/search-worker.js); main only passes the list of conversations. Never read whole
  transcripts on the main thread.
- A result must never start or type into a session by itself: activating a paused or stopped tab starts Claude
  (pty:ensure), so only a running tab is activated (`running()` in src/renderer/search.js).
- A handler that moves the focus to a terminal acts on keyup: a held Enter or Escape would go on into Claude.
- A list that drops a conversation (closed, cleared, capped) calls `rememberPast`, or the search loses it.

## Clipboard

- Tests that put data on the clipboard: wrap them in `withSavedClipboard`. The manager's clipboard may hold an image or
  files.
- Test clipboard-image paste with an image the source app produces on request (WinRT `Clipboard.SetContent` with a
  bitmap, as the Snipping Tool does), never a ready-made one, in the place the manager actually pastes.
- A fix that can't be tried with the manager's real action ships with a timing line in hq.log, so the first real use
  proves it.

## Reading Claude Code transcripts

- To check a setting (advisor, model, tools), read the transcript's own fields: `advisorModel` on assistant entries
  (null = off) and `message.model`. Never trust the model's answer or the settings file.
- Token use:
  - Filter entries by their timestamp, not the file date.
  - For spend, also add `usage.iterations` entries of type `advisor_message`.
  - For context size, use the last `usage.iterations` entry of type `message` when iterations exist (the top-level
    usage sums every pass of an advisor step).

## Installing and restarting HQ

- An install restarts HQ and every tab comes back paused. `npm run install:hq` lists busy sessions, and idle ones whose
  card still says working (waiting on a cloud or on-chain run). Wait for them, or name them in your report.
  `announce_restart` makes HQ tell the Team Lead after the restart.
- After `npm run install:hq` returns, end your turn at once and run nothing else, even if a new message arrives: HQ
  closes your session about 30 s later and cuts off whatever runs. Check the install log once you are resumed.
- The window's X only hides HQ (src/closing.js). To end HQ from a script, start `"Claude HQ.exe" --quit` (clean quit, no
  question, 0.13.0 and later), as install-hq.ps1 does; closing its window does not end it.
- HQ ends a terminal only through `killPty` (main.js, src/tree-end.js): it ends Claude and every process that session started.
  Never call a pty's `kill()` directly: it kills Claude in the middle of its last save (`.claude.json.tmp.*` stays behind;
  `closeTerminal` only closes the terminal), and Claude then can't end its plugin servers, and firebase-tools' stays and grows by a
  gigabyte a minute. Whether one stays depends on timing, so check with `test/tree-end.test.js` and several real quits.
- A quit saves first, then waits for that. Without the wait Windows gives every program in a console 5 s, one after the
  other, and HQ's process hangs that long.
- When HQ or another program is slow to quit, log the time of each quit step and when each child process really ends before
  changing code: the delay can sit in Windows after the program's own last step.
- Deciding which process belongs to whom: a parent number is not enough, Windows reuses them within minutes (a test here
  took another session's browsers for its own). Compare start times, and hold a handle before ending one.
- A relaunch from a Claude Code shell must not inherit its variables (NO_COLOR, CLAUDECODE, CLAUDE_CODE_ENTRYPOINT and
  similar). After the restart, check that tabs draw grey text: the `colours:` line in hq.log (install:hq reports it).

## Rules from past work

- Code that types into or erases from a session's input box is tested on a real hidden Claude with an unsent draft whose
  cursor is in the middle, and with one that wraps onto a second row.
- To get data that Claude Code shows in a slash command (usage, context, cost):
  - search the installed claude.exe for its SDK control requests;
  - send one to a short-lived `claude -p` over stream-json;
  - only then reach for its endpoint or credentials.
