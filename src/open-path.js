// Ctrl+click on a path printed in a terminal (or a pasted file's path): what Claude HQ does with it.
// Only folders and a short list of harmless kinds (text, markdown, images, PDF, audio and video) are opened with
// their default app. Everything else (programs, scripts, shortcuts, installers, Office files with macros, disk
// images, help files…) is only shown in Explorer, never run. An allow-list, so an unusual runnable type can not slip
// through the way it could past a list of known-dangerous ones.
const path = require('path');

const OPEN_EXT = new Set([
  // text
  'txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'jsonl',
  // images
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'tif', 'tiff', 'heic',
  // documents
  'pdf',
  // audio and video (screen recordings are pasted as paths)
  'mp4', 'mov', 'webm', 'mkv', 'avi', 'mp3', 'wav', 'm4a', 'ogg', 'flac',
]);

// 'open' (default app / Explorer for a folder) or 'reveal' (select it in Explorer)
function openAction(p, isDir) {
  if (isDir) return 'open';
  const base = path.basename(String(p));
  // a trailing dot or space is dropped by Windows ("a.exe." runs a.exe): such names are never opened
  if (/[. ]$/.test(base) || base.includes(':')) return 'reveal';
  const ext = path.extname(base).slice(1).toLowerCase();
  return OPEN_EXT.has(ext) ? 'open' : 'reveal';
}

module.exports = { openAction, OPEN_EXT };
