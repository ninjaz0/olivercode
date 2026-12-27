if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') { throw 'Requires the temporary Windows CI machine' }
$ErrorActionPreference = 'Stop'
$original = Join-Path $env:GITHUB_WORKSPACE 'release\OliverCode'
$parent = Join-Path $env:RUNNER_TEMP ('中文 用户\'+('打包 目录 0123456789\' * 7))
New-Item -ItemType Directory -Path $parent -Force | Out-Null
$destination = Join-Path $parent 'OliverCode'
$profilePath = Join-Path $env:APPDATA 'OliverCode'
if (Test-Path -LiteralPath $profilePath) { throw 'Profile present before test' }
try {
  $mp = Get-MpComputerStatus -ErrorAction Stop
  Write-Host "OC-Defender antivirus=$($mp.AntivirusEnabled) realTime=$($mp.RealTimeProtectionEnabled) onAccess=$($mp.OnAccessProtectionEnabled) mode=$($mp.AMRunningMode)"
} catch {
  Write-Host "OC-Defender status unavailable $($_.Exception.GetType().Name)"
}
$errorsSeen = [System.Collections.Generic.List[string]]::new()
function Test-ShellOpen([string] $directory, [string] $label) {
  $exe = Join-Path $directory 'OliverCode.exe'
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $exe
  $start.WorkingDirectory = $directory
  $start.UseShellExecute = $true
  $start.Verb = 'open'
  $startedAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $proc = [Diagnostics.Process]::Start($start)
  if ($label -in @('first','second')) { [IO.File]::WriteAllText((Join-Path $env:RUNNER_TEMP "oc-scan-$label"),'') }
  try {
    do {
      $proc.Refresh()
      if ($proc.HasExited) { throw "Early exit $($proc.ExitCode)" }
      if ($timer.Elapsed.TotalSeconds -gt 20) { throw 'Window did not open' }
      if ($proc.MainWindowHandle -ne 0 -and $proc.Responding) { break }
      Start-Sleep -Milliseconds 25
    } while ($true)
    $duration = $timer.ElapsedMilliseconds
    Write-Host "OC-shell $label exeChars=$($exe.Length) pid=$($proc.Id) responsiveMs=$duration started=$startedAt ready=$([DateTimeOffset]::Now.ToUnixTimeMilliseconds()) title=$($proc.MainWindowTitle)"
    $idle = $proc.WaitForInputIdle(5000)
    # Measure the native window first, then look for the actual onboarding control before closing.
    $env:OC_HWND = $proc.MainWindowHandle.ToInt64().ToString()
    $uia = @'
Add-Type -AssemblyName UIAutomationClient
$w = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][Int64]$env:OC_HWND)
$key = [System.Windows.Automation.AutomationElement]::NameProperty
$desc = [System.Windows.Automation.TreeScope]::Descendants
$welcome = [System.Windows.Automation.PropertyCondition]::new($key,'开始')
$newTask = [System.Windows.Automation.PropertyCondition]::new($key,'选择文件夹')
$deadline = [DateTime]::UtcNow.AddSeconds(5)
do {
  $button = $w.FindFirst($desc,$welcome)
  $choose = $w.FindFirst($desc,$newTask)
  if (($button -and $button.Current.IsEnabled) -or ($choose -and $choose.Current.IsEnabled)) { break }
  Start-Sleep -Milliseconds 50
} while ([DateTime]::UtcNow -lt $deadline)
'OC-UI startEnabled={0} chooseEnabled={1} observed={2}' -f ($button -and $button.Current.IsEnabled), ($choose -and $choose.Current.IsEnabled), [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
$all = $w.FindAll($desc,[System.Windows.Automation.Condition]::TrueCondition)
$known = @($all | ForEach-Object { $_.Current.Name } | Where-Object { $_ -in @('开始','选择文件夹','先连上一个 AI','已登录','重新检查','新任务','模拟','模拟 AI','退出','取消','退出 OliverCode？','没能连上 AI。请检查程序位置和版本，再重新检查。') })
'OC-UI elements={0} labels={1}' -f $all.Count, ($known -join ',')
'@
    if ($label -ne 'instant') {
      & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command $uia
    }
    $sent = $proc.CloseMainWindow()
    $exited = $proc.WaitForExit(10000)
    Write-Host "OC-close $label idle=$idle accepted=$sent exited=$exited code=$($proc.ExitCode)"
    if (!$sent -or !$exited -or $proc.ExitCode -ne 0) {
      if (!$exited) {
        $proc.Refresh()
        Write-Host "OC-pending-close label=$label visible=$($proc.MainWindowHandle -ne 0) responsive=$($proc.Responding)"
        & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command $uia
      }
      throw 'Normal close failed'
    }
    $lines = Get-Content -Path "$profilePath\logs\*.log"
    Write-Host "OC-profile $label opened=$(@($lines -match ' window_open$').Count) closed=$(@($lines -match ' stop$').Count)"
    if (!($lines -match ' window_open$') -or !($lines -match ' engine_exit 0$') -or !($lines -match ' stop$') -or ($lines -match '_failed')) { throw 'Lifecycle log mismatch' }
  } catch {
    $errorsSeen.Add($_.Exception.Message)
    Write-Host "OC-shell-failure $label $($_.Exception.Message)"
    if (Test-Path "$profilePath\logs\*.log") { Get-Content "$profilePath\logs\*.log" | ForEach-Object { Write-Host "OC-app-log $_" } }
  } finally {
    if (!$proc.HasExited) { $proc.Kill($true); $proc.WaitForExit() }
    $proc.Dispose()
  }
}

