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
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $proc = [Diagnostics.Process]::Start($start)
  try {
    do {
      $proc.Refresh()
      if ($proc.HasExited) { throw "Early exit $($proc.ExitCode)" }
      if ($timer.Elapsed.TotalSeconds -gt 20) { throw 'Window did not open' }
      if ($proc.MainWindowHandle -ne 0 -and $proc.Responding) { break }
      Start-Sleep -Milliseconds 25
    } while ($true)
    $duration = $timer.ElapsedMilliseconds
    Write-Host "OC-shell $label exeChars=$($exe.Length) pid=$($proc.Id) responsiveMs=$duration title=$($proc.MainWindowTitle)"
    if (!$proc.CloseMainWindow() -or !$proc.WaitForExit(10000) -or $proc.ExitCode -ne 0) {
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
New-Item -ItemType Directory -Path $profilePath | Out-Null
try {
  # Configure the close button to exit, so each timing starts a fresh process.
  Set-Content -LiteralPath "$profilePath\settings.json" -Value '{"keepInTray":false}' -Encoding utf8NoBOM
  $env:PATH = "$env:SystemRoot\System32"
  if (Get-Command git.exe -ErrorAction SilentlyContinue) { throw 'Git visible on PATH' }
  Test-ShellOpen $original first
  if (!$errorsSeen.Count) { Test-ShellOpen $original second }
  Move-Item -LiteralPath $original -Destination $destination
  "OC_PACK_ROOT=$destination" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
  Test-ShellOpen $destination moved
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
node apps/desktop/e2e/windows-resources.mjs "$exe"
if ($LASTEXITCODE -ne 0) { throw 'Icon verification failed' }
if ($info.ProductName -cne 'OliverCode' -or $info.FileDescription -cne 'OliverCode' -or $info.InternalName -cne 'OliverCode' -or $info.OriginalFilename -cne 'OliverCode.exe' -or $info.FileVersion -notmatch '^0\.1\.0(\.0)?$' -or $info.ProductVersion -notmatch '^0\.1\.0(\.0)?$') { throw 'Wrong package metadata' }
if ($errorsSeen.Count) { throw $errorsSeen[0] }
