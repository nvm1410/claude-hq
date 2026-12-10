param([ValidateSet('save', 'restore', 'formats')][string]$Action, [string]$Dir)
# Save everything on the Windows clipboard to a folder, and put it back later (test/helpers/clipboard.js wraps this).
# Use it around any test that puts test data on the clipboard: the manager's clipboard may hold an image or files,
# not only text. Saved: text, HTML, RTF, an image (PNG, with its alpha), a file list, and the list of formats seen.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$ErrorActionPreference = 'Stop'
$CB = [System.Windows.Forms.Clipboard]
function Get-Formats { $o = $CB::GetDataObject(); if ($o) { $o.GetFormats() } else { @() } }
if ($Action -eq 'formats') { (Get-Formats) -join "`n"; exit 0 }
if (-not $Dir) { throw 'need -Dir' }
if ($Action -eq 'save') {
  New-Item -ItemType Directory -Force $Dir | Out-Null
  Get-ChildItem $Dir -File | Remove-Item -Force
  (Get-Formats) -join "`n" | Set-Content -Path (Join-Path $Dir 'formats.txt') -Encoding utf8
  if ($CB::ContainsText([System.Windows.Forms.TextDataFormat]::UnicodeText)) { [IO.File]::WriteAllText((Join-Path $Dir 'text.txt'), $CB::GetText([System.Windows.Forms.TextDataFormat]::UnicodeText), [Text.Encoding]::UTF8) }
  if ($CB::ContainsText([System.Windows.Forms.TextDataFormat]::Html)) { [IO.File]::WriteAllText((Join-Path $Dir 'html.txt'), $CB::GetText([System.Windows.Forms.TextDataFormat]::Html), [Text.Encoding]::UTF8) }
  if ($CB::ContainsText([System.Windows.Forms.TextDataFormat]::Rtf)) { [IO.File]::WriteAllText((Join-Path $Dir 'rtf.txt'), $CB::GetText([System.Windows.Forms.TextDataFormat]::Rtf), [Text.Encoding]::UTF8) }
  if ($CB::ContainsImage()) { $img = $CB::GetImage(); $img.Save((Join-Path $Dir 'image.png'), [System.Drawing.Imaging.ImageFormat]::Png); $img.Dispose() }
  if ($CB::ContainsFileDropList()) { $CB::GetFileDropList() | Set-Content -Path (Join-Path $Dir 'files.txt') -Encoding utf8 }
  'saved: ' + ((Get-ChildItem $Dir -File | ForEach-Object { $_.Name }) -join ', ')
  exit 0
}
# restore: one data object with every saved format, kept after this process ends
$o = New-Object System.Windows.Forms.DataObject
$any = $false
$t = Join-Path $Dir 'text.txt'; if (Test-Path $t) { $o.SetText([IO.File]::ReadAllText($t, [Text.Encoding]::UTF8), [System.Windows.Forms.TextDataFormat]::UnicodeText); $any = $true }
$t = Join-Path $Dir 'html.txt'; if (Test-Path $t) { $o.SetText([IO.File]::ReadAllText($t, [Text.Encoding]::UTF8), [System.Windows.Forms.TextDataFormat]::Html); $any = $true }
$t = Join-Path $Dir 'rtf.txt'; if (Test-Path $t) { $o.SetText([IO.File]::ReadAllText($t, [Text.Encoding]::UTF8), [System.Windows.Forms.TextDataFormat]::Rtf); $any = $true }
$t = Join-Path $Dir 'image.png'; if (Test-Path $t) { $bytes = [IO.File]::ReadAllBytes($t); $img = [System.Drawing.Image]::FromStream((New-Object IO.MemoryStream(, $bytes))); $o.SetImage($img); $any = $true }
$t = Join-Path $Dir 'files.txt'; if (Test-Path $t) { $sc = New-Object System.Collections.Specialized.StringCollection; Get-Content $t -Encoding utf8 | Where-Object { $_ } | ForEach-Object { [void]$sc.Add($_) }; $o.SetFileDropList($sc); $any = $true }
if ($any) { $CB::SetDataObject($o, $true, 5, 100) } else { $CB::Clear() }
'restored: ' + ((Get-Formats) -join ', ')
