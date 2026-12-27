if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') { throw 'Requires the temporary Windows CI machine' }
$ErrorActionPreference = 'Stop'
$original = Join-Path $env:GITHUB_WORKSPACE 'release\OliverCode'
$parent = Join-Path $env:RUNNER_TEMP ('中文 用户\'+('打包 目录 0123456789\' * 7))
New-Item -ItemType Directory -Path $parent -Force | Out-Null
$destination = Join-Path $parent 'OliverCode'
$profilePath = Join-Path $env:APPDATA 'OliverCode'
if (Test-Path -LiteralPath $profilePath) { throw 'Profile present before test' }
$errorsSeen = [System.Collections.Generic.List[string]]::new()
function Test-ShellOpen([string] $directory, [string] $label, [bool] $byShell, [string] $working) {
  $exe = Join-Path $directory 'OliverCode.exe'
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $exe
  $start.WorkingDirectory = $working
  $start.UseShellExecute = $byShell
  if ($byShell) { $start.Verb = 'open' }
  if (![IO.File]::Exists($exe)) { throw 'Move lost the executable' }
  Write-Host "OC-control label=$label exeChars=$($exe.Length) cwdChars=$($working.Length) fileExists=true shell=$byShell"
  $startedAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
  $timer = [Diagnostics.Stopwatch]::StartNew()
  try {
    $proc = [Diagnostics.Process]::Start($start)
  } catch {
    $why = $_.Exception.GetBaseException()
    Write-Host "OC-not-started label=$label native=$($why.NativeErrorCode) error=$($why.GetType().Name) detail=$($why.Message.Split('.')[-1])"
    $errorsSeen.Add("Start failed $label")
    return
  }
  Write-Host "OC-control label=$label assignedPid=$($proc.Id)"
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
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command $uia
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
$workspace = $env:GITHUB_WORKSPACE
$aside = "$workspace.only-during-oc-test"
New-Item -ItemType Directory -Path $profilePath | Out-Null
try {
  Set-Content -LiteralPath "$profilePath\settings.json" -Value '{"keepInTray":false}' -Encoding utf8NoBOM
  $env:PATH = "$env:SystemRoot\System32"
  # Compare ordinary shell-open with direct process creation on the same unmodified package.
  [IO.Directory]::Move($original,$destination)
  [IO.Directory]::Move($workspace,$aside)
  try {
    foreach ($n in @(5,7,8)) {
      $longParent = Join-Path $parent ('深目录 0123456789\' * $n)
      [IO.Directory]::CreateDirectory($longParent) | Out-Null
      $dir = Join-Path $longParent 'OliverCode'
      [IO.Directory]::Move($destination,$dir)
      try {
        Test-ShellOpen $dir "shell-$n" $true $dir
        if ($n -ge 7) {
          Test-ShellOpen $dir "shell-short-cwd-$n" $true $env:RUNNER_TEMP
          Test-ShellOpen $dir "direct-short-cwd-$n" $false $env:RUNNER_TEMP
        }
      } finally { [IO.Directory]::Move($dir,$destination) }
    }
  } finally { [IO.Directory]::Move($aside,$workspace) }
  $medium = Join-Path $parent ('深目录 0123456789\' * 5 + 'OliverCode')
  [IO.Directory]::Move($destination,$medium)
  "OC_PACK_ROOT=$medium" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
} finally {
  $env:PATH = $oldPath
  Remove-Item -LiteralPath $profilePath -Recurse -Force
}
if (Test-Path -LiteralPath $profilePath) { throw 'Leftover application profile' }
Write-Host 'OC-profile confirmed APPDATA\OliverCode cleared'
if ($errorsSeen.Count) { throw ($errorsSeen -join ', ') }