$oldPath = $env:PATH
$scan = $null
$startAt = Get-Date
$channel = 'Microsoft-Windows-Windows Defender/Operational'
if ($mp.AntivirusEnabled) {
  try {
    $scan = Start-Job -ArgumentList $original,$env:RUNNER_TEMP -ScriptBlock {
      param($folder, $coord)
      $ErrorActionPreference = 'Stop'
      try {
        Get-MpComputerStatus | Out-Null
        Get-Command Start-MpScan | Out-Null
        [IO.File]::WriteAllText((Join-Path $coord 'oc-ready'),'')
        foreach ($label in @('first','second')) {
          $file = Join-Path $coord "oc-scan-$label"
          $deadline = [DateTime]::UtcNow.AddSeconds(35)
          while (![IO.File]::Exists($file)) {
            if ([DateTime]::UtcNow -gt $deadline) { throw 'No launch signal' }
            Start-Sleep -Milliseconds 10
          }
          $before = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
          Start-MpScan -ScanType CustomScan -ScanPath $folder -ErrorAction Stop
          "OC-custom-scan $label requested=$before returned=$([DateTimeOffset]::Now.ToUnixTimeMilliseconds())"
        }
      } catch { "OC-custom-scan failed $($_.Exception.GetType().Name)" }
    }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while (![IO.File]::Exists((Join-Path $env:RUNNER_TEMP 'oc-ready')) -and $watch.Elapsed.TotalSeconds -lt 15 -and $scan.State -eq 'Running') {
      Start-Sleep -Milliseconds 25
    }
    Write-Host "OC-custom-scan worker=$($scan.State)"
  } catch { Write-Host "OC-custom-scan unavailable $($_.Exception.GetType().Name)" }
}
New-Item -ItemType Directory -Path $profilePath | Out-Null
try {
  # Configure the close button to exit, so each timing starts a fresh process.
  Set-Content -LiteralPath "$profilePath\settings.json" -Value '{"keepInTray":false}' -Encoding utf8NoBOM
  $env:PATH = "$env:SystemRoot\System32"
  if (Get-Command git.exe -ErrorAction SilentlyContinue) { throw 'Git visible on PATH' }
  Test-ShellOpen $original first
  Test-ShellOpen $original second
  if ($null -ne $scan) {
    $env:PATH = $oldPath
    Wait-Job -Job $scan -Timeout 150 | Out-Null
    Receive-Job $scan -ErrorAction Continue
    Write-Host "OC-custom-scan state=$($scan.State)"
    $filter = @{LogName=$channel;Id=1000,1001,1002,1005,1116;StartTime=$startAt}
    Get-WinEvent -FilterHashtable $filter -ErrorAction SilentlyContinue | ForEach-Object {
      $t = ([DateTimeOffset]$_.TimeCreated).ToUnixTimeMilliseconds()
      $matchesFolder = $_.Message.Contains($original)
      Write-Host "OC-scan-event id=$($_.Id) at=$t folder=$matchesFolder"
    }
    $env:PATH = "$env:SystemRoot\System32"
  }
  Move-Item -LiteralPath $original -Destination $destination
  "OC_PACK_ROOT=$destination" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
  $workspace = $env:GITHUB_WORKSPACE
  $aside = "$workspace.only-during-oc-test"
  [IO.Directory]::Move($workspace,$aside)
  try {
    if (Test-Path -LiteralPath $workspace) { throw 'Original checkout still reachable' }
    Write-Host 'OC-standalone original checkout unreachable'
    Test-ShellOpen $destination moved
    $longParent = Join-Path $parent ('深目录 0123456789\' * 8)
    [IO.Directory]::CreateDirectory($longParent) | Out-Null
    $longApp = Join-Path $longParent 'OliverCode'
    [IO.Directory]::Move($destination,$longApp)
    try {
      $chars = (Join-Path $longApp 'OliverCode.exe').Length
      Write-Host "OC-deep attempting shell open exeChars=$chars"
      Test-ShellOpen $longApp deep
    } catch {
      Write-Host "OC-deep launch failed $($_.Exception.GetType().Name) $($_.Exception.Message)"
      $errorsSeen.Add('Deep ShellExecute failed')
    } finally { [IO.Directory]::Move($longApp,$destination) }
    # Simulate the user closing the native window immediately after first display.
    Remove-Item -LiteralPath $profilePath -Recurse -Force
    New-Item -ItemType Directory -Path $profilePath | Out-Null
    Set-Content -LiteralPath "$profilePath\settings.json" -Value '{"keepInTray":false}' -Encoding utf8NoBOM
    Test-ShellOpen $destination instant
  } finally { [IO.Directory]::Move($aside,$workspace) }
} finally {
  $env:PATH = $oldPath
  Remove-Item -LiteralPath $profilePath -Recurse -Force
}
if (Test-Path -LiteralPath $profilePath) { throw 'Leftover application profile' }
Write-Host 'OC-profile confirmed APPDATA\OliverCode cleared'
$exe = Join-Path $destination 'OliverCode.exe'
$info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
Write-Host "OC-version name=$($info.ProductName) description=$($info.FileDescription) internal=$($info.InternalName) original=$($info.OriginalFilename) version=$($info.FileVersion) product=$($info.ProductVersion) numeric=$($info.FileMajorPart).$($info.FileMinorPart).$($info.FileBuildPart).$($info.FilePrivatePart)"
Write-Host "OC-signature $((Get-AuthenticodeSignature -FilePath $exe).Status)"
$items = Get-ChildItem -LiteralPath $destination -Force -Recurse
if (($items | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })) { throw 'Unexpected junction or symlink' }
$files = @($items | Where-Object { !$_.PSIsContainer })
$sum = ($files | Measure-Object Length -Sum).Sum
$longest = ($files.FullName | ForEach-Object { $_.Length } | Measure-Object -Maximum).Maximum
$zip = Join-Path $env:RUNNER_TEMP 'oc-size-only.zip'
try {
  [IO.Compression.ZipFile]::CreateFromDirectory($destination, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
  Write-Host "OC-size files=$($files.Count) bytes=$sum zipBytes=$((Get-Item $zip).Length) longest=$longest"
} finally {
  if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
}
Set-Location -LiteralPath $env:GITHUB_WORKSPACE
node apps/desktop/e2e/windows-resources.mjs "$exe"
if ($LASTEXITCODE -ne 0) { throw 'Icon verification failed' }
if ($info.ProductName -cne 'OliverCode' -or $info.FileDescription -cne 'OliverCode' -or $info.InternalName -cne 'OliverCode' -or $info.OriginalFilename -cne 'OliverCode.exe' -or $info.FileVersion -notmatch '^0\.1\.0(\.0)?$' -or $info.ProductVersion -notmatch '^0\.1\.0(\.0)?$') { throw 'Wrong package metadata' }
if ($errorsSeen.Count) { throw $errorsSeen[0] }
