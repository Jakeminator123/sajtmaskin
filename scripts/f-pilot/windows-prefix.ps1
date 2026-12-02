param([Parameter(Mandatory)][ValidateSet('Install','Pack')] [string] $Stage)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$prefix = Join-Path $env:RUNNER_TEMP 'f-pilot-prefix'
$artifact = Join-Path $env:RUNNER_TEMP 'f-pilot-artifact'
$registry = 'https://registry.npmjs.org'
$version = '2026.10.34'
$integrity = 'sha512-az4HjZ7KhL8qeZBBgGgiZfBRhtL9/rsJKWN6eXDuQZE3yhPMXo2FEwDm3r2qq+jUtOPSb1m8HmUJ+0lww2+viQ=='

if ($Stage -eq 'Install') {
  $official = Invoke-RestMethod "$registry/openclaw/$version"
  if ($official.dist.integrity -cne $integrity) { throw 'Official OpenClaw integrity changed' }
  $native = @('@openclaw/fs-safe-win32-x64-msvc','@openclaw/proc-safe-win32-x64-msvc','@esbuild/win32-x64')
  $deps = [ordered]@{ openclaw = $version }
  foreach ($name in $native) {
    $pin = $official.optionalDependencies.$name
    if ($pin -notmatch '^\d+\.\d+\.\d+(?:-[\w.-]+)?$') { throw "Missing exact native pin for $name" }
    $deps[$name] = $pin
  }
  New-Item -ItemType Directory -Path $prefix | Out-Null
  Set-Location -LiteralPath $prefix
  @{name='f-pilot-prefix';version='1.0.0';private=$true;dependencies=$deps;allowScripts=@{openclaw=$true}} |
    ConvertTo-Json | Set-Content -Encoding utf8NoBOM package.json
  npm.cmd install --package-lock-only --omit=optional --ignore-scripts --no-audit --no-fund --registry=$registry
  $lock = Get-Content -Raw package-lock.json | ConvertFrom-Json -AsHashtable
  foreach ($entry in $lock.packages.Values) {
    if ($entry.resolved -and ($entry.resolved -notlike "$registry/*" -or -not $entry.integrity)) { throw 'Unverified npm lock entry' }
  }
  foreach ($name in $deps.Keys) {
    $entry = $lock.packages["node_modules/$name"]
    $metadata = if ($name -eq 'openclaw') { $official } else { Invoke-RestMethod "$registry/$name/$($deps[$name])" }
    if ($entry.version -cne $deps[$name] -or $entry.integrity -cne $metadata.dist.integrity) { throw "Pin mismatch for $name" }
  }
  npm.cmd ci --omit=optional --ignore-scripts --no-audit --no-fund --registry=$registry
  Push-Location node_modules/openclaw
  try { node scripts/postinstall-bundled-plugins.mjs } finally { Pop-Location }
} else {
  New-Item -ItemType Directory -Path $artifact | Out-Null
  $archive = Join-Path $artifact 'prefix.7z'
  Set-Location -LiteralPath $prefix
  $bytes = (Get-ChildItem -File -Recurse -Force | Measure-Object -Property Length -Sum).Sum
  7z a -t7z -mx=5 -mmt=2 -bso0 -bsp0 $archive package.json package-lock.json node_modules
  $size = (Get-Item $archive).Length
  $proof = Get-Content -Raw (Join-Path $env:RUNNER_TEMP 'f-pilot-proof.json') | ConvertFrom-Json
  $summary = [ordered]@{openclaw=$version;integrity=$integrity;testedCommit=$env:GITHUB_SHA;
    prefixBytes=[long]$bytes;archiveBytes=$size;archiveSHA256=(Get-FileHash $archive -Algorithm SHA256).Hash;
    lockSHA256=(Get-FileHash package-lock.json -Algorithm SHA256).Hash;node=(node --version);npm=(npm.cmd --version);smoke=$proof}
  $json = $summary | ConvertTo-Json -Depth 6
  $json | Set-Content -Encoding utf8NoBOM (Join-Path $artifact 'proof.json')
  $json | Out-File $env:GITHUB_STEP_SUMMARY -Append
}
