# Claude HQ

A desktop home for a team of Claude Code sessions. Folder tree on the left, Claude sessions as tabs in the
middle (real terminals, like VS Code's), a manager's board on the right. Every session is the real `claude`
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

## Using it

- **Folder tree**: click a folder to select or expand it. Double-click it, or right-click > *New Claude session here*, or press
  Ctrl+Shift+T, to open a session in that folder. Double-click a file to open it (scripts and programs are only revealed, never run). The number badge counts the sessions in that folder.
- **Tabs**: one Claude session each. Drag to reorder, double-click to rename, middle-click or Ctrl+Shift+W to close,
  Ctrl+Tab to cycle. The dot shows live state: blue pulsing = working, green = waiting for you,
  amber pulsing = needs your approval in the terminal, hollow = paused, red = stopped (press Enter to resume).
- **Terminal**: drop files from Explorer or the tree to insert their paths (quoted if needed). Ctrl+click a path or URL
  to open it. Ctrl+C copies a selection, Ctrl+V pastes (an image on the clipboard goes to Claude), Shift+Enter inserts a newline.
- **Board**: one card per session, grouped *Needs you / Working / Waiting / Done*. Sessions write their own cards
  in plain language through the `hq` MCP tools, and hooks keep the live state accurate. Click a card to jump to its tab.
  You get a Windows notification when a session needs approval or input, or finishes while the app is in the background.
- **Team Lead** (★, always the first tab, rooted at your first code root): type into *Ask the Team Lead* on the board.
  The lead finds the right project folder(s), opens a worker session per folder with a full brief, and reports back.
  When a worker it assigned finishes or gets stuck, HQ types an automatic note into the lead, so it never polls.

## Closing and reopening

Like Notepad, everything comes back: tabs, their order and names, the active tab, folder roots and expanded
folders, panel widths, window size, and the board. Each tab is tied to a Claude session id, and reopening a tab runs
`claude --resume <id>`, so the conversation is restored. **Running work stops when you close the app.** The
conversation is kept, but a task that was mid-way needs a nudge ("continue") after reopening. Tabs other than the
active one start when you first click them.

## How it works

| Piece | File |
|---|---|
| Electron main: state, ptys (`@lydell/node-pty`), local server | `src/main.js` |
| Prompts: lead/worker system prompt, MCP instructions, worker brief | `src/prompts.js` |
| Reading other sessions' transcripts (`~/.claude/projects/*/<id>.jsonl`) | `src/transcripts.js` |
| UI: tree, tabs, xterm.js terminals, board | `src/renderer/` |

Each session is launched with:
- `--session-id <uuid>` the first time, `--resume <uuid>` afterwards
- `--mcp-config` pointing to the app's local MCP server (`hq`, 127.0.0.1, random port, bearer token).
  Tools: `board_update`, `list_sessions`, `read_session` for everyone, and `list_projects`, `spawn_session`, `send_to_session`
  for the Team Lead. They are pre-allowed with `--allowedTools mcp__hq__*`. Nothing else is pre-approved: your normal
  permission settings apply.
- `--settings` with hooks (SessionStart via `curl.exe`, the rest as HTTP hooks) that report working / waiting / needs-approval
- `--append-system-prompt` explaining the team and the board

App data (state, per-session config, `hq.log`) lives in `%APPDATA%\Claude HQ`.

Dev: set `HQ_DEV=1` to enable a control file (`%APPDATA%\Claude HQ\dev-cmd.json`) used for scripted testing
(screenshots, sending text, running JS in the window). Ctrl+Shift+I opens DevTools.
