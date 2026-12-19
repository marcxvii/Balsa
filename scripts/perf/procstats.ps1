param(
  [Parameter(Mandatory=$true)][int]$BalsaPid,
  [Parameter(Mandatory=$true)][string]$ProfileDir,
  [switch]$Kill,
  [double]$WatchSeconds = 0,
  [int]$IntervalMs = 1000
)
$ErrorActionPreference = "Stop"
$norm = $ProfileDir.Replace('\', '/').ToLowerInvariant()

if ($Kill) {
  $targets = @()
  foreach ($p in Get-CimInstance Win32_Process) {
    $isOurs = ([int]$p.ProcessId -eq $BalsaPid) -or (([string]$p.CommandLine).Replace('\', '/').ToLowerInvariant().Contains($norm))
    if ($isOurs) { $targets += [int]$p.ProcessId }
  }
  $killed = @()
  foreach ($id in $targets) {
    if (Get-Process -Id $id -ErrorAction SilentlyContinue) {
      & taskkill /PID $id /T /F 2>$null | Out-Null
      $killed += $id
    }
  }
  Write-Output ("KILLED " + ($killed -join ','))
  exit 0
}

function Get-Tree {
  $all = Get-CimInstance Win32_Process
  $byParent = @{}
  foreach ($p in $all) {
    $pp = [int]$p.ParentProcessId
    if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = New-Object System.Collections.ArrayList }
    [void]$byParent[$pp].Add($p)
  }
  $tree = New-Object System.Collections.ArrayList
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue($BalsaPid)
  $seen = @{}
  while ($queue.Count -gt 0) {
    $id = [int]$queue.Dequeue()
    if ($seen.ContainsKey($id)) { continue }
    $seen[$id] = $true
    $proc = $all | Where-Object { [int]$_.ProcessId -eq $id } | Select-Object -First 1
    if ($proc) { [void]$tree.Add($proc) }
    if ($byParent.ContainsKey($id)) {
      foreach ($child in $byParent[$id]) { $queue.Enqueue([int]$child.ProcessId) }
    }
  }
  foreach ($p in $all) {
    if (-not $seen.ContainsKey([int]$p.ProcessId) -and $p.Name -in @('msedgewebview2.exe','balsa.exe')) {
      $cmd = ([string]$p.CommandLine).Replace('\', '/').ToLowerInvariant()
      if ($cmd.Contains($norm)) {
        $seen[[int]$p.ProcessId] = $true
        [void]$tree.Add($p)
      }
    }
  }
  return $tree
}

if ($WatchSeconds -gt 0) {
  $tree = Get-Tree
  $ids = @($tree | ForEach-Object { [int]$_.ProcessId })
  $labels = @{}
  foreach ($p in $tree) {
    $cmd = [string]$p.CommandLine
    $t = if ($cmd -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }
    $labels[[int]$p.ProcessId] = "$($p.Name):$t"
  }
  $samples = @()
  $prevCpu = 0.0
  $perPidStart = @{}
  $perPidEnd = @{}
  $prevT = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  foreach ($id in $ids) {
    $gp = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($gp) {
      $c = [double]$gp.TotalProcessorTime.TotalSeconds
      $prevCpu += $c
      $perPidStart[$id] = $c
      $perPidEnd[$id] = $c
    }
  }
  $startCpu = $prevCpu
  $startT = $prevT
  $endAt = $prevT + [int64]($WatchSeconds * 1000)
  while ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -lt $endAt) {
    Start-Sleep -Milliseconds $IntervalMs
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $cpu = 0.0
    $ws = 0
    $priv = 0
    foreach ($id in $ids) {
      $gp = Get-Process -Id $id -ErrorAction SilentlyContinue
      if ($gp) {
        $c = [double]$gp.TotalProcessorTime.TotalSeconds
        $cpu += $c
        $perPidEnd[$id] = $c
        $ws += [int64]$gp.WorkingSet64
        $priv += [int64]$gp.PrivateMemorySize64
      }
    }
    $dt = ($now - $prevT) / 1000.0
    $samples += [pscustomobject]@{
      t = $now
      dt = [double]$dt
      cpuSec = [double]$cpu
      dCpuSec = [double]($cpu - $prevCpu)
      ws = [int64]$ws
      private = [int64]$priv
    }
    $prevCpu = $cpu
    $prevT = $now
  }
  $totalDt = ($prevT - $startT) / 1000.0
  $perProc = @()
  foreach ($id in $ids) {
    if ($perPidStart.ContainsKey($id)) {
      $perProc += [pscustomobject]@{
        pid = $id
        label = $labels[$id]
        cpuSec = [double]($perPidEnd[$id] - $perPidStart[$id])
      }
    }
  }
  $out = [pscustomobject]@{
    pids = $ids
    seconds = $totalDt
    totalCpuSec = [double]($prevCpu - $startCpu)
    perProc = $perProc
    samples = $samples
  }
  $out | ConvertTo-Json -Depth 6 -Compress
  exit 0
}

$all = Get-CimInstance Win32_Process
$byParent = @{}
foreach ($p in $all) {
  $pp = [int]$p.ParentProcessId
  if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = New-Object System.Collections.ArrayList }
  [void]$byParent[$pp].Add($p)
}
$tree = New-Object System.Collections.ArrayList
$queue = New-Object System.Collections.Queue
$queue.Enqueue($BalsaPid)
$seen = @{}
while ($queue.Count -gt 0) {
  $id = [int]$queue.Dequeue()
  if ($seen.ContainsKey($id)) { continue }
  $seen[$id] = $true
  $proc = $all | Where-Object { [int]$_.ProcessId -eq $id } | Select-Object -First 1
  if ($proc) { [void]$tree.Add($proc) }
  if ($byParent.ContainsKey($id)) {
    foreach ($child in $byParent[$id]) { $queue.Enqueue([int]$child.ProcessId) }
  }
}
foreach ($p in $all) {
  if (-not $seen.ContainsKey([int]$p.ProcessId) -and $p.Name -in @('msedgewebview2.exe','balsa.exe')) {
    $cmd = ([string]$p.CommandLine).Replace('\', '/').ToLowerInvariant()
    if ($cmd.Contains($norm)) {
      $seen[[int]$p.ProcessId] = $true
      [void]$tree.Add($p)
    }
  }
}
$perfById = @{}
try {
  foreach ($pf in Get-CimInstance Win32_PerfFormattedData_PerfProc_Process) {
    $perfById[[int]$pf.IDProcess] = $pf
  }
} catch {}
$out = @()
foreach ($p in $tree) {
  $gp = Get-Process -Id ([int]$p.ProcessId) -ErrorAction SilentlyContinue
  if (-not $gp) { continue }
  $cmd = [string]$p.CommandLine
  $pf = $perfById[[int]$p.ProcessId]
  $out += [pscustomobject]@{
    pid = [int]$p.ProcessId
    ppid = [int]$p.ParentProcessId
    name = $p.Name
    ws = [int64]$gp.WorkingSet64
    private = [int64]$gp.PrivateMemorySize64
    privateWs = if ($pf) { [int64]$pf.WorkingSetPrivate } else { [int64]0 }
    peakWs = [int64]$gp.PeakWorkingSet64
    cpuSec = [double]$gp.TotalProcessorTime.TotalSeconds
    type = if ($cmd -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }
    isWebview = ($p.Name -eq 'msedgewebview2.exe')
  }
}
$ws = ($out | Measure-Object -Property ws -Sum).Sum
$priv = ($out | Measure-Object -Property private -Sum).Sum
$privWs = ($out | Measure-Object -Property privateWs -Sum).Sum
$cpu = ($out | Measure-Object -Property cpuSec -Sum).Sum
$result = [pscustomobject]@{
  t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  procs = $out
  totals = [pscustomobject]@{
    count = $out.Count
    ws = [int64]$ws
    private = [int64]$priv
    privateWs = [int64]$privWs
    cpuSec = [double]$cpu
    nodeCount = @($out | Where-Object { $_.name -eq 'node.exe' }).Count
    balsaCount = @($out | Where-Object { $_.name -eq 'balsa.exe' }).Count
    webviewBrowserCount = @($out | Where-Object { $_.isWebview -and $_.type -eq 'browser' }).Count
    webviewRendererCount = @($out | Where-Object { $_.isWebview -and $_.type -eq 'renderer' }).Count
  }
}
$result | ConvertTo-Json -Depth 6 -Compress
