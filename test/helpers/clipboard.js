// withSavedClipboard(fn): saves everything on the Windows clipboard (text, HTML, RTF, image, files), runs fn, and puts
// it all back, also when fn throws. Use it around any test that puts test data on the clipboard: the manager's
// clipboard may hold an image or files, not only text. (scripts/clipboard.ps1 does the work.)
// To test pasting a clipboard IMAGE, produce it the way the source app does (WinRT Clipboard.SetContent with a
// bitmap, as the Snipping Tool does), never a ready-made file: CLAUDE.md "Clipboard".
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PS1 = path.join(__dirname, '..', '..', 'scripts', 'clipboard.ps1');
function ps(action, dir) {
  // -STA: the clipboard needs a single-threaded apartment
  return execFileSync('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', PS1, action, ...(dir ? ['-Dir', dir] : [])],
    { encoding: 'utf8', windowsHide: true }).trim();
}
async function withSavedClipboard(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-clip-'));
  ps('save', dir);
  try { return await fn(); } finally {
    ps('restore', dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
module.exports = { withSavedClipboard, clipboardFormats: () => ps('formats').split(/\r?\n/).filter(Boolean) };
