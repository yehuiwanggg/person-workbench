param(
  [string]$OutDir = (Join-Path $PSScriptRoot 'bin')
)

$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "找不到 .NET Framework csc.exe：$csc"
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$source = Join-Path $PSScriptRoot 'Program.cs'
$out = Join-Path $OutDir 'ScreenshotCapture.exe'
$drawing = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\System.Drawing.dll'
& $csc /nologo /optimize+ /target:exe /platform:x64 /out:$out /reference:$drawing $source
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
Get-Item $out | Select-Object FullName, Length, LastWriteTime