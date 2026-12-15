param(
  [string]$Headers = $env:MIMICAT_NATIVE_HEADERS,
  [string]$NodeLib = $env:MIMICAT_NATIVE_NODELIB,
  [string]$Output = (Join-Path $PSScriptRoot '..\assets\desk-drop.node')
)

$ErrorActionPreference = 'Stop'
if (-not $Headers -or -not (Test-Path (Join-Path $Headers 'node_api.h'))) {
  throw 'Set MIMICAT_NATIVE_HEADERS to the directory containing node_api.h.'
}
if (-not $NodeLib -or -not (Test-Path $NodeLib)) {
  throw 'Set MIMICAT_NATIVE_NODELIB to the Electron node.lib.'
}

$vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) { throw 'Visual Studio Installer / vswhere.exe not found.' }
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Visual Studio C++ build tools not found.' }
$vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
if (-not (Test-Path $vcvars)) { throw "vcvars64.bat not found under $vs" }

$source = Join-Path $PSScriptRoot 'desk-drop.cc'
$hook = Join-Path $PSScriptRoot 'win_delay_load_hook.cc'
$libDir = Split-Path $NodeLib -Parent
$command = "call `"$vcvars`" >nul && cl /nologo /LD /EHsc /std:c++17 /I `"$Headers`" `"$source`" `"$hook`" /Fe:`"$Output`" /link /LIBPATH:`"$libDir`" `"$(Split-Path $NodeLib -Leaf)`" delayimp.lib ole32.lib oleaut32.lib shell32.lib user32.lib gdi32.lib /DELAYLOAD:node.exe"
cmd.exe /c $command
if ($LASTEXITCODE -ne 0) { throw "native build failed: $LASTEXITCODE" }
Remove-Item ($Output -replace '\.node$', '.lib'), ($Output -replace '\.node$', '.exp') -ErrorAction SilentlyContinue
Write-Host "Built $Output"
