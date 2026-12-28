import { spawn } from "node:child_process";
import { join } from "node:path";
import { ServiceError } from "@olivercode/contracts";

// The OS receives only the selected frame via stdin. No temporary file, clipboard,
// accessibility permission or inspection of other windows.
const vision = String.raw`
ObjC.import('Vision')
const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
const handler = $.VNImageRequestHandler.alloc.initWithDataOptions(data, $({}))
const job = $.VNRecognizeTextRequest.alloc.init
job.recognitionLanguages = $(['zh-Hans', 'en-US'])
if (!handler.performRequestsError($([job]), null)) throw Error()
const lines = []
for (let i = 0; i < job.results.count; ++i) {
  const top = job.results.objectAtIndex(i).topCandidates(1)
  if (top.count) lines.push(ObjC.unwrap(top.firstObject.string))
}
lines.join('\n')
`;
const windowsOcr = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
$async = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
} | Select-Object -First 1
function Wait-Operation($op, $kind) {
  $async.MakeGenericMethod($kind).Invoke($null, @($op)).GetAwaiter().GetResult()
}
$buffer = New-Object System.IO.MemoryStream
[Console]::OpenStandardInput().CopyTo($buffer)
$buffer.Position = 0
$stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($buffer)
$decoder = Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$result = Wait-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::Write(($result.Lines | ForEach-Object { $_.Text }) -join [Environment]::NewLine)
`;

export async function recognize(image: string, signal: AbortSignal) {
  const win = process.platform === "win32";
  const data = Buffer.from(image, "base64");
  if (
    (!win && process.platform !== "darwin") ||
    signal.aborted ||
    data.length < 33 ||
    data.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
    data.readUInt32BE(16) > 4096 ||
    data.readUInt32BE(20) > 4096
  )
    throw new ServiceError("capture_ocr");
  const child = spawn(
    win
      ? join(
          process.env.SystemRoot ?? "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        )
      : "/usr/bin/osascript",
    win
      ? ["-NoProfile", "-NonInteractive", "-Command", windowsOcr]
      : ["-l", "JavaScript", "-e", vision],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"], signal, timeout: 35000 },
  );
  return new Promise<string>((resolve, reject) => {
    const fail = () => reject(new ServiceError("capture_ocr"));
    let result = "";
    child.once("error", fail);
    child.stdin.on("error", fail);
    child.stdout.setEncoding("utf8").on("data", (s: string) => {
      if (result.length < 16000) result += s;
    });
    child.once("close", (code) => {
      if (code !== 0 || signal.aborted || !result.trim()) fail();
      else resolve(result.trim().slice(0, 16000));
    });
    child.stdin.end(data);
  });
}
