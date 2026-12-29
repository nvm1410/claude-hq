const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('hq', {
  init: () => ipcRenderer.invoke('init'),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onData: (fn) => ipcRenderer.on('pty:data', (_e, id, d) => fn(id, d)),
  listDir: (p) => ipcRenderer.invoke('fs:list', p),
  ensure: (id, cols, rows) => ipcRenderer.send('pty:ensure', id, cols, rows),
  input: (id, data) => ipcRenderer.send('pty:input', id, data),
  lockPress: (id, which) => ipcRenderer.send('lock:press', id, which), // a worker's tab: 'lead', 'here' or 'drop'
  onLockView: (fn) => ipcRenderer.on('lock:view', (_e, id, v) => fn(id, v)),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  newTab: (cwd, opts) => ipcRenderer.invoke('tab:new', cwd, opts),
  closeTab: (id) => ipcRenderer.send('tab:close', id),
  activate: (id) => ipcRenderer.send('tab:activate', id),
  rename: (id, name) => ipcRenderer.send('tab:rename', id, name),
  setAssistant: (id, on) => ipcRenderer.send('tab:assistant', id, on),
  restart: (id) => ipcRenderer.send('tab:restart', id),
  moveTab: (id, to) => ipcRenderer.send('tab:move', id, to),
  askLead: (text) => ipcRenderer.send('lead:ask', text),
  todoLater: (id, day) => ipcRenderer.invoke('todo:later', id, day), // day: '2027-01-31', or '' for now
  remind: (what, ...args) => ipcRenderer.invoke('remind:do', what, ...args), // reminders: add, update, finish, later, skip, ... (REMIND in main.js)
  onShowSection: (cb) => ipcRenderer.on('section:show', (_e, k) => cb(k)),
  todoDo: (what, id, on, text) => ipcRenderer.invoke('todo:do', what, id, on, text), // what: tick, remove, skip
  restoreLead: () => ipcRenderer.send('lead:restore'),
  newLead: () => ipcRenderer.send('lead:new'),
  previousLead: () => ipcRenderer.send('lead:previous'),
  remotePress: (which, info) => ipcRenderer.send('remote:press', which, info),
  onPtyReset: (fn) => ipcRenderer.on('pty:reset', (_e, id) => fn(id)),
  setUi: (patch) => ipcRenderer.send('ui:set', patch),
  addRoot: () => ipcRenderer.invoke('roots:add'),
  removeRoot: (p) => ipcRenderer.send('roots:remove', p),
  clearCard: (id) => ipcRenderer.send('board:clear', id),
  dismissResume: () => ipcRenderer.send('resume:dismiss'),
  reopenClosed: (id) => ipcRenderer.send('closed:reopen', id),
  clearClosed: (id) => ipcRenderer.send('closed:clear', id),
  projectLook: (id) => ipcRenderer.send('project:look', id), // its page is open: read GitHub and the disk for it
  openPath: (p) => ipcRenderer.send('open:path', p),
  reveal: (p) => ipcRenderer.send('open:reveal', p),
  openUrl: (u, from) => ipcRenderer.send('open:url', u, from),
  clipRead: () => ipcRenderer.invoke('clip:read'),
  clipHasImage: () => ipcRenderer.invoke('clip:hasImage'),
  clipWrite: (t) => ipcRenderer.send('clip:write', t),
  savePastedImage: (name, bytes) => ipcRenderer.invoke('paste:image', name, bytes),
  clipKind: (trace) => ipcRenderer.invoke('clip:kind', trace),
  clipRecording: () => ipcRenderer.invoke('clip:recording'),
  pasteMarks: (id, marks) => ipcRenderer.send('paste:marks', id, marks),
  pasteNote: (text) => ipcRenderer.send('paste:note', text),
  pasteStart: (info) => ipcRenderer.send('paste:start', info),
  pasteWatch: (traceId, tabId) => ipcRenderer.send('paste:watch', traceId, tabId),
  nativePaste: () => ipcRenderer.send('clip:nativePaste'),
  saveClipboardImage: (name, traceId) => ipcRenderer.invoke('paste:clipImage', name, traceId),
  // closing: the X hides to the tray; a real quit may need a confirm (main asks, the page shows it and answers)
  onQuitAsk: (fn) => ipcRenderer.on('quit:ask', (_e, t) => fn(t)),
  quitReply: (what) => ipcRenderer.send('quit:reply', what),
  quitApp: () => ipcRenderer.send('app:quit'),
  hideApp: () => ipcRenderer.send('app:hide'),
  devtools: () => ipcRenderer.send('devtools'),
  usageRefresh: () => ipcRenderer.send('usage:refresh'), // the plan usage meter: read it again now
  // notes
  notesInit: () => ipcRenderer.invoke('notes:init'),
  notesSet: (id, text) => ipcRenderer.send('notes:set', id, text),
  notesCursor: (id, pos) => ipcRenderer.send('notes:cursor', id, pos),
  notesActive: (id) => ipcRenderer.send('notes:active', id),
  notesMove: (id, to) => ipcRenderer.send('notes:move', id, to),
  notesCreate: (title) => ipcRenderer.invoke('notes:create', title),
  notesRename: (id, title) => ipcRenderer.invoke('notes:rename', id, title),
  notesArchive: (id) => ipcRenderer.invoke('notes:archive', id),
  notesRestore: (id) => ipcRenderer.invoke('notes:restore', id),
  notesDelete: (id) => ipcRenderer.invoke('notes:delete', id),
  runningUpsert: (p) => ipcRenderer.invoke('running:upsert', p),
  runningRemove: (id) => ipcRenderer.invoke('running:remove', id),
  runningAsk: (id) => ipcRenderer.send('running:ask', id || null),
  notesClearArchived: () => ipcRenderer.invoke('notes:clearArchived'),
  notesCapture: (text) => ipcRenderer.invoke('notes:capture', text),
  notesSend: (target, text) => ipcRenderer.invoke('notes:send', target, text),
  onNotesTick: (fn) => ipcRenderer.on('notes:tick', (_e, tabId, at) => fn(tabId, at)),
  // the Team Lead's notes_append: main asks, the renderer appends to the open note and answers
  onNotesAppend: (fn) => ipcRenderer.on('notes:append', async (_e, id, p) => {
    let r; try { r = await fn(p); } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    ipcRenderer.send('renderer:answer', id, r);
  }),
  // a line added on the phone: main asks, the renderer puts it at the end of that note and answers
  onNotesPhone: (fn) => ipcRenderer.on('notes:phone', async (_e, id, p) => {
    let r; try { r = await fn(p); } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    ipcRenderer.send('renderer:answer', id, r);
  }),
  phonePair: (on) => ipcRenderer.invoke('phone:pair', on),
  phoneRemove: (id) => ipcRenderer.invoke('phone:remove', id),
  // search: conversations and notes (src/search.js)
  search: (q, opts) => ipcRenderer.invoke('search:run', q, opts),
  searchPage: (key, i, dir) => ipcRenderer.invoke('search:page', key, i, dir),
  // playbook
  lessonPropose: (p) => ipcRenderer.invoke('lessons:propose', p),
  lessonUpdate: (id, patch) => ipcRenderer.invoke('lessons:update', id, patch),
  lessonStatus: (id, status) => ipcRenderer.invoke('lessons:status', id, status),
  lessonPromote: (id) => ipcRenderer.invoke('lessons:promote', id),
  lessonAskMerge: () => ipcRenderer.send('lessons:askMerge'),
  boardFeedback: (id, kind) => ipcRenderer.send('board:feedback', id, kind),
  // keys: a value only ever comes back from keysReveal (one key, on the manager's click)
  keysSet: (p) => ipcRenderer.invoke('keys:set', p),
  keysRemove: (name) => ipcRenderer.invoke('keys:remove', name),
  keysSeen: () => ipcRenderer.invoke('keys:seen'),
  keysReveal: (name) => ipcRenderer.invoke('keys:reveal', name),
  keysCopy: (name) => ipcRenderer.invoke('keys:copy', name),
  pathForFile: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
});
