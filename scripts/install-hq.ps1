param([string]$Version, [string]$Installer, [string]$Log)
# Started by scripts/install.js through WMI (outside HQ's process tree and the calling shell's job, so it survives both). Closes Claude HQ, runs
# the installer silently into the folder HQ is installed in, relaunches HQ without the Claude shell's variables, then
# checks hq.log: does a tab draw grey text ("colours:" line), and did auto-resume type its note into the Team Lead.
$ErrorActionPreference = 'Continue'
$data = Join-Path $env:APPDATA 'Claude HQ'
function Write-Log($m) { Add-Content -Path $Log -Encoding utf8 -Value ("{0:HH:mm:ss} {1}" -f (Get-Date), $m) }
Set-Content -Path $Log -Encoding utf8 -Value "Claude HQ $Version install $(Get-Date -Format o)"
$reg = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | Get-ItemProperty | Where-Object { $_.DisplayName -like 'Claude HQ*' } | Select-Object -First 1
$dir = if ($reg -and $reg.InstallLocation) { $reg.InstallLocation.TrimEnd('\') } else { Join-Path $env:LOCALAPPDATA 'Programs\Claude HQ' }
Write-Log "installed version $($reg.DisplayVersion) in $dir"
Start-Sleep -Seconds 30   # time for the calling session to finish its reply
# the installed HQ's processes, by their executable path (CIM: Get-Process .Path came back empty in a process
# started through WMI, so 0.12.4's install closed nothing itself and the installer had to close HQ)
function Get-HqProcs { Get-CimInstance Win32_Process -Filter "Name='Claude HQ.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase) } }
$procs = @(Get-HqProcs)
$all = @(Get-CimInstance Win32_Process -Filter "Name='Claude HQ.exe'")
Write-Log ("closing: " + (($procs | ForEach-Object { $_.ProcessId }) -join ',') + " (Claude HQ.exe running: $($all.Count))")
# since 0.13.0 a running HQ quits cleanly when asked (it saves, and takes its tray icon away); an older one does not
# know --quit and would bring its window up instead, so it is only asked from that version on
$old = $null
if ($procs.Count -and [version]::TryParse([string]$reg.DisplayVersion, [ref]$old) -and $old -ge [version]'0.13.0') {
  Start-Process -FilePath "$dir\Claude HQ.exe" -ArgumentList '--quit' -WindowStyle Hidden
  for ($i = 0; $i -lt 30 -and @(Get-HqProcs).Count; $i++) { Start-Sleep -Milliseconds 500 }
  $procs = @(Get-HqProcs)
  Write-Log $(if ($procs.Count) { "asked HQ to quit, still running after 15 s: ending it" } else { "HQ quit by itself" })
}
foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
for ($i = 0; $i -lt 40 -and @(Get-HqProcs).Count; $i++) { Start-Sleep -Milliseconds 500 }
Start-Sleep -Seconds 3
$p = Start-Process -FilePath $Installer -ArgumentList '/S', "/D=$dir" -Wait -PassThru
Write-Log "installer exit $($p.ExitCode)"
$reg = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | Get-ItemProperty | Where-Object { $_.DisplayName -like 'Claude HQ*' } | Select-Object -First 1
Write-Log "registered version now: $($reg.DisplayVersion)"
if ($reg.DisplayVersion -ne $Version) { Write-Log "RESULT: FAILED, the installed version is not $Version" }
Start-Sleep -Seconds 3
# none of the Claude shell's variables may reach the relaunched HQ (install.js already left them out; checked again)
$drop = 'NO_COLOR','FORCE_COLOR','AI_AGENT','PYTHONIOENCODING','GIT_EDITOR','GIT_ASKPASS','GIT_TERMINAL_PROMPT','GCM_INTERACTIVE',
  'GIT_CONFIG_PARAMETERS','GIT_CONFIG_SYSTEM','COREPACK_ENABLE_AUTO_PIN','TMPDIR','TMPPREFIX','TRACEPARENT','BUN_OPTIONS','ELECTRON_RUN_AS_NODE'
foreach ($k in (Get-ChildItem Env: | Where-Object { $_.Name -like 'CLAUDE*' -or $drop -contains $_.Name } | ForEach-Object { $_.Name })) { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
$since = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss')
Start-Process -FilePath "$dir\Claude HQ.exe" -ArgumentList '--background'
Write-Log "relaunched (UTC $since)"
# up to 35 minutes: auto-resume waits up to 30 for an idle Team Lead
$colour = $null; $resume = $null
for ($i = 0; $i -lt 420 -and -not ($colour -and $resume); $i++) {
  Start-Sleep -Seconds 5
  $lines = Get-Content (Join-Path $data 'hq.log') -Encoding utf8 -ErrorAction SilentlyContinue | Where-Object { $_.Length -ge 19 -and $_.Substring(0, 19) -ge $since }
  if (-not $colour) { $colour = $lines | Where-Object { $_ -match ' colours: ' } | Select-Object -First 1; if ($colour) { Write-Log "hq.log: $colour" } }
  if (-not $resume) { $resume = $lines | Where-Object { $_ -match 'auto-resume: (typing the note|note not typed|no note)' } | Select-Object -First 1; if ($resume) { Write-Log "hq.log: $resume" } }
  foreach ($w in ($lines | Where-Object { $_ -match 'started from a Claude Code shell|Could not start' })) { if (-not ($script:seen -contains $w)) { $script:seen += ,$w; Write-Log "hq.log: $w" } }
}
Write-Log ("RESULT: grey text " + $(if (-not $colour) { 'UNKNOWN (no colours line)' } elseif ($colour -match 'draws colour') { 'ok' } else { 'NOT SHOWN' }) +
  "; auto-resume " + $(if (-not $resume) { 'no line yet' } elseif ($resume -match 'typing the note') { 'note typed' } else { 'NOT typed' }))
Write-Log "done"
