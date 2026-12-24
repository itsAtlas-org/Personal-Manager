# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Exercise the interpreter a Windows bundle carries, exactly as the bundler laid it down.
#
# Run by release.yml's Windows build leg and by windows-bundle-dryrun.yml, so the two can't drift: the
# Windows half of smoke-bundled-python.sh. A tree whose folders were flattened still builds and
# packages, and is only found dead at the first ingest.

$ErrorActionPreference = "Stop"
# The post-bundle interpreter, wherever Tauri staged the resources (its
# source lives outside target/, so this only matches the bundled copy).
$exe = Get-ChildItem -Path src-tauri/target -Recurse -Filter python.exe -ErrorAction SilentlyContinue |
  Where-Object { ($_.FullName -replace '/', '\') -match '\\python\\python\.exe$' } |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $exe) {
  throw "bundled python.exe not found under src-tauri/target — the interpreter wasn't bundled."
}
Write-Host "bundled interpreter: $exe"
$root = Split-Path $exe -Parent
if (-not (Test-Path (Join-Path $root 'Lib\encodings\__init__.py'))) {
  Get-ChildItem -Path $root | Select-Object -First 30 -ExpandProperty Name | Out-String | Write-Host
  throw "bundled stdlib is flattened/incomplete: Lib\encodings\__init__.py is missing under $root"
}
& $exe -c "import encodings, venv, ssl; print('bundled interpreter import OK')"
if ($LASTEXITCODE -ne 0) { throw "the bundled interpreter could not import its standard library." }
& $exe -m venv "$env:RUNNER_TEMP\pm-smoke-venv"
if ($LASTEXITCODE -ne 0) { throw "venv creation from the bundled interpreter failed." }
& "$env:RUNNER_TEMP\pm-smoke-venv\Scripts\python.exe" -c "import encodings; print('venv python import OK')"
if ($LASTEXITCODE -ne 0) { throw "the created venv's python could not import its standard library." }
Write-Host "bundled-interpreter clean-profile smoke test passed."
