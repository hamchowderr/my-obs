# my-obs presence watcher (Windows). Covers Claude work that runs no local hooks:
# the Claude Desktop app (chat, Code tab, Projects threads) and claude.ai in a browser.
# Every 15 s: if a Claude window is in the foreground and keyboard or mouse input
# happened in the last 2 minutes, tell rec.mjs. rec.mjs keeps recording until
# idle_minutes after the last such moment.
# It also reports which programs hold the microphone, so rec.mjs can pause the
# recording during Zoom, Teams, Meet and other calls. Runs hidden from a shortcut
# in the Windows Startup folder.
param([int]$IntervalSec = 15, [int]$ActiveInputSec = 120, [switch]$Probe)

$ErrorActionPreference = 'Stop'
$rec = Join-Path $PSScriptRoot 'rec.mjs'
Add-Type -Path (Join-Path $PSScriptRoot 'MicSessions.cs')

# Process names with an active microphone session, OBS left out, sorted.
function Get-MicApps {
  @([MyObs.MicSessions]::ActivePids() | ForEach-Object { (Get-Process -Id $_ -ErrorAction SilentlyContinue).ProcessName } |
    Where-Object { $_ -and $_ -ne 'obs64' } | Sort-Object -Unique)
}

Add-Type -Namespace MyObs -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder s, int n);
[StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
public static uint IdleMs() {
  var i = new LASTINPUTINFO(); i.cbSize = (uint)System.Runtime.InteropServices.Marshal.SizeOf(i);
  GetLastInputInfo(ref i); return (uint)Environment.TickCount - i.dwTime;
}
'@

function Test-ClaudeForeground {
  $h = [MyObs.Win]::GetForegroundWindow()
  if ($h -eq [IntPtr]::Zero) { return $false }
  [uint32]$procId = 0; [void][MyObs.Win]::GetWindowThreadProcessId($h, [ref]$procId)
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if (-not $p) { return $false }
  $sb = New-Object System.Text.StringBuilder 512; [void][MyObs.Win]::GetWindowText($h, $sb, 512); $title = $sb.ToString()
  $path = try { $p.Path } catch { '' }
  # Claude Desktop app (Store or standalone install); its windows are titled "... — Claude"
  if ($p.ProcessName -eq 'claude' -and $path -and $path -notmatch '\\\.local\\bin\\') { return $true }
  # claude.ai or Claude Code on the web in a browser tab
  if ($p.ProcessName -match '^(chrome|msedge|firefox|brave|arc)$' -and $title -match '(\u2014|-) Claude\b|Claude Code') { return $true }
  return $false
}

if ($Probe) { "claudeForeground=$(Test-ClaudeForeground) idleSec=$([math]::Round([MyObs.Win]::IdleMs()/1000)) micApps=$((Get-MicApps) -join ',')"; return }

$lastPing = [datetime]::MinValue
$lastMic = ''; $lastMicReport = [datetime]::MinValue
while ($true) {
  try {
    $active = ([MyObs.Win]::IdleMs() / 1000) -lt $ActiveInputSec
    if ($active -and (Test-ClaudeForeground)) {
      # one ping a minute is enough: rec.mjs measures idle in minutes
      if (((Get-Date) - $lastPing).TotalSeconds -ge 60) {
        & node $rec presence | Out-Null
        $lastPing = Get-Date
      }
    }
  } catch { }
  try {
    # report on every change, and once a minute while any program holds the mic
    $mic = (Get-MicApps) -join ','
    if ($mic -ne $lastMic -or ($mic -and ((Get-Date) - $lastMicReport).TotalSeconds -ge 60)) {
      & node $rec call --apps "$mic" | Out-Null
      $lastMic = $mic; $lastMicReport = Get-Date
    }
  } catch { }
  Start-Sleep -Seconds $IntervalSec
}
