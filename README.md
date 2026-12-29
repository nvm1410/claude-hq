# Claude HQ

A desktop home for a team of Claude Code sessions, laid out like VS Code: an **activity bar** of icons on the far
left (Projects, Folders, Notes, Playbook, Running, Keys), **one side panel** showing the section you picked, the **Claude sessions**
as tabs (real terminals, like VS Code's) and the manager's **Board**. At most three parts are on screen:
side panel | Claude sessions | Board. Every session is the real `claude`
CLI on this PC, so it runs on your Claude subscription (no API key: `ANTHROPIC_API_KEY` is stripped from the
sessions' environment).

## Install / run

Installed copy: Start menu or desktop → **Claude HQ** (installed per-user in `%LOCALAPPDATA%\Programs\Claude HQ`,
uninstall from Windows Settings → Apps).

Build a new installer after changing the code, then run it (it upgrades in place, your tabs and board are kept):

```
cd D:\Code\claude-hq
npm run dist         -> dist\Claude-HQ-Setup-<version>.exe
```

Run from source while developing: `npm start` (or double-click `Claude HQ.cmd`). The icon is `build/icon.svg`;
`npm run icon` re-renders `build/icon.png` (copy it to `src/icon.png` for the window icon). The installer is
not code-signed, so Windows SmartScreen may warn the first time you run it ("More info" → "Run anyway").

**Auto-resume after a restart HQ started itself (since 0.12.1).** Installing a build or relaunching HQ brings every
tab back paused. A session that is about to restart HQ (running the installer, or a relaunch script) first calls the
hq tool `announce_restart` (`reason` install with the `version` being installed, or relaunch). HQ writes a one-time
marker (`restart-pending.json` in its data folder) and keeps its list of busy workers current until it stops: busy =
working, starting or at a prompt, or a card that says working or blocked. When HQ comes back, it reads and deletes the
marker, and acts only if the marker is fresh (10 minutes for an install, 3 for a relaunch) and the version now running
is the one it named. A crash, a manual start, a failed install or an old marker types nothing. HQ then starts the
Team Lead and types one note into it, and into no worker: *"[Claude HQ, automatic] HQ restarted after installing
0.12.1. These workers were busy: A, B. Resume them (tell each to check its state first)."* It types only when the
lead is idle (also after an Esc: 10 s with no output), no prompt or question is open, its input box is empty (no
draft), and the manager has not typed into the Team Lead tab in the last 5 s while it was the tab in front. Typing in
other apps or other tabs does not hold it back (0.12.1 waited for the whole PC to be idle, which almost never happened;
fixed in 0.12.2). Otherwise it keeps checking every second for up to 30 minutes, then gives up and shows a small
*⟳ not sent* hint on the Team Lead's tab (its tooltip says why and names the busy workers; a click dismisses it).
hq.log has an `auto-resume:` line for each step and for why it waited or gave up. **To turn it off:** right-click the Team Lead tab
> *Auto-resume: after HQ restarts itself, tell the lead who was busy* (a ✓ means on; on by default).

**Starting without taking the focus (`--background`)**: `"Claude HQ.exe" --background` starts the app minimized on the
taskbar without activating it, so whatever you are in (a full-screen game) keeps the focus; click the taskbar button
when you want it (it opens maximized if it was). Launching it again with `--background` while it runs does nothing (a
plain launch brings the window up, as before). Use it for any automatic relaunch, e.g. after a silent update:
`Claude-HQ-Setup-<version>.exe /S` shows no window (it closes a running Claude HQ without asking, including a test copy
started from `dist\win-unpacked`), then start `"%LOCALAPPDATA%\Programs\Claude HQ\Claude HQ.exe" --background`.
Notifications never take the focus either; only your click on one brings the window up.

## Using it

- **The top row** (since 0.20.0) runs over the whole window and stays put whatever is open below it: the **search**, the **plan
  usage**, the **Remote** switches and **To do** in one group at the right end (To do last since 0.20.2, the search beside
  the usage since 0.20.3). The session tabs have the row
  below it to themselves, level with the headings of the side panel and the Board. In a narrow window its texts get shorter
  in this order, only as far as needed: no *Ctrl+Shift+F* in the search field, *Search* instead of *Search sessions and
  notes*, no reset times in the usage, ★, ◆ and W instead of *Lead*, *Assistant* and *Workers*, and last only the magnifying glass. The
  Board's heading does the same (*⏱ 9* instead of *⏱ 9 running*). Code: `src/renderer/topbar.js`. Check: `npm run test:top`.
- **Activity bar and side panel** (since 0.5.0): click an icon to open that section in the side panel next to the
  bar; only one section shows at a time. Click the active icon again (or the « in the panel's header) to collapse the
  panel, leaving just the sessions and the board. The active icon is brighter with an orange bar on its left edge.

  | Icon | Section | Shortcut | Badge (all mean "needs a look") |
  |---|---|---|---|
  | four squares | **Projects** (since 0.24.0) | Ctrl+Shift+7 | none (each project shows its own counts) |
  | folder | **Folders** | Ctrl+Shift+1 or Ctrl+Shift+E (as VS Code's Explorer) | sessions that need you (approval or input), as *n need you* on the board |
  | page | **Notes** | Ctrl+Shift+2 | none |
  | bell | **Reminders** (since 0.25.0) | Ctrl+Shift+R | reminders that are due |
  | book | **Playbook** | Ctrl+Shift+3 | lessons flagged for you (orange), or else lessons waiting for a decision |
  | stopwatch | **Running** | Ctrl+Shift+4 | pieces nobody has checked (*Unknown*, blue); the board header shows how many are running |
  | key | **Keys** | Ctrl+Shift+5 | key uses you have not looked at yet where a value had to be hidden in the output, or a use was refused (orange ⚑) |

  **Ctrl+B** shows or hides the side panel with the last section used. A section shortcut opens that section and puts
  the cursor in it; pressed again from inside the section, it collapses the panel. Hover an icon for its name,
  shortcut and what the badge counts. None of these keys is used by Claude Code (checked against its default key
  list) or by the note editor. Ctrl+B works everywhere except inside a note, where it stays **bold**. In a terminal
  Ctrl+B goes to Claude HQ, as in VS Code, so Claude Code's own Ctrl+B ("move a running command to the background") is
  not available there. Ctrl+Alt+B (the old Notes column toggle) is gone.
- **Resizing**: drag the thin bar at the side panel's right edge, or the one left of the board. Each section keeps its
  own width (Folders is usually narrower than Notes). The section, the widths and whether the panel is collapsed are
  remembered across restarts. A 0.4.0 layout is taken over on the first start: the folder width becomes the Folders
  width, the notes width the Notes / Playbook / Running width, the open column becomes the section (Folders if both
  were open) and the panel starts collapsed only if both columns were hidden.
- **Folder tree**: click a folder to select or expand it. Double-click it, or right-click > *New Claude session here*, or press
  Ctrl+Shift+T, to open a session in that folder. Double-click a file to open it (only folders, text, Markdown, images, PDF, audio and video open; everything else, programs and scripts included, is only revealed in Explorer, never run). The number badge counts the sessions in that folder.
- **Tabs**: one Claude session each. Drag to reorder, double-click to rename, middle-click or Ctrl+Shift+W to close,
  Ctrl+Tab to cycle. With more tabs than fit, the names get shorter, but never below about 12 letters (a short name stays whole, the full one
  is in the tooltip). Of a name like "Bakery website - new opening hours" the project shrinks first, to a few letters, so the task stays readable (since 0.23.0); from there on scroll the tab row with the mouse wheel. A fade at the edge shows there are more; the active
  tab is kept in view. The ✕ of another tab comes over its end while the pointer is on it. The dot shows live state: blue pulsing = working, green = idle,
  amber pulsing = needs your approval in the terminal, hollow = paused, red = stopped (press Enter to resume).
- **Terminal**: drop files from Explorer or the tree to insert their paths (quoted if needed). Ctrl+click a path or URL
  to open it (paths follow the same rule as the tree: harmless kinds open, the rest is only revealed). Ctrl+C copies a selection, Ctrl+V pastes text, Shift+Enter inserts a newline.
  **Deleting a selection** (0.11.2; faster in 0.11.3; looks instant since 0.11.4): select text in Claude's input box
  with the mouse and press Backspace or Delete to delete exactly that text, as in any text box (wrapped and multi-line
  text included). The text vanishes the moment the key is pressed: HQ lays a veil over it that already shows the box
  as it will be (the rest of the row moved left), and Claude's real redraw lands underneath it a few tens of ms later.
  Claude never sees a mouse selection, so HQ moves Claude's cursor straight to the selection's end in one write (Home,
  then one Right per character drawn before it; from a row below, the Lefts up to that row go in the same write),
  checks on screen that it is exactly there, and sends all the Backspaces in one more write (`src/inputbox.js`); over
  several rows it first counts the characters hidden at row breaks. If a check fails the veil goes at once and the text
  is back as it was. The cursor is hidden while it moves (the box itself is done in about 50-80 ms on one row, 200 ms
  over two). A selection on the
  box that HQ can't delete exactly (over grey text, an emoji or a pasted-text/image chip in the box, a failed check)
  does nothing at all; a selection elsewhere (Claude's output) leaves the key as before. Keys typed meanwhile wait and
  land after it; each use writes a `select delete` line with timings to hq.log. Typing or pasting over a selection does
  not replace it.
  **Images**: with only an image on the clipboard (e.g. a Win+Shift+S snip), Ctrl+V pastes it as `[Image #1]`. Since
  0.6.1 HQ saves the image as a PNG in `<data folder>\temp` (exactly as the clipboard has it, kept 30 days) and pastes
  that file's path, which Claude Code attaches as `[Image #N]` by reading the file (about 0.25 s for a 3840 x 1600
  snip). Before, HQ sent Claude Code's own image-paste key, Alt+V, which took 2.2 to 2.8 s in the packaged build (1.5
  to 1.8 s from source): on Windows Claude Code starts a new PowerShell for it, loads Windows Forms, reads the clipboard and re-encodes the image to PNG. HQ's own checks were
  never the slow part (about 2 ms). The path has to arrive as a paste (bracketed paste): typed in, Claude Code keeps it
  as text. If the save fails, HQ sends Alt+V as before; you can still press Alt+V yourself. Text (multi-line kept)
  and dropped files paste exactly as before. `HQ_TERM_PASTE=altv` brings back the old Alt+V way.
  **Files and screen recordings**: files copied in Explorer paste as their full paths (quoted when they have spaces),
  in a tab and in the text boxes below. A Snipping Tool screen recording (Win+Shift+R) is saved to
  `Videos\Screen Recordings`; HQ watches that folder, and until anything else is copied (the clipboard's sequence
  number changes) or 9 minutes pass, Ctrl+V pastes the newest recording's path, like an image. `hq.log` gets
  `screen recording noticed: …` and one `file paste (…)` line per paste (count, extension, ms; no paths).
  `/clear` in a tab starts a fresh conversation there: its board card resets to idle (the old card stays in its
  history). For the Team Lead, the cleared conversation can be brought back with *Switch back to the previous conversation*.
- **Small windows**: the side panel, then the board, shrink first so the terminal keeps ~55 columns; when the window
  is too narrow for that, the panel folds away: click an icon (or a board link, or a shortcut) to open it over the
  terminal, click outside it to close it. This squeezing is for display only: your chosen widths
  come back when the window is bigger. The board and folder tree scroll; the terminal refits and Claude redraws at the new size.
  Smallest window: 640 x 420.
- **Board**: one card per session, grouped *Needs you / Ready for review / Working / Idle or paused / Done*. Sessions write their own cards
  in plain language through the `hq` MCP tools, and hooks keep the live state accurate. Since 0.7.0 a card is **folded**
  to the least: status dot, session name, headline (two lines at most since 0.23.0), a thin progress bar and, only when a session
  needs something from you, one *Needs you: …* line. **Click a card to unfold it** (folder, summary, next steps,
  history, 👍/👎, **open tab**) and click again to fold it. **Click the session's name** (or double-click the card) to
  jump to its tab. Sessions are told to keep the headline to about 10 words and *needs_from_manager* to one short
  sentence; the full text is always stored, and `read_session` returns all of it.
  The state of an unfolded card (*Working*, *Paused — open to resume*, *Idle*) has a line of its own, so the name keeps its room.
  Since 0.8.0 long links and other long unbroken text wrap inside an unfolded card, and links on cards are clickable.
- **Ready for review** (since 0.24.0): a group on the Board for work that is finished and checked and waits only for your yes to go live. A
  session puts itself there with `board_update` status `ready`; the Team Lead can do it for a worker, open or closed, with `mark_ready`.
  Each must say what your yes starts (the line *With your yes: …*) and can add links (a pull request, a test page). **It is a request,
  not an approval**: there is no button for a yes, and nothing in HQ merges, deploys or presses anything because of a card in this group.
  You give the yes in words, to the Team Lead or in the session. It is never guessed from the words on a card, and it causes no Windows notification.
  - It leaves the group when its pull requests are merged (then it is *Done*) or closed after it asked, when the session posts another
    status, or with **clear**. One that was merged before stays: a yes can also be for the install after the merge. A merge never ticks
    the task in your note; only the session's own *Done* does. While the session works on it again, it stands under *Working*. Closing the session keeps the card.
  - HQ asks GitHub about these pull requests with the `gh` program and its login on this PC: only reads, every 5 minutes at most, and
    only while such a card is there. *checks passed* and the like come from there. Without `gh`, offline or refused, HQ shows nothing about
    it and `hq.log` says so once (`github: not read: …`); the card then stays until you clear it.
  - The same group is in the to-do list and on the phone. A version before 0.24.0 shows these cards under *Needs you*.
  - Code: `src/ready.js`, `src/github.js`. A dev instance asks GitHub nothing unless `HQ_DEV_GH=real` or names a file with made-up answers.
- **Projects** (since 0.24.0): the first icon on the left lists your projects. The orange number is what waits for you there, the lilac one what
  is ready for review; those come first, then the ones with somebody at work, then the newest. What was quiet for two weeks is folded at the end. Click a
  project for its page. It opens over the terminal; ✕, Esc or opening any tab closes it, and no session notices anything.
  - The page shows, from top to bottom: what waits for you (questions, *Ready for review* with what your yes starts, to-dos with a **Done** button), who
    works there now, and then folded rows: pull requests, what keeps running, decisions, files, sessions at rest, what was finished in the last 30 days, the
    project's lessons, and the *names* of the keys used there. A row with nothing in it is not there. Nothing on the page answers a session: **Open tab** takes you to it, **Ask the Team Lead** starts a message.
  - **Pull requests** are read from GitHub while the page is open, at most every 5 minutes, with the `gh` program and its login on this PC. HQ only reads. The row says when it
    was read, and says so when GitHub can't be read. It shows the open ones and the last few that were merged or closed in the last 30 days.
  - **Decisions**: when a question goes off a card, HQ keeps the question and the date and asks the session once to write down the answer. That line is the session's
    own wording, so the page says *The session wrote: …*, or *The answer was not written down*. Only what you ticked or removed yourself stands there as *You ticked* and
    *You removed*. Nothing from before 0.24.0 is there.
  - **Files**: documents that sessions wrote (md, pdf, csv, pictures) and the README. A click opens one. HQ learns of them from the steps it sees, so a file that a script writes
    without its name in the command is missing. Deleted files go away. The phone page gets no file names and no key names.
  - HQ makes one project for each main folder a session works in; a git worktree belongs to its main folder. A session that changes files in two repositories shows
    on both pages. The project has its folder's name until the Team Lead gives it a better one; the Team Lead can also join folders into one
    project or take one out (`project_update`; just tell the Team Lead). Nothing on your disk changes.
  - A to-do belongs to the project whose name or folder it names, or to the project of the session it is about. Everything else, also the work of a session in no project, is under *No project* at
    the end, so nothing is lost. The Team Lead and the Assistant belong to no project.
  - Kept in `projects.json`, `decisions.json` and `project-files.json` (only paths) in HQ's data folder; an older version does not read them. Code: `src/projects.js` (which folders belong together),
    `src/project-view.js` (what a page shows), `src/decisions.js`, `src/project-files.js`, `src/github.js`, `src/renderer/projects.js`. Check: `npm run test:projects`.
- **Plan limit reached** (since 0.24.0): when your Claude plan's usage limit stops sessions, one notice on the Board says how many wait and until
  when. Claude Code goes on by itself up to about two minutes after the reset, and the notice says so only while the session's own screen
  does. HQ gets around nothing, and it never answers what Claude Code asks at a limit more than a day away.
  - *Messages in the wait:* into a session that goes on by itself HQ types them at once. Claude Code refuses them for now, but the session has
    read them before its next step, so a "stop" comes in time. For a session that does not go on by itself (after Esc, or *Stop and wait*)
    HQ keeps them until the reset: it takes no step before that, unless you let it go on by hand. The Team Lead's `send_to_session` answer says
    which of the two it is, and until when.
  - *A limit that ends early*, for example because you bought more usage: once all figures of the plan meter are below 100 % again, HQ gives the kept
    messages to the session and tells the Team Lead. It tries that once for each reset time. When the figures stay at 100 %, type anything into the session.
  - The wait ends when Claude ends, for example with a restart of HQ. So after the reset the Team Lead gets one note that names every session that
    has not gone on. The Assistant is your own chat: the notice says that you write to it then.
  Code: `src/plan-limit.js`; `hq.log`: the
  `plan limit:` lines; dev command `{"type":"limit","tab":…,"until":<ms>,"auto":false}` draws one.
- **Model, effort and advisor per worker** (since 0.11.0): the Team Lead picks them for each worker it starts
  (`spawn_session` with `model`, `effort`, `advisor`), e.g. Sonnet at medium effort for routine tasks and Opus at high
  effort for hard ones; the advisor is off unless the lead turns it on. The Team Lead itself always runs on Opus at
  high effort with the advisor on, whatever your global Claude Code settings say. Sessions you open yourself follow
  your global settings. The choice is kept across a restart, a close and a reopen; each tab's tooltip,
  `list_sessions` and the lead's "worker finished" note show it. The advisor is switched per tab through the tab's own
  `--settings` file (`"advisorModel"`), and switched off with Claude Code's `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` in
  that tab's environment (an empty `advisorModel` alone falls back to a default advisor); your global
  `~/.claude/settings.json` is never changed.
- **Context size on every tab** (since 0.11.0): a small number after the tab's name (e.g. *54k*) is the size of the
  session's conversation, from the last step in its transcript. Above 150k it turns orange: every step re-reads the
  whole conversation, so a `/compact` or a fresh session makes the next steps cheaper. Nothing is typed for you.
- **Links** (since 0.8.0): a click on an http(s) link in a terminal (Claude Code prints its links as terminal
  hyperlinks) or on a Board card opens it in your default browser straight away, with no dialog. Other kinds of
  links are refused. `hq.log` gets one line per click with the site's host name only.
- **One line per item everywhere** (since 0.7.0): Playbook, Running and Keys work the same way: one short row per
  item, ▸ to unfold the details, the long explanations moved into the ⓘ tooltip at the top of each section. Only the
  screen changed: every stored field and every tool's output (`lessons_read`, `running_list`, `read_session`,
  `keys_list`) is exactly as before.
  A long description is cut to 2 lines: hover it to read it all, or click it (or *more ▾*) to expand it in place.
  You get a Windows notification when a session waits at a question only you can answer (a permission, *trust this folder*): one
  per question. The Team Lead and the Assistant also cause one when they finish while the app is in the background, the Assistant
  when it needs you. A worker that finishes, needs input or is blocked causes none (since 0.23.2): the board and your to-do list show it.
- **Pasting screenshots into a text box**: paste an image (e.g. a Win+Shift+S snip) into *Ask the Team Lead*, a 👍/👎
  feedback box or a Playbook box, and HQ types the path of a PNG in `<data folder>\temp` (kept 30 days) in at the cursor
  at once, then writes the image there in the background, exactly as pasted (no re-encoding), so the Team Lead or a
  session can open it. Pasting text works as before.
  Why it is instant (since 0.5.1): a Win+Shift+S snip is not really on the clipboard yet. The Snipping Tool produces
  the image only when an app asks for it, and Chromium's own paste fetches the whole image before it even fires the
  paste event, which froze the box for a moment (about 150 ms for a 3840 x 1600 screenshot, longer if the Snipping Tool
  is slow to answer). So Ctrl+V / Shift+Insert in these boxes first checks only *what kind* of thing is on the
  clipboard: for an image the path goes in at once and the main process fetches and writes the image in the background;
  text is pasted the normal way, copied files as their paths. To measure it, use a clipboard image that is produced on request
  (WinRT `Clipboard.SetContent` with a bitmap, as the Snipping Tool does), not one written ready-made: a ready-made
  image was always fast, which is why 0.3.1's dev measurement looked fixed when it was not.
  **Every paste into a text box is timed in `hq.log`** (since 0.6.0), one line per paste, e.g.
  `paste 1a2b3c4d image: seen 0.4 · sent 0.4 · main got 0.6 · [has(text/plain)=no 0.5 ms, has(image/png)=yes 0.2 ms] · answered 1.1 · renderer got answer 1.4 · path in box 1.6 · next frame 9 · save 1.2 -> 540 (image/png, 5318776 bytes) · max stall main 24 / renderer 2 · owner SnippingTool · formats DataObject, PNG, … (ms after keydown)`.
  All times are ms after the browser got the key; *next frame* is when the path is on screen; *max stall* is the
  longest the main process / the page was busy during the 1.5 s after the key. No image data or clipboard text is
  logged. The owner and the format names come from a small hidden PowerShell helper started after the first image
  paste (it stays 10 idle minutes; it never reads the image, so it never makes the owner produce it). An image pasted
  some other way (right-click → Paste) is logged as `paste event path`, with how long Chromium held that paste back.
  **Ctrl+V in a Claude terminal is timed too** (since 0.6.1), as `term paste <id> image (path): … save 2.6 -> 154.2
  (image/png, 5382877 bytes) · path pasted 154.7 · Claude showed [Image #1] 253.4 (98.7 after we sent it) · …`. *Claude
  showed* is when the new `[Image #N]` first came through the terminal's output, so the line splits the time into the
  Snipping Tool producing the image (*save*), HQ (*path pasted*) and Claude Code (*after we sent it*). Text pastes get
  a short `term paste <id> text` line (no content).
- **Team Lead** (★, always the first tab, rooted at your first code root): type into *Ask the Team Lead* on the board.
  The lead finds the right project folder(s), opens a worker session per folder with a full brief, and reports back.
  When a worker it assigned finishes or gets stuck, HQ types an automatic note into the lead, so it never polls.
  **The lead closes finished workers itself** (`close_session`): once it has checked a worker's work, it closes the
  session when the task is fully done and nothing is pending from you, keeps it open when you still have a decision to
  make or follow-ups are likely, and sums the work up for you in its own session. Closing works like your ✕ (the
  conversation is kept, nothing is deleted) and, since 0.6.1, **also clears the worker's card from the board**. To
  bring a closed worker back, right-click its folder (or any folder above it) in the folder tree: *Reopen closed
  session: <name>* (the 8 most recent closed there) brings the tab back and resumes the same conversation. In the rare
  case the lead wants you to still see the card, it passes `keep_card: true`: the card then stays under *Closed*,
  dimmed, with the lead's one-line summary, **reopen** and **clear** links. Your **clear** and the lead's `clear_card`
  (one closed card, or `all: true`; lead only) take such a card off the board; the session stays reopenable from the
  folder tree. Closed cards from before 0.6.1 stay on the board until cleared. The lead is refused while a session is
  working or waiting at a permission prompt (unless it passes `force`, meant only for when you asked), and it can
  never close itself. Since 0.23.0 it can pass `when_done: true` for a busy one: HQ closes it about 15 s after it has finished
  (card on *done*, idle at an empty input box, nothing of its own running). It stays open as long as its card asks you for
  something, it is at a prompt, you are typing in it, text you typed waits in its bar, or its tab is the one in front. When only
  your tab or your typing keeps a finished one open for 30 minutes, the lead is told once; `list_sessions` shows the request. A
  restart of HQ drops the request and tells the lead. The unfolded card says *closes by itself when done*.
  `read_session` also reads a closed session HQ still knows, marked CLOSED, and `list_sessions` with `closed: true` lists them
  all. That never reopens one, and nothing can be sent to it.
  **Closing the Team Lead loses nothing.** Its tab stays as a dimmed *★ Team Lead ↺* slot. Clicking it, typing into
  *Ask the Team Lead*, or restarting the app brings back the same conversation (`claude --resume`, same tab, same
  board card). Worker reports that arrive while it is closed wait for it (the slot shows how many) and are delivered
  when it reopens. If a conversation can no longer be resumed (Claude says it was not found), the tab starts a fresh conversation instead of
  stopping. To start over, right-click the lead tab and choose *Start a new Team Lead conversation…* (it asks
  first). The previous conversation is kept, and *Switch back to the previous conversation* returns to it (the last 5
  are remembered). It is the same tab, so workers started earlier still report to whichever conversation is current. Why not just "confirm before closing"? A confirm dialog gets clicked through by habit, and losing the
  lead's context is the surprising outcome. Making close always safe, with a fresh start as an explicit choice, means
  no click ever throws work away.

- **Notes** (the page icon, Ctrl+Shift+2): Notepad-style note tabs. **+** adds a note, double-click renames,
  drag reorders, ✕ archives (the note is kept; *Archived ▾* restores it). **Deleting for good** is only for archived
  notes: in *Archived ▾*, the small ✕ next to a note deletes that one, and *Clear all archived* deletes them all. Both ask
  first in an in-app box that says how many notes go; the `.md` files are removed from `notes\archive` and cannot be
  restored. Open notes are never deleted this way. When there are more note tabs than fit, the tab row
  scrolls with the mouse wheel (no scrollbar, so the row never changes height) and a soft fade shows there are more. Each note saves itself as you type, and the
  open note and cursor come back after a restart. Formatting shows as you type: `#` headings, `**bold**`, `*italic*`,
  `- ` bullets, `- [ ]` checkboxes (click to tick), `` `code` ``, `[links](https://…)` (Ctrl+click). Toolbar and keys:
  Ctrl+B bold, Ctrl+I italic, Ctrl+H heading (Ctrl+Alt+1/2/3 for a level), Ctrl+Shift+8 bullet, Ctrl+Shift+9 checkbox,
  Ctrl+Enter tick, Ctrl+E code, Ctrl+K link, Tab / Shift+Tab indent, Ctrl+Z / Ctrl+Y undo / redo.
  - **Quick capture**: Ctrl+Shift+N anywhere in the app (even in a terminal) opens a small box; Enter appends the line to
    the *Inbox* note and puts you back where you were. It only works inside Claude HQ: a system-wide Ctrl+Shift+N would
    steal Explorer's "New folder" and Chrome's "Incognito window".
  - **▶ Send to…**: select a passage and click *▶ Send selection to…* under it, or use *Send note to…* in the toolbar
    (or a note tab's right-click menu) to send the text to the Team Lead (as a new task) or to any open session. It is
    typed in through the same queue as everything else, so it waits while a session sits at an approval prompt. There
    is no per-line ▶ button any more (removed in 0.6.0). A line sent from an earlier version shows **→ Session** (click
    it to open the session) and its ☐ still ticks itself when that session's board card turns *done*. That tick is the
    only change Claude HQ ever makes to a note on its own; sessions can read notes but never write them, except one:
  - **The Team Lead and the Assistant can add lines to the note you have open** (`notes_append`; Team Lead since 0.7.0,
    Assistant since 0.13.1, no other session), when you ask them to ("add these to my note"). It only appends at the end of the note open in the Notes panel right now; it
    never edits, replaces or deletes text, and cannot reach an archived note. If the Notes panel is not showing, it
    writes nothing and asks you to open the note. Each added line ends with a small orange **TL** chip (click it to
    open the Team Lead), or **AS** for the Assistant; the chip is dropped when you send the line to a session. The lines appear at once, a toast
    names the note, and your caret and anything you are typing stay where they are (it waits for an IME composition
    to finish).
- **The Assistant** (since 0.13.1): a session that works for you directly, not for the Team Lead. Right-click a tab >
  *Make this the Assistant* (one at a time; making another one the Assistant takes it over), and *Stop being the
  Assistant* to undo it; it is remembered across restarts. Its tab and card show a ◆, and its card is always right under
  the Team Lead's. It reads your notes like every session and can add lines to the note you have open, marked **AS**. A
  session made the Assistant while it runs gets that tool when its Claude restarts (HQ offers *Restart now*). HQ never
  types "worker finished / needs input" notes about it into the Team Lead, and the Team Lead cannot close it.
- **Playbook** (the book icon, Ctrl+Shift+3): the team learns from your feedback and from its own mistakes. Each
  lesson is one row: a **short title** (sessions must give one with `propose_lesson`, about 8 words; lessons written
  before 0.7.0 got titles, and one without a title shows its first words) and its scope chip; a pending row keeps its
  **✓ / ✕** buttons. Click a row for the full lesson, why, who decided and the buttons. **Edit** also edits the title.
  Lessons are proposed three ways: **👍 / 👎** on any board card (write what to keep doing or do differently), a
  worker's **self-review** when it finishes (`propose_lesson`), and the **Team Lead's review** of each worker's result
  against the request. Each lesson is tagged *All sessions* or *Only project <folder>*. **Nothing applies on its own:**
  proposals wait under *Waiting for a decision* (the Playbook icon's badge and the board header show how many).
  **The Team Lead decides most of them itself** (`lessons_pending`, `lessons_decide`; its automatic "worker finished"
  note names the lessons still waiting): it approves lessons about how to do work well (checks, testing, tool gotchas,
  project facts), rejects duplicates or wrong ones with a reason, and **flags** any lesson that changes the system
  (Claude HQ itself, permissions, money, deploys, on-chain actions, deleting data, secrets or accounts, git push/merge/force
  rules, or overriding an earlier instruction of yours). A flagged lesson stays pending and shows at the top under
  *⚑ Flagged for you* with the lead's note (the board header says *⚑ n flagged for you*); only you decide it. A
  lesson from your own 👍/👎 the lead may approve or flag but never reject. Every approval records who made it and
  when (*Approved by Team Lead · Dec 8 — note*); you can **Edit** or **Retire** any approved lesson. (The **check**
  badge on lessons the Team Lead approved is gone since 0.23.0; the flagged ones are what you decide.) Sessions cannot propose a
  project lesson for a code root, a drive, your home folder or a folder of projects: they must name one project or use
  *All sessions*. You can still
  **Keep**, **Edit** or **Reject** any pending lesson yourself, or write one. **Reject and Retire delete a lesson**:
  the Playbook keeps only pending and approved lessons (on the first start after this change the old rejected,
  retired and merged ones were deleted, after a copy of the file was saved as `lessons.before-purge.json`). (A Team
  Lead conversation resumed from before 0.4.0 gets the two tools and their descriptions, which carry the flag rule, but
  not the rule in its system prompt; *New conversation* gives it that.) Since 0.11.0 every approved lesson that applies
  goes into a session's system prompt (written to a file, `--append-system-prompt-file`):
  the ones for its project first, under one heading per folder, then the ones for all sessions, newest first. Since 0.23.0
  the text is about 24,000 characters at most: its project's lessons always in full, then Secrets & keys, On-chain & money, Deploy and
  Git in full as far as they fit, and every other lesson by its id and title under its category, so none is left out unseen;
  the last line says how many. The brief no longer repeats them. A session in a git worktree also gets its main repo's project lessons. Any session
  can read the current list with `lessons_read` (a long-running session uses it to see lessons approved since it
  started). Since 0.23.0 it gives only what the session has not got in full yet (`all: true` for everything, `category` or
  `ids` for some); HQ remembers per conversation what it gave, and after a compaction or `/clear` gives it again. **After installing 0.11.0, start a new Team Lead conversation** (right-click its tab > *Start a new Team
  Lead conversation*): a resumed conversation keeps the system prompt it began with (Claude Code replays it until
  the conversation is compacted), so the old one lacks the model guidance and the new lesson layout.
  **Categories (since 0.12.0):** every lesson has one of Git, Testing, Browser, Secrets & keys, Deploy, On-chain &
  money, Windows & shell, Claude HQ, Other. `propose_lesson` takes an optional `category`; without one Claude HQ
  guesses it from the lesson's words (shown as *(guessed)* when you open the lesson). The approved list in the
  Playbook is grouped under these headings, one line per lesson; **Edit** has a category picker. A session's system
  prompt and `lessons_read` list the lessons as before (project ones first, then all sessions) but as one short list
  per category under each heading, without reasons. On the first start of 0.12.0 every existing lesson got a guessed
  category (the file as it was is kept as `lessons.before-categories.json`). **The Team Lead can change an approved
  lesson's category or scope** (all sessions ↔ one project) with `lessons_update` (lead only, never workers): the
  lesson keeps its id, text, title, why and approver, the change is recorded on it (*Changed by Team Lead · date:
  category A → B*, also for your own Edit). It cannot edit the text or retire a lesson; only you can.
  **The Team Lead compacts the Playbook itself:** after every 10 approvals (merges do not count; the count is kept in
  `lessons.json`), Claude HQ types one request into the Team Lead (starting it if needed). The lead groups lessons that
  overlap and have the same scope and folder, proposes one merged lesson per group with `propose_lesson`
  (`replaces` = the ids), and approves it with `lessons_decide`; approving deletes the replaced lessons, and the merged
  lesson shows *Merged from n lessons* with their titles. A merge must keep every instruction of the lessons it
  replaces (shorter wording is fine, dropping a rule is not) and never mixes scopes or folders: approving one is
  refused unless every replaced lesson still exists, is approved and has the same scope and folder. *Ask the Team Lead
  to merge now* (above the approved list) sends the same request at once and starts the count again.
  **Promote to CLAUDE.md** appends a lesson to `D:\Code\CLAUDE.md` (your first code root), only when you click it and
  confirm.
- **Running** (the stopwatch icon, Ctrl+Shift+4; also *⏱ n running* in the board header, which opens it in the side
  panel): one list of everything that keeps running on its own outside a chat, so nothing is forgotten: Claude
  cloud routines, Netlify scheduled functions, cron and Windows scheduled tasks, VPS machines and the bots on them,
  long-running processes, paid monthly services and funded hot wallets. Each piece has its kind, project folder,
  where it runs (provider, URL, trigger / site id, address), schedule, cost, how to check it, how to pause or stop it,
  notes, and a **status**: *Running*, *Paused*, *Unknown* (not checked) and, collapsed at the bottom, *Stopped* /
  *Cancelled*. Each piece is one row: name, when / where in a few words (its optional *Short* field, which sessions
  can set with `running_upsert`, or else boiled down from the schedule, e.g. *every 15 min*, *daily 01:30 UTC*) and
  the status chip; click it for the rest. The icon's badge counts the *Unknown* pieces (not checked yet); the board header counts the running ones. **+ Add**, **Edit**, **Set status…** (with an optional reason)
  and **Delete** (asks first; it only deletes the entry, it never stops the piece) work by hand; **History** shows every
  status change with who, when and why. **Ask Team Lead to check** (per piece, or *check all*) types a request into the
  Team Lead to verify the real state **read-only** (it must not pause, stop or change anything) and update the entry.
  - **Kept current by the sessions**: every session has `running_list`, `running_upsert` and `running_remove`, and
    this rule: *when you set up anything that keeps running on its own (schedule, routine, cron, scheduled function,
    VPS, bot, service, funded wallet), or you pause, stop, resume, cancel or delete one, record it with
    `running_upsert` in the same step.* A status change needs a reason and lands in the history; the tab updates live.
    The rule is in every new session's system prompt (since 0.11.0 no longer repeated in briefs), in the `hq` tool
    descriptions, and in the automatic "worker finished" note (the Team Lead checks the register when it reviews a
    worker). A **resumed** session keeps the system prompt it started with, so only new sessions have the rule in
    their prompt; resumed ones still see it in the tool descriptions.
  - **First start**: when there is no `running.json` yet, Claude HQ imports the starter list bundled in
    `src/running-seed.json` (empty in this repo, so a new install starts with an empty register; put your own pieces
    there before a first start if you want them preloaded, but never commit them). After that the file is never
    re-imported.
- **Keys** (the key icon, Ctrl+Shift+5; since 0.6.0): secrets such as API keys, RPC URLs and tokens, stored so that
  sessions can **use** them without ever **seeing** them. Each key has a name that works like an environment variable
  (`BASE_RPC_URL`), a value, an optional description and optional project folders it is limited to. Each key is one
  row (name, *used 2h ago*); click it for the description, folder limits, Reveal / Copy and the usage log.
  - **You** add, edit and delete keys in the section. The value box is masked (*show* unmasks it while you type);
    **Edit** never shows the current value: leave the box empty to keep it, or type a new one to replace it. **Delete**
    asks first. Values show as dots; **Reveal** shows one value for 5 seconds, **Copy** puts it on the clipboard marked
    *not for clipboard history or cloud sync*, and clears the clipboard after 30 seconds if it still holds that value
    (if you copied something else meanwhile it is left alone). Each key shows when it was added, changed and last used,
    and **Usage** lists its last 60 uses: who (a session, or you for Reveal / Copy), when, the command (with values
    hidden), the folder, the exit code and time, and ⚑ when a value had to be hidden in the output or the use was
    refused. The icon's badge counts ⚑ uses you have not seen; opening the section clears it.
  - **Sessions** have two tools. `keys_list` gives the names, descriptions and folder limits, and whether each key is
    usable from the session's folder; never a value. `keys_run` runs a command (cmd by default, or PowerShell or Git
    Bash) in the session's folder or a folder inside it, with the chosen keys set as environment variables, and returns
    its output with every value **hidden as `[KEY:NAME]`**: as written, URL-encoded, base64 (also url-safe and wrapped,
    at any position), hex, JSON-escaped, and split over a line break; for a URL-shaped value (an RPC URL, a database
    URL) also its password, path segments of 16+ characters and query values of 8+ characters on their own. Output
    in UTF-16 is decoded and CRLF is read as LF before values are hidden. Values are trimmed when saved. Long output keeps the start and the end (30,000
    characters at most, and it says so). **Long commands** (since 0.23.0): a command may run for 10 minutes. Before, Claude
    Code gave up after 60 s while HQ went on, so the session sent the same command again. Now the call waits (after 2 minutes Claude
    Code moves it to the background and the result comes by itself), and the same command, folder and keys are **never started a second
    time while the first still runs**, whoever sends it: the answer says since when it runs and how to get its result
    (`keys_result`, kept for 12 hours in memory, values hidden as always). When the result never reached
    the session, sending the command again gives that result first, and only the next time runs it (`src/key-runs.js`).
    That such a command ran, and when it ended, is remembered for a week, also over a restart of HQ (its output is not):
    every session that sends it again is told once to check first what it did, and so is another session while nobody has seen
    the result, or the result of a later run of it. While a command runs, its session's tab and card say *Command running*, and *Restart Claude* and *Close* ask first;
    each command runs inside a Windows job object that stops every process in it when the command ends or times out
    (after 120 seconds by default, 600 at most), so nothing it started (`start /b`, `Start-Process`, a server) keeps
    running with the keys. Not covered: something it hands to another program to start (a scheduled task, a
    service, WMI). A key limited to
    some project folders is refused unless the **session's own folder** is one of them or inside one; a command that
    would only print a value (a bare `echo %KEY%`, `printenv KEY`, `$env:KEY`…) is refused. Every use goes to the key's
    usage log, with the command's text; the values of all stored keys are hidden in it. There is no tool that returns a value or writes one to a file, and the Team Lead has no extra powers.
  - Every session's system prompt has this rule (since 0.11.0 a brief only names the keys a task should use):
    *Secrets live in Claude HQ's Keys section. Use keys_list to see which exist and keys_run to use them. Never ask
    for, print, copy or save a secret value; if a needed key is missing, ask the manager to add it in Keys (give the
    name you need).* Resumed sessions keep the prompt they started with, but see the tools and their descriptions.
  - **Storage**: values are encrypted with Electron's `safeStorage` in the app's data folder: AES with a key that the
    data folder's `Local State` file keeps, itself locked with Windows DPAPI to your Windows user. The keys file holds
    names, settings, the usage log and encrypted values only, and is useless without that `Local State` and your
    Windows login, so copying the keys file alone is not a backup: keep your own copy of the values. Values are never
    written to `hq.log`, `state.json`, the board, notes or the renderer's saved state; Reveal and Copy fetch one value
    only when you click.
  - **What this protects against, and what it does not.** Hiding values protects against **accidents**: a stack
    trace, a debug print or a log line showing an RPC URL with its key, which would then sit in a transcript. It is
    **not a sandbox**. The command runs as you, so a command written on purpose to leak a value can do it (send it
    over the network, write it to a file, or print it in a form the hiding does not recognise, such as reversed or
    encrypted). The project-folder limit also guards against mistakes, not against a session set on getting round it.
    DPAPI means a copy of the data folder on another PC or user is useless, but any program running as your Windows
    user could decrypt the values. Keep the usual care: give keys only the access they need, and use the project limit
    for keys one project should own.

## Phone view (optional, since 0.8.0; buttons and notes since 0.21.0)

A page for your phone with your to-do list, the Board, your notes, the lessons waiting for a decision, the Running
register and the plan usage. It runs on a small server of your own and is reachable only over
[Tailscale](https://tailscale.com) (a private network between your devices): no public port. It is **off until you set
it up**.

**What you can do there** once the phone is paired, and nothing else: tick a to-do as done, approve or reject a waiting
lesson, read a note, add a line at the end of a note. Ticking and deciding take a second tap on the same one within 5
seconds, because the list moves when something new arrives. Permission prompts, messages to sessions, Keys, files and opening or
closing sessions are not on this page. Where a session waits at a prompt, the page says so and sends you to the Claude app
(see Remote Control below) or to the PC; what the prompt asks is not sent to the page.

- **Pairing**: on the PC, ☰ at the bottom left > *Phone…* > *Pair a phone* shows a 6-digit code. On the phone, open the
  page, tap *Notes* and type it. A code is good for 5 minutes, 5 wrong tries and one phone, and goes away when you close
  that window. The same window lists the paired phones (5 at most); *Remove* (two clicks) ends a phone's access at once.
- **What a press does**: the page shows *Sent to your PC…*, then *done* or why not. It normally takes well under a second.
  It runs the same function as the button on the PC and is recorded as yours, made on the phone (*Approved by you on the
  phone*, *ticked by you on the phone*, and `on the phone` in `hq.log`). A lesson (also its title, its flag
  or the Team Lead's note on it) or a to-do that changed since your phone showed it is not decided; look at it again. A line for a note goes to its end, also while you type in that note on the
  PC; nothing already in it changes. It can't carry HQ's own marks (who wrote a line, which session it was sent to) or
  invisible characters.
- **When the PC is off**, asleep or Claude HQ is closed, the page says so within about a minute and its buttons are off. A
  press Claude HQ did not pick up within 60 seconds is dropped and never runs later.
- **Notes** are never in what the server keeps. The page asks for one, Claude HQ sends it, and the server hands it over
  once from memory. So notes can be read only while the PC is on. Archived notes are never sent.

How it is kept safe (`src/phone-actions.js` decides everything; the server only passes things on):

- The list of actions is fixed in Claude HQ; an unknown action, a missing or an extra field is refused.
- A paired phone has a random pass in a cookie its page can't read (HttpOnly, SameSite=Strict). Claude HQ keeps only its
  hash (`phones.json`) and checks it at every press and every note. The small server sees the pass while it passes it on
  and never writes it down. So whoever controls that server could act as your phone within that fixed list, no further.
- Each press has an id that is written down before it runs, so it runs once, also when it is delivered twice or Claude HQ
  restarts in the middle.
- At most 60 presses and readings a minute from paired phones (and 60 from others, all refused), with a pause between
  rounds, and refused ones write at most 10 lines a minute to `hq.log`. So a server gone wild can't keep Claude HQ busy.
- Only the page itself can press: the server refuses a request whose Origin is not its own address and port.
- Claude HQ always calls out (it asks the server for presses, and the server answers when there is one). No port is opened
  on the PC.

The rest:

- **What is sent**: for each Board card the session name, folder name, live state, whether it is in the Claude app, status,
  headline, needs, summary, next steps and progress; the to-do list; the due and coming reminders (since 0.25.0); for the Running register name, kind, status, where, when,
  cost, notes and project; for each project (since 0.24.0) its name, what waits, who works there, its pull requests as last read on the PC, decisions
  and the names of finished work, but no file names; for waiting lessons their title, text, why, scope and what a merge replaces; the plan usage
  (percentages and reset times). **Nothing from Keys** (no values, no key list), and never transcripts, terminal output,
  prompts, task texts, session ids or `hq.log`; notes only as said above. Card and register text is sent as written, so it
  is as private as what sessions write on the Board. Anyone on your tailnet can open the page and read all that without
  pairing: keep it to your own devices.
- **How**: while the app is open it checks every 30 s and sends the snapshot only when something changed, plus a
  small heartbeat every 2 minutes, so the page can show "updated X min ago" and warn when the PC is off or the app
  is closed. Requests time out after 8 s and never block the window; a failure is one line in `hq.log` (and one
  when it works again), without the address or the token.
- **Server** (folder `phone-view/`, Python standard library only, about 12 MB of memory): `server.py` keeps the
  latest snapshot on disk and serves the page; presses and answers are in memory only, for 10 minutes at most. A server older
  than 0.21.0 goes on showing the old page; Claude HQ then notes once in `hq.log` that the buttons are not known there.
  To update it, copy the folder over and run `sh install.sh` again (the token stays). It listens only on the machine's Tailscale address and never falls
  back to all addresses. Setup on a Debian server: install Tailscale and log it in, copy the folder over and run
  `sh install.sh` as root. It installs a hardened systemd service (`hq-phone`, starts at boot, restarts on failure),
  (64 MB of memory, no swap, a quarter of one processor and 200 threads at most),
  makes a random token in `/etc/hq-phone/token` (root only) and allows port 80 on the `tailscale0` interface only.
- **Only to the tailnet** (since 0.11.0): Claude HQ sends only when the server's name resolves to a Tailscale
  address (100.64.0.0/10, or fd7a:115c:a1e0::/48), checked in the same lookup it connects with, so a network that
  answers for `hq-phone` while Tailscale is down gets nothing; an `https://…ts.net` address is accepted as it is.
  `server.py` answers only requests whose Host is its own address or a name in `HQ_PHONE_HOSTS` (default `hq-phone`);
  anything else gets 421 (DNS rebinding). If you open the page, or let Claude HQ send, by the machine's full name, list that
  name too (since 0.21.0 it is not enough that it ends in `.ts.net`): `systemctl edit hq-phone`, add the two lines
  `[Service]` and `Environment=HQ_PHONE_HOSTS=hq-phone,hq-phone.<your tailnet>.ts.net`, then `systemctl restart hq-phone`. Update the server to get this check.
- **Connect Claude HQ**: add two keys in Keys: `HQ_PHONE_URL` (the server's Tailscale name, e.g. `http://hq-phone`)
  and `HQ_PHONE_TOKEN` (the one line in the server's `/etc/hq-phone/token`). Sending starts within 30 s; delete
  `HQ_PHONE_URL` to stop it. Each key's usage log shows one line when Claude HQ starts using it.
- **Phone**: install the Tailscale app, sign in with the same account and open the server's Tailscale name in the
  browser (e.g. `http://hq-phone`). Add `#board`, `#notes`, `#lessons` or `#running` to the address to open that tab directly.
- **Check**: `npm run test:phone` drives the whole way with made-up data: a hidden Claude HQ, the real `server.py` on this PC
  and a phone-sized browser without a window.

## Plan usage meter (since 0.12.4)

The top row (left of the Remote switch) shows how much of your Claude plan limits is used, the same numbers as Claude
Code's `/usage`: `5h 42% · 16:00 | Week 35% · Wed` (the 5-hour session limit and the all-models weekly limit, with
when each resets: the time if within a day, else the weekday). A per-model weekly limit (e.g. Opus) joins the bar once
it reaches 80 %. Amber from 80 %, red from 95 %. A narrow window drops the reset times.

- **Details**: hover the meter, or click it to keep the panel open (click again, Escape or a click elsewhere closes it;
  that Escape never reaches the terminal). It lists every limit Claude Code reports with its percentage, a bar and the
  exact local reset time, says when the 5-hour window is not reported right now, and when the numbers were last read.
  *Read now* reads them again.
- **Where the numbers come from**: Claude Code itself. Claude HQ starts a short-lived `claude -p` (stream-json) and
  sends it Claude Code's own `get_usage` request (with `skip_behaviors`, which its schema describes as being for a
  usage meter). Claude Code reads its own sign-in and asks claude.ai; **Claude HQ never reads or sees a token**. The
  reader keeps nothing: no transcript (`--no-session-persistence`), no MCP servers, no plugins or hooks (it runs in an
  empty folder with `--setting-sources project`). It answers in about a second and exits.
- **When**: 5 s after start, every 5 minutes while you are around (window focused, or the PC used in the last 15
  minutes), when the window gets the focus (at most once a minute), and just after a window resets. `hq.log` has a
  `usage:` line for each read (the percentages, or why it failed).
- **Never a wrong number**: the bar shows `Usage —` with the reason in the details when nothing was read yet, the read
  failed, plan limits do not apply (API key, Bedrock, Vertex), or the last reading is over 15 minutes old (the details
  then say what it said). A limit whose reset time has passed shows `—` until the next reading.
- **Dev**: dev-cmd `usage`: `{"type":"usage","fake":{"at":-60000,"payload":<a get_usage answer>}}` shows a made-up
  state (`"at":-N` = N ms ago; `error`, `reading`, `lastTry` too), `{"fake":null}` goes back to the real one,
  `{"refresh":true}` reads now. `HQ_DEV_NO_USAGE=1` turns the reads off in a dev instance.
  `HQ_DEV_CLAUDE=<file>` starts that program instead of the installed Claude Code; `HQ_DEV_CLAUDE_WAIT`: seconds to wait for it.

## Remote Control for the Team Lead (since 0.9.0), the Assistant (since 0.14.0) and the workers (since 0.21.0)

**The workers have one switch together** (*Remote: Workers*, W in a narrow window), **on until you turn it off** and
remembered. It is there for permission prompts: a worker shows in the Claude app (Code tab) as **HQ - <its name>**, and when it
waits at a prompt you can answer it there. HQ itself never answers one.

- **Only while it has open work**, so the list in the app stays short: a worker is connected from its start until its card says
  *done* and it has been at rest for a minute. Then HQ disconnects it. New work (a message from the Team Lead, a report, *Send
  to…*) connects it again first and is typed right after; it waits 25 seconds for that at most. What you type yourself into a
  finished worker starts at once, and it is connected when it next rests. A closed tab is gone from the app too.
- **Why not only when it asks something**: Claude Code can't connect a session that already sits at a prompt. `/remote-control`
  is typed into the input box, a prompt replaces that box, and HQ never types into a prompt.
- A tab you rename keeps its old name in the app until its Claude starts again.
- The tooltip lists who is connected and who is not yet, with the reason. The switch is green while all that should be
  connected are, amber while one is not yet, red when one failed. A paused worker is not started by it.
- **No key of HQ's into a prompt**: while HQ types `/remote-control`, Claude Code gets its go-ahead for the next tool only
  after HQ's last key (the `PreToolUse` hook; the answer is always empty, never a decision), and HQ stops before the next key
  when anything happened in the session. HQ does not start typing `/remote-control` while a tool call is open, so a worker whose helpers are
  busy can stay connected, or not connected, until they are through (`src/step-gate.js`). What HQ had typed is taken back.
  An ordinary message to a session at rest waits while a step of one of its helpers is less than 15 s old, a minute at most.
- After an answer in the Claude app HQ sees the prompt go within a few seconds, also after a *No*.
- The steps below (the launch flag, typing only when idle, checks before Enter, owed disconnects) are the same for each worker.
  A worker's tab remembers that its Claude may still be connected, also across a restart of HQ. `hq.log` marks the lines
  `remote control (worker <id>):`.

**The Assistant has its own**: while a tab has the Assistant role, the top row shows *Remote: Assistant* too
(◆ in a narrow window). It works exactly like the Team Lead's below (its own state, two clicks
to turn off, starts by itself after HQ starts), except that it is **on until you turn it off**. In the Claude app it is
called **Claude HQ - Assistant** (a session made the Assistant while it runs keeps its tab's name there until its Claude
next starts). Turning one switch on or off never touches the other. When the role is removed or moves to another tab, the
old tab is a worker and the workers' switch decides about it. `hq.log` marks its lines
`remote control (Assistant):`. Everything below says "the lead"; it is the same for the Assistant.

The **Remote** switch at the right end of the top row keeps Claude Code's
[Remote Control](https://code.claude.com/docs/en/remote-control) on for the **Team Lead**, while Claude HQ is
open, so you can chat with the lead from the Claude app on your phone (Code tab) or from claude.ai/code. The switch is remembered across restarts. Its colour shows the state: grey **off**, amber
**connecting** (or turning off), green **active**, red **failed**; the tooltip says why (e.g. *Waiting: the Team Lead
is busy*). `hq.log` gets one `remote control:` line per state change, without the session link.

- **Turning it off takes two clicks** (since 0.10.1): the first click while it is on shows *Click again to turn off*
  on the switch, and a second click 0.5-4 s later turns it off. Turning it on is one click. So one stray input (a
  phantom touch or pen tap when the PC wakes, a key, one UI Automation Toggle) can never turn it off; a double click
  or double tap counts as one, and so does a held key repeating. A click never leaves the keyboard focus on the
  switch, so a later Space or Enter can't press it. Clicks in the first 3 s after the PC resumes or unlocks (or HQ
  thaws after being frozen by sleep) are ignored.
- **Where a press came from**: every press goes to `hq.log` as `remote switch: press …` with the input type
  (pointer / keyboard / programmatic, `pointerType`, `event.detail`, `isTrusted`, the pointerdown before it, where
  on the screen), the last power event and how long ago, the system idle time just before and at the press, and
  whether the session was locked. `power: …` lines log suspend, resume, lock and unlock, a return after 5+ minutes
  without input, and a `clock-gap` when HQ was frozen (Windows has no event for the display waking from off or
  standby). A UI Automation Toggle reaches the page as an ordinary trusted mouse click (pointerdown too), so the page
  can't tell it apart. Real input resets the system idle time and UI Automation should not, so a press while the PC
  has been idle for 2+ s is marked *no real input just now*. That only helps when nobody is using the PC, and it is
  not yet tested.

- **How it turns on**: with the switch on, the lead's `claude` is started with Claude Code's own launch flag
  `--remote-control "Claude HQ - <lead name>"` (a dev instance uses `Claude HQ Dev - …`). So every start of the
  lead connects by itself: app start (the lead is started at once, even when another tab is shown), reopening the
  lead, *Start a new Team Lead conversation*, switching back. It stays connected through `/clear`. HQ shows
  **active** when Claude prints *"/remote-control is active"* (or the lead's header shows `· /rc`).
- **Turning it on while the lead runs, and retries**: HQ types `/remote-control` into the lead, but **only when the
  lead is idle**. If the flag has not confirmed within 45 s, HQ does the same. Up to 3 tries per start (30 s, then
  90 s apart), then **failed**; switch off and on to try again.
- **Turning it off**: the lead is started without the flag from then on. A lead that was connected when it stopped
  reconnects by itself when resumed, so HQ also disconnects it: `/remote-control` > *Disconnect this session*, at the
  lead's next idle moment. If the lead is busy, closed or not running, or the app closes first, that disconnect is
  remembered and done after the next start.
- **Never into a busy session, never approving a prompt**: HQ types only when the lead is idle (its last turn ended,
  or for 10 s its screen shows the input box and no "esc to interrupt" or working spinner; no message of HQ's own
  still being typed; you have not typed into it for 8 s), and reads every step on its own copy of the
  lead's screen first. Enter is pressed only when the screen shows exactly `/remote-control` alone in the input box
  with Claude's hint for it, or the Remote Control panel with *Disconnect this session* selected. A permission or any
  other prompt replaces the input box, so it is never answered. While the lead's input box holds text you have
  not sent, HQ types nothing there and waits until you send or remove it. Your own keystrokes into the lead during those 1-2 seconds
  are held and passed on right after.
- **Limits**: a connection dropped by the network while the lead runs is not detected (Claude Code normally
  reconnects by itself). Remote Control needs a claude.ai subscription login; without it (or with a setting or
  variable that turns it off) the switch shows **failed** with that reason. Turning Remote Control off by hand in the
  lead's tab while the switch is on makes HQ connect it again at the next idle moment. Not checked from the Claude
  app's side: each time Remote Control is turned on again Claude Code gives a new session link (the conversation is
  the same), so the app probably lists a new entry; and Claude Code may ask a one-time question the very first time
  Remote Control is used on an account (answer it in the lead's tab; until then the switch stays amber, then red).

## Your to-do list (since 0.16.0)

Everything only you can do, in one place. The **To do** button at the right end of the top row shows how many things wait for you and is in
sight from every tab (since 0.23.0 without the optional and the postponed ones; its tooltip counts those). Press it (or **Ctrl+Shift+6**) and the list slides in on the right, under its button, over the board
(a drawer since 0.19.0; before, it was a panel above the Team Lead's terminal; under the top row since 0.20.2). It lies on top: no terminal changes
size. A click outside, Esc or the button closes it, and the keyboard goes back to where it was. That click only closes
it: it does not press what is under it. The top row stays usable beside it: the usage and the Remote switches work
with the list open, the search closes it, and a click on an empty spot of the row closes it. After a start it is closed.

The button is **orange** while a session waits for your answer. In this order:

- **Waiting for your answer**: a session at a Claude Code prompt (trust this folder, a permission, a question): who, the
  prompt's text as read from its screen, the answers, and **Go to it**, which opens that tab at the prompt. This includes
  the Assistant. If it still waits after 20 s the Team Lead gets one note about it. **HQ never answers, pre-accepts or skips a
  prompt**, and changes no permission setting: you answer in the session's own terminal. It goes away once answered.
- **Reminders** (since 0.25.0): those that are due, with *Later* (see *Reminders* below).
- **Ready for review** (since 0.24.0): finished work that waits only for your yes, with what the yes starts (see *Ready for review* above).
- **Asked by a session**: what a board card says it needs from you (its *Needs you* line). It goes away when the card no
  longer needs anything. Since 0.17.0 the Team Lead is told once about each such text of a worker it started, also while
  the worker goes on working.
- **From the Team Lead**: items it added (`todo_add`, `todo_update`, `todo_list`, `todo_finish`; no other session has these).
- **Optional, no hurry**: those it marked optional (`optional: true`), or whose text starts with "Optional" or "No hurry".
- **Later** (since 0.23.0), folded: items postponed to a day. Press **Later** on an item and choose tomorrow, a week, a month or a
  date; the Team Lead can set one too (`show_on`). On that day, by this PC's date, the item is back by itself. **Show now**
  brings it back at once. Items without a date are as before.

**Done and Remove are two things.** Tick an item when it is done. Press **✕** when you don't want to do it: the Team Lead is
told so, must not add it again (the same text is refused) and says so once if something depends on it. A card's request
has a ✕ too: it is then hidden everywhere HQ says *needs you* for it (the card, the counts, the badge, the phone view,
the Assistant's Windows notification) until that card asks for something different. The Team Lead is told 7 s after a tick or a ✕, so
*Undo* in the message at the bottom tells it nothing; what you take back later is told too. **Recently finished** at the
end of the list has the last ones, with **Bring back**.

Kept in `todos.json`: the last 100 finished and the last 100 removed ones stay there. 0.18.0 and older can read the file;
they show a removed item as finished. 0.22.0 and older don't know the day of a postponed item and show it as open. Skipped card requests are kept with their tab in `state.json`.

Code: `src/todos.js`, `src/skipped.js` (card requests you removed), `src/prompt-watch.js` (reads the prompt),
`src/renderer/todo.js` (the button and the drawer). Check: `npm run test:todo`.

## Reminders (since 0.25.0)

The bell under *Notes* (**Ctrl+Shift+R**). Write one line, for example `tomorrow 9:00 send the report` or `every Friday 16:00 send the
hours until 30 June 2027`. HQ fills in the fields below the line and shows the full date before anything is saved. Enter saves, Esc
cancels. It knows a fixed list of English words; everything else stays in the text. No time means 09:00. Every form in which HQ writes a date
(`Wed 30 Dec, 09:00`) can be typed too. When HQ is not sure, it says why in orange and the first Enter goes to the field to check instead of
saving: no day or time found, a weekday that does not fit its date, or a date such as `1/2`, which can be day/month or month/day.

- **Repeat**: once, every day, every weekday, on chosen weekdays, every month, every year, with an end date if you want one. The 31st means
  the last day in shorter months. Times are local: 09:00 stays 09:00 when the clocks change.
- **When it is due**: one Windows notification (one for all of the same minute), a number on the bell, and a line at the top of the To do list.
  Tick it when it is done. **Later** puts off only this one time: 1 hour, this evening (18:00), tomorrow 09:00 or a time you choose. If the PC is
  locked, the notification comes after you unlock it.
- **HQ was not running, or the PC slept**: one line per reminder that says how many times it was missed, and one notification for all.
- **Skip** leaves out the next time of a repeating one. Everything you tick or remove can be undone.
- The Team Lead and the Assistant can set, change and remove reminders for you (`reminder_add`, `reminder_list`, `reminder_update`,
  `reminder_remove`); the list says who set one. Workers can't. No session hears about a tick.
- **A reminder is only a message to you.** It starts no work, types into no session and approves nothing.
- The phone page shows due ones with a tick, *In 1 hour* and *Tomorrow*, and the coming ones folded.

**Send to my phone** (off until you switch it on): each due reminder also comes as a message in the free app *ntfy*. The section shows the steps for
Android and iPhone, with a QR code and a test button.

- The message passes through **ntfy.sh**, a public service that is not ours. ntfy.sh, and Google or Apple who deliver it, can read it. You can choose
  to send only "A reminder is due."
- HQ makes a long random name for your messages. It works like a password: who knows it can read them. It is stored encrypted on this PC and is
  never in the log, in a session or on the phone page. *Make a new secret name* replaces it.
- HQ hands the messages over up to 70 hours ahead (at most 20), so the phone rings on time also when this PC is off. When you tick, change or remove a
  reminder, HQ takes the waiting message back. **If this PC has no internet at that moment, it can't**: it tries again, but your phone may still ring,
  also with the old text. The section says so until that time is over. The new text comes as soon as the internet is back.
- In the last 15 seconds before the due time ntfy takes no new message. HQ takes the old one back and sends the new one when it is due.
- A message that could not be sent is one line in the section. It holds up nothing: the reminder still comes on the PC.

Kept in `reminders.json` and `reminder-push.json`, each with a last good copy beside it. 0.24.0 and older leave these files alone and show
no reminders. Messages already handed over still arrive then: switch *Send to my phone* off before you go back.

Code: `src/reminder-dates.js` (dates and the typed line), `src/reminders.js`, `src/reminder-push.js`, `src/renderer/reminders.js`. Check: `npm run test:reminders`.
A dev instance never sends to ntfy.sh: only to a stand-in on this PC (`HQ_DEV_NTFY=http://127.0.0.1:<port>`), or nowhere.

**A worker that stops without a word** (since 0.19.1, `src/idle-note.js`): when a worker the Team Lead started has been idle
for 10 minutes with its card still on *working*, the Team Lead gets one note per stop. No note while something of its own
still runs in the background or it has planned a wake-up (Claude Code lists both when a turn ends), while a message waits for
it, at a prompt, or while it is paused. After an Esc or a resume HQ can't know about background work, and the note says so.

## Search (since 0.17.0)

The field in the top row, or **Ctrl+Shift+F** from anywhere (a terminal, the note editor). It finds text in the whole of
every conversation and in your notes. Escape closes it and the focus goes back where it was.

- **Where it looks**: open tabs, closed sessions, the Assistant, the Team Lead's earlier conversations, and, for those
  that end from 0.17.0 on, tabs closed with their X and conversations before a `/clear`. Open and archived notes. *All*,
  *Sessions* and *Notes* narrow it.
- **What it finds**: what you, Claude, the Team Lead and HQ's automatic notes said. Not: system reminders, subagents, the
  output of tools, summaries after a compaction. Newest first, with the name, who said it and when.
- **Matching**: capital letters don't matter, and a letter typed without its accent also finds the accented one (*tieng
  viet* finds *tiếng Việt*; *tiếng* finds only *tiếng*). Special characters are taken literally. A space also matches a
  line break or a Markdown mark.
- **A click (or ↑ ↓ and Enter) takes you there**: a note opens at the match; a session's tab opens when its terminal still
  holds the text. Otherwise the conversation opens **read only** at that message, over the terminals, with a button to go to
  the tab or to reopen the closed session. Claude Code draws full screen, so a terminal holds little more than what you see on it: the
  read-only view is the usual way. Opening a result never starts a session and never types into one; only those buttons
  do, as a click on the tab or *Reopen closed session* would.
- **Private**: everything stays on this PC, in memory; no index is written to disk. The Keys section is never searched, and
  a stored key's value that slipped into a conversation or a note shows as `[KEY:NAME]` and cannot be found. Of ended
  conversations HQ keeps the name and the session id in `state.json` (the last 400). Conversations Claude Code has
  deleted are not found.
- **How** (`src/search.js`, `src/search-worker.js`): a worker thread reads the conversations the first time you search and
  later only what was added. It ends after 30 minutes without a search, which frees its memory.

## A worker's tab is locked for typing (since 0.22.0)

So a request meant for the Team Lead never lands in a worker. A tab the Team Lead opened has a blue-green strip at the top:
*Worker*, its name, and whether you can type there. When you start to type, nothing reaches the worker; a bar shows *This is a
worker* with what you typed and two buttons:

- **Write to Team Lead** opens the Team Lead's tab and puts the text into its input box, behind what is there already. Not
  sent. If the Team Lead is at a question or not running, the text waits and goes in when its input box is back.
- **Type here anyway** puts the text into this tab's input box, not sent, and unlocks the tab until you go to another tab.

*Throw away* deletes the text; Esc only puts the bar away, your next key brings it back with the text. **Tab** goes from the
terminal to the buttons. Text you leave there is kept while Claude HQ runs, also when the tab is closed and reopened.

- **Kept like text you typed**: Vietnamese input methods, pastes, pictures (Ctrl+V) and dropped files. Enter does nothing. Esc
  and Ctrl+C would stop the worker, so they are locked too.
- **Claude Code's own questions work at once**: permission, trust, choices, plan approval, also the text field of a question.
  Only your own keys go there, HQ adds none. Not taken as an answer: what you are typing when a question comes up, a key within
  0.7 s after it came up, and words a question has no field for; then the bar shows above the question. While it shows your text, Enter alone does not
  answer either: pick an answer with its number or an arrow key first. When HQ cannot read
  the screen, the tab stays locked.
- **Reading is free**: scrolling, Page Up / Down, selecting, copying, the search and HQ's shortcuts.
- **Not locked**: the Team Lead, the Assistant, and every session you opened yourself. This holds after a restart and after
  *Reopen closed session* too.
- What HQ types itself goes in as before, also while your text is kept. The Claude app on your phone is not locked: there a
  session's name starts with *HQ -*. The phone page cannot write to a session at all.
- Code: `src/type-lock.js` (decides), `src/held-text.js` (the kept text), `src/renderer/worker-lock.js` (strip and bar);
  `type lock:` lines in `hq.log`, without any text. Checks: `test/type-lock.test.js`, `npm run test:lock`.

## What HQ types into a session (since 0.15.0)

Worker reports to the Team Lead, messages between sessions, *Ask the Team Lead* and a note's *Send to…* are typed into
the session's input box for you. Each one waits until **the session is idle, its input box is empty, no question is open,
and you have not typed in that tab for 5 s**; HQ looks again every 2 s. So a half-typed prompt stays as it is, and the
messages go in, in order, after you sent or cleared it. A message that has to wait shows as *1 note waiting* on the tab
(the tooltip says why) and as a `typing:` line in `hq.log`. If you start typing in the half second HQ needs to put a
message in, your keys come right after it. Waiting messages are saved (`queues` in `state.json`): after a restart the
Team Lead gets them once it is up, another session when it next starts. Code: `src/typing.js`.

**The Team Lead's messages reach a busy worker between two steps (since 0.18.0).** HQ still never types into a session
that works. But after each round of tool calls Claude Code asks HQ (the `PostToolBatch` hook), and HQ's answer can
carry text for Claude. So a message sent with `send_to_session` goes in at the worker's next step and shows in its
tab as *PostToolBatch says: Message from the Team Lead, handed over by Claude HQ…*. During one long command there is no
step: then it waits for that command, or is typed when the turn ends. Only these messages go this way: not HQ's notes to
the Team Lead, not *Send to…*, and nothing you type. A message longer than about 9,000 characters is typed as before.
- Exactly once: HQ looks in the conversation's file for Claude Code's record of the message and a reply after it. Without
  the record the message is typed later. If Claude was interrupted (Esc), or the conversation compacted, right after it
  arrived, it is sent again and says so.
- The answer to the hook never holds a decision, so it cannot allow or refuse anything. At a permission prompt the message
  waits until you answered. A helper agent inside the session never gets it.
- Code: `src/step-delivery.js`, `src/delivery.js`; `steps:` lines in `hq.log`.

**Who a message is from, and your approvals (since 0.19.2).** Every message the Team Lead sends to a worker says first that it is
from the Team Lead and that you did not type it: typed ones in their first line, handed-over ones in the text around them.
`send_to_session` has `when_idle: true` for a message that passes on your approval: it is never handed over between steps, but
typed once the session is idle, and what was sent after it waits behind it. Claude Code's own safety check decides by itself
and may still refuse the action; then nobody looks for a way around it, you press the button.
An OK you gave once covers that work until it is live: the Team Lead is told not to ask again for each pull request or for
the deploy after the merge, and to paste your message whole and unchanged. Money, on-chain transactions, deleting data and
force pushes are always asked. New conversations get this; sessions already running have to be told.

**No "needs you" while the answer is on its way (since 0.18.0).** While a message for a session waits, what its card asks
is held back: the Team Lead gets no note, and the card, the to-do list, the badges and the phone view do not say it needs
you. It comes out at the end of the turn that handled the message, if the card still says so. It is never lost: when the
message cannot get in for 2 minutes after the session stopped (your own draft in its input box, a session that is not
running after a restart), the note goes out and says that a message still waits and why; during one very long command the
card asks you again after 30 minutes. A permission prompt shows at once, as always. Code: `src/note-hold.js`.

## Closing and reopening

Like Notepad, everything comes back: tabs, their order and names, the active tab, folder roots and expanded
folders, the side panel's section, widths and whether it is collapsed, window size, and the board. Each tab is tied to a Claude session id, and reopening a tab runs
`claude --resume <id>`, so the conversation is restored.

**The X only hides HQ (since 0.13.0).** Closing the window (X or Alt+F4) keeps everything running: HQ goes to its icon
in the tray, next to the clock, and says so once, the first time. Click the icon (or start Claude HQ again) to bring
the window back. If Windows gives HQ no tray icon, the X minimizes the window instead.

**To really quit:** right-click the tray icon > *Quit Claude HQ*, or the ☰ menu at the bottom of the activity bar. HQ
asks first when a session is working, is at a prompt, still has a `keys_run` command running, or is idle while its card says working or blocked (it waits on a
run or on a wake-up, which a quit cancels). Windows shutting down, an installer and `"Claude HQ.exe" --quit` (clean
quit without asking, used by `npm run install:hq`) are never held up by this.

A quit saves everything first, then ends the sessions with every plugin and tool server they started and waits until those
are gone (about 1.5 s; after some seconds without success it quits anyway). Closing or restarting a tab ends them too
(*Restart Claude* in the tab's menu asks first while the session is working). Since 0.23.0 Claude ends by itself when its
terminal closes and gets 2.5 s for it: killed sooner, it left half-written `.claude.json.tmp.…` files in the user folder. A
program a session opened on its own, like a browser, stays. hq.log has a line for each step (`quitting: saving`,
`quitting: saved`, `end tree: 4 sessions, 24 processes; 3 had to be ended`, `quitting: 4 sessions ended in 1208 ms`).
Code: `src/tree-end.js`.

**Running work stops when you quit the app.** The
conversation is kept, but a task that was mid-way needs a nudge ("continue") after reopening. Tabs other than the
active one start when you first click them.

**When a session does not come up** (since 0.23.1). Claude Code updates itself, often half a minute after its first start of
the day. For some seconds its program file is then only a placeholder that Windows refuses to run (error 216), and a session
started just then never came up until somebody clicked its tab. HQ now looks at the file first and waits until the program is back. A start that ends at
once, or that Claude does not report within 20 seconds, is made once more. If that fails too, the Team Lead gets a note with the
session's name, the reason and that the message was not delivered. The message (or a new worker's task) is kept and goes in
when the session starts. Only a session with an empty screen is ended for this. Whatever stands on it may be a question (the first
run, a damaged settings file, a login), so HQ leaves it alone, puts it on your to-do list and tells the Team Lead that it waits for
you. End it there and it stays ended. If it hangs there without a question, only you can start it again: right-click its tab, *Restart
Claude (resume)*; what waited for it goes in then. The Team Lead itself never gets a new conversation because a start failed: HQ tries it once
more, then its tab shows the reason; press Enter to try again, or start a new conversation in the tab's menu. The same when the file of
its conversation is gone from the disk: nothing is started, instead of an empty conversation (since 0.23.2). `send_to_session` says *Not
delivered yet* while the session is not up. `hq.log`: the `start:` lines. Code: `src/start-watch.js`.

## Known limits

- Quitting: when a helper program inside a session ignores the end of its terminal, Claude's last save can still be cut off.
- Keys: a value that a command prints with a colour code inside it, or that is cut off where it was wrapped over a line, is not recognised and not hidden.
- Lessons: after a conversation was resumed and then compacted, HQ may take a lesson for read in full that the session has by title only; `lessons_read` with `all: true` gives everything.
- *Closes by itself when done*: after an Esc or a restart of its Claude, HQ does not know what a worker still runs in the background; if its card says *done*, it is closed all the same.

## Changes

- **0.25.0** *Reminders*: a section under Notes for one-time and repeating reminders, with a Windows notification, a place in the To do list and on the phone page, and if you want a message to your phone through ntfy.
- **0.24.0** *Projects*: a list on the left and a page for each project, on the phone too. *Ready for review* on the Board, in the to-do list and on the phone: finished work that waits only for your yes. A
  notice when the plan's usage limit stops sessions, and one note to the Team Lead about those that do not go on by themselves. Small corrections. Notifications: the same question asked again right after your answer causes its own, and a
  second question at a session's start causes one a minute after your last key if it is still open. The Team Lead: no empty
  conversation either when you switch back to one whose file is gone. A finished worker that your open tab keeps open is
  reported to the Team Lead once after 30 minutes. `keys_run`: the kept text of a command hides the values of all stored keys, one
  warning too many is gone, and "https" as the last word of a stopped command stays. A message waits while a helper agent's step
  may still ask you something.
- **0.23.2** No more Windows notifications about workers that finish, need input or are blocked. A session that waits at a
  question only you can answer still causes one, once per question; the Team Lead and the Assistant as before. Also three
  small corrections for sessions that do not come up: the Team Lead is told the way out when one hangs with something on its
  screen, also when it sends again; Enter in such a tab no longer makes it look at work; the Team Lead is not started with an
  empty conversation when its file is gone from the disk.
- **0.23.1** Sessions woken while Claude Code updated itself no longer stay stopped until you click them: HQ waits for the update,
  tries once more, and tells the Team Lead when a session does not come up or waits for you at a question. A new worker keeps
  its task when a start fails. The Team Lead keeps its conversation: only you start a new one.
- **0.23.0** Commands with keys may take 10 minutes and are never started twice at a time; a cut-off result can be read later. New
  sessions get the lessons on keys, money, deploys and git in full and all others by title, and read less twice; no more
  *check* badges. The Team Lead can read closed sessions and have a busy worker closed once it has finished. Tabs and cards
  show the task, not only the project. To-do items can wait until a day; optional ones are not counted. *Restart Claude* asks
  first while a session works. `hq.log` goes back weeks. The phone page goes on after a refresh that hangs (update the
  small server for that and for *Later*).
- **0.22.0** A worker's tab is locked for typing, so nothing meant for the Team Lead lands there by mistake. A strip shows the
  worker's name; when you type, a bar offers *Write to Team Lead* (brings your text along, not sent) or *Type here anyway*.
  Claude's own questions still take your answer at once.
- **0.21.1** Fewer questions about approvals. An OK you gave once covers that work until it is live: the Team Lead does not
  ask again and passes your message on whole, and workers run merges and scripts in a way that stops less often at a yes/no
  prompt. Money, on-chain transactions, deleting data and force pushes are still always asked. New conversations only.
- **0.21.0** Claude HQ from your phone. Workers with open work show in the Claude app, so you can answer their permission
  prompts there; one *Workers* switch beside the other Remote switches, on from the start. The phone page shows your to-do
  list, notes and plan usage, and a paired phone can tick a to-do, decide a lesson and add a line to a note (☰ > *Phone…*).
  The small server has to be updated for the page.
- **0.20.4** Sessions can write to the Team Lead again. Claude Code keeps the name "Team Lead" for itself, so the lead's
  Claude session is now called *HQ Lead*; in Claude HQ it is still the Team Lead.
- **0.20.3** The search field is directly left of the plan usage, so search, usage, Remote and To do are one group at the
  right end; on a wide screen nothing is far away from the rest. The results open under the field.
- **0.20.2** **To do** is at the right end of the top row, after the Remote switches, and its list opens under the row,
  so the usage and Remote stay in sight and usable beside it. The search starts at the left end.
- **0.20.1** The names on the tabs are readable: a short one in full, a long one with about 12 letters or more.
- **0.20.0** To do, search, plan usage and the Remote switches have a row of their own at the top of the window. The session
  tabs sit below it with their whole row to themselves, so more of them fit.
- **0.19.2** Messages from the Team Lead say plainly that they come from the Team Lead, not from you. One that passes on your
  approval waits until the worker is idle and is typed. If Claude Code refuses the action all the same, you press the button.
- **0.19.1** A worker that stops with its card still on "working" no longer goes unnoticed: the Team Lead is told once when it
  has been idle for 10 minutes.
- **0.19.0** Your to-do list is a drawer on the right, opened with the **To do** button or Ctrl+Shift+6 from any tab. ✕ removes
  what you don't want to do, also what a card asks, and the Team Lead is told. Optional items come last. Quitting HQ takes
  about 1.5 s instead of 5 to 20. Closing, restarting or quitting also ends the plugin and tool servers a session started.
- **0.18.0** A busy worker gets the Team Lead's messages at its next step instead of when it stops, and shows them in its
  tab. No more false *needs you* while a message that may answer it is still on its way.
- **0.17.0** Search in all sessions and notes: the field above the board or Ctrl+Shift+F. A click on a result takes you
  there, or opens the conversation read only when it is no longer on screen or the session is closed. The Team Lead is
  also told, once, when a worker's card asks you for something while the worker goes on working.
- **0.16.0** Your to-do list at the top of the Team Lead tab: items from the Team Lead with a checkbox, what board cards
  need from you, and every session that waits for your answer, with a button that opens it.
- **0.15.0** HQ's own messages never mix with what you are typing: they wait until the session's input box is empty,
  with a *1 note waiting* hint on the tab, and none is lost in a restart.
- **0.14.0** Remote Control for the Assistant, with its own switch next to the Team Lead's. Turning Remote Control off
  works again with Claude Code 2.1.346, which words its panel differently (HQ left that panel open before).
- **0.13.1** The Assistant: a session that works for you directly (tab menu), pinned under the Team Lead, with access to
  your open note.
- **0.13.0** The window's X hides HQ to a tray icon instead of quitting; quitting is in the tray menu and the ☰ menu,
  and asks first while sessions are busy.

## How it works

| Piece | File |
|---|---|
| Electron main: state, ptys (`@lydell/node-pty`), local server | `src/main.js` |
| The Assistant role, who may add to notes | `src/roles.js` |
| Remote Control for the Team Lead, the Assistant and the workers | `src/remotes.js` (which tabs), `src/worker-remote.js` (when a worker), `src/remote.js` (one tab), `src/remote-switch.js` (presses: two clicks to turn off, the wake guard, where each came from); read on the tab's headless screen (`src/screen.js`) |
| Typing locked in a worker's tab: what is kept, what counts as an answer | `src/type-lock.js`, `src/held-text.js`; strip and bar in `src/renderer/worker-lock.js` |
| No key into a prompt: which hook comes before one, and the answer that waits | `src/step-gate.js` |
| The X hides to the tray, quitting asks first | `src/closing.js` |
| Phone page: sending it and asking for presses / what a phone may do, pairing / what it shows | `src/phone.js` / `src/phone-actions.js` / `src/phone-data.js`; the server and the page are in `phone-view/`, the Phone window is `src/renderer/phone.js` |
| Prompts: lead/worker system prompt, MCP instructions, worker brief | `src/prompts.js` |
| Notes storage (`.md` files, archive, auto-tick) | `src/notes.js` |
| Playbook lessons (propose / approve / inject / promote) | `src/lessons.js` |
| What a conversation has of the lessons already | `src/lesson-memory.js` |
| Finding a session by name or id, open or closed | `src/session-find.js` |
| Closing a worker once it has finished | `src/close-when-done.js` |
| Projects: which folders belong together; what a page shows; the list and the page | `src/projects.js`, `src/project-view.js`, `src/renderer/projects.js` |
| Decisions and documents on a project's page | `src/decisions.js`, `src/project-files.js` |
| Ready for review; reading pull requests from GitHub | `src/ready.js`, `src/github.js` |
| Sessions stopped by the plan's usage limit | `src/plan-limit.js` |
| A session that does not come up; waiting for an update of Claude Code | `src/start-watch.js`; is `claude.exe` a program: `src/claude-bin.js` |
| `hq.log`: what goes in, how large it gets | `src/log.js` |
| Running register (pieces, status history, first-start seed `running-seed.json`) | `src/running.js` |
| Keys (encrypted store, `keys_run`, hiding values in output) | `src/keys.js`; what runs, the last results and who was told: `src/key-runs.js`; how long a session's call may take and whether its answer went out: `src/hq-call.js` |
| Plan usage meter: parsing Claude Code's `get_usage` answer and what the bar shows (main and page) | `src/usage.js` |
| Plan usage meter: asking a short-lived `claude -p` for it over stream-json | `src/usage-read.js` |
| Paste timing in `hq.log`, clipboard helper (owner, formats, Keys copy / clear) | `src/paste.js` |
| Reading other sessions' transcripts (`~/.claude/projects/*/<id>.jsonl`) | `src/transcripts.js` |
| UI: activity bar and side panel layout, tree, tabs, xterm.js terminals, board, notes editor (`editor.js`), Notes (`notes.js`), Playbook (`playbook.js`), Running (`running.js`), Keys (`keys.js`) | `src/renderer/` |

Each session is launched with:
- `--session-id <uuid>` the first time, `--resume <uuid>` afterwards
- `--mcp-config` pointing to the app's local MCP server (`hq`, 127.0.0.1, random port). Since 0.11.0 each tab has
  its own bearer token (an HMAC of a secret the app makes at every start and keeps only in memory, and the tab id)
  that works only on that tab's own URL, for MCP and hooks alike. A session using its own token cannot speak as
  another tab. This raises the bar, it does not close it: the token sits in the tab's `mcp.json` and `settings.json`,
  which any program running as the same Windows user can read, including a session allowed to read files outside
  its folder. Hooks may only set a session id that is a UUID and a transcript path under `~/.claude/projects`.
  The Team Lead's messages to a busy session go into HQ's answer to its `PostToolBatch` hook (since 0.18.0): only that
  session's own token gets an answer, with text HQ took from its own queue, never with a decision.
  Text HQ types into a session is cleaned of control characters and is typed only while the session is idle; the
  Enter after it is withheld if a prompt came up meanwhile. A session that went quiet without a Stop hook (Esc
  mid-turn) counts as idle only when its screen shows the empty input box, and never right after the manager
  answered an approval with a key until Claude moves on (a question with several steps stays open). There, Claude's
  grey example text and suggestions do not count as text in the box, and the Enter goes only when the box shows HQ's
  own message (also when it wraps over several rows) (since 0.11.1).
  Tools: `board_update`, `list_sessions`, `read_session`, `notes_list`, `notes_read` (read-only), `lessons_read`, `propose_lesson`, `running_list`, `running_upsert`, `running_remove`, `announce_restart` for everyone, and `list_projects`, `spawn_session`, `send_to_session`, `close_session`, `clear_card`,
  `lessons_pending`, `lessons_decide`, `lessons_update`, `notes_append` for the Team Lead only. They are pre-allowed with `--allowedTools mcp__hq__*`. Nothing else is pre-approved: your normal
  permission settings apply.
- `--remote-control "<name>"` while its Remote switch is on: the Team Lead, the Assistant, and a worker that has open work
- `--model` / `--effort` when the Team Lead chose them for a worker (the Team Lead itself: `opus`, `high`)
- `--settings` with hooks (SessionStart via `curl.exe`, the rest as HTTP hooks) that report working / waiting / needs-approval,
  and `advisorModel` when the advisor is switched on or off for that tab
- `--append-system-prompt-file` (the tab's `system-prompt.md`) explaining the team, the board and the approved Playbook lessons for its folder

App data (state, per-session config, `hq.log`) lives in `%APPDATA%\Claude HQ`. Notes are plain `.md` files in
`%APPDATA%\Claude HQ\notes` (archived ones in `notes\archive`; `notes\index.json` keeps the tab order, the active
note and cursor positions). A `.md` file you drop into that folder shows up as a note on the next start.
Playbook lessons are in `%APPDATA%\Claude HQ\lessons.json` (the pending and approved ones, and how many were approved since the last compaction), and the approved
ones are mirrored to `playbook.md` in the same folder for reading. The Running register is `running.json` in the same
folder (a damaged file is kept aside as `running.json.bad-<time>`, never silently replaced).

**Developers: read [CLAUDE.md](CLAUDE.md) first.** It holds this repo's rules (line endings, CSS scoping, secrets,
testing Claude's terminal, clipboard, transcripts, installing) and points to the scripts that do the risky steps:
`npm run dev:hidden` / `npm run dev:cmd` (hidden dev instance, screenshots, stop with leftover check), `npm run
install:hq` (install a build over the running HQ: busy check, `announce_restart`, clean relaunch, grey-text and
auto-resume check), `npm run test:ui` (text wraps at the narrowest width with copies of the real data), `npm run test:todo` (the to-do drawer
with real clicks and keys), `npm run test:projects` (the project list and page), `npm run test:reminders` (reminders and their push messages, with a stand-in for ntfy.sh), `npm run test:top` (the top row at many window sizes), `npm run test:phone` (the phone page the whole way),
`scripts/capture-walk.js` (Claude's real cursor walk) and the test helpers in `test/helpers/`.

Dev: set `HQ_DEV=1` to run a separate dev instance with its **own data folder** (`%APPDATA%\Claude HQ Dev`, or
`HQ_DATA_DIR`), so it never touches the installed app's tabs, board or notes and has its own single-instance lock. It
also enables a control file (`<data folder>\dev-cmd.json`) for scripted testing: `shot`, `ask`, `send`, `raw`, `js`,
`dump`, `activate`, `new`, `quit`, `cdp` (calls to Chromium's own debugger, e.g. an input method: `{"type":"cdp","calls":[{"method":"Input.imeSetComposition","params":{…}}]}`), `size` (window width / height), `rcscreen` (what the Remote switch reads on the
lead's screen, to `rcscreen.json`; `"tab":"…"` for a worker), `search` (`{"type":"search","q":"…"}`, `{"stats":true}` or `{"stop":true}`, to `search-out.json`), `power` (a fake power event such as `{"type":"power","name":"resume"}`), `remclock` (the reminders' clock: `{"type":"remclock","at":"2026-12-30T09:00"}`), `tick` (the to-do drawer's checkbox: `{"type":"tick","text":"…","on":false}`, or its ✕ with `"what":"remove"`), `prompt` (a made-up waiting prompt, only shown: `{"type":"prompt","tab":"…","text":"…","options":["1. Yes"]}`, gone again without `text`), `media` (as if Windows said so: `{"type":"media","features":{"prefers-reduced-motion":"reduce"}}`; `HQ_DEV_IDLE_NOTE=20` = seconds instead of 10 minutes before the Team Lead hears of an idle worker whose card says working; `HQ_DEV_PROMPT_TELL=6` = seconds before the Team Lead hears about a waiting prompt), `idle` (a fake "seconds since the PC was last used" for auto-resume, `{"type":"idle","sec":0}`; `"sec":null` = real; `HQ_DEV_IDLE=0` sets it from the start; since 0.12.2 it only shows in the log line, to prove it no longer blocks), `focus` (a fake "HQ's window has the focus", `{"type":"focus","on":true}`, `null` = real; a hidden window never has it), and for auto-resume tests the variables `HQ_DEV_RESUME_DELAY` (seconds before its first look), `HQ_DEV_RESUME_WAIT` (seconds instead of 30 minutes) and `HQ_DEV_LEAD_CHEAP=1` (the test Team Lead on sonnet, low effort), plus real input with `type`, `key`, `click`, `move`. When starting it from inside a
Claude session, clear the Claude environment variables (`CLAUDECODE` and friends) first. Ctrl+Shift+I opens DevTools.
Unit tests (plain Node, made-up data in temp folders): `node --test` in the repo folder.

**Testing without stealing the manager's focus** (since 0.5.1; the manager may be in a full-screen game):
- A dev instance (`HQ_DEV=1`) is **never shown**: its window stays hidden, never takes the focus and pops no Windows
  notifications. Everything in the control file works on the hidden window (`shot` captures it, `click` / `key` /
  `type` / `move` / `js` / `size` reach the page, terminals render). The caret is not drawn in shots because the window
  has no focus, which is expected. Set `HQ_DEV_SHOW=1` as well only if you need to watch it: it is then shown without
  being activated. Never call `focus()`, `show()`, `maximize()` or `restore()` on the window from a test.
- Give each test instance its own `HQ_DATA_DIR` (e.g. in your scratchpad), so it does not collide with another
  worker's dev instance, and never copy the installed app's data folder: it would resume the manager's real sessions.
- To test the packaged app: `npx electron-builder --win --dir`, then run `dist\win-unpacked\Claude HQ.exe` with
  `HQ_DEV=1` and its own `HQ_DATA_DIR`. Stop it with the `quit` command or by its PID, never by image name (the
  installed app has the same name). Testing `--background` itself needs `HQ_DEV` unset (the dev path hides the window
  anyway). A minimized test window shows on the taskbar, so close it quickly.
- Proof that nothing took the focus: poll `GetForegroundWindow` (user32) through the whole launch and log every change;
  `hq.log` also says *window created* (with the mode), *window focused* and *window restored*. In a dev instance,
  *main stalled N ms* lines show when the main process (which also routes input to the page) was busy.
