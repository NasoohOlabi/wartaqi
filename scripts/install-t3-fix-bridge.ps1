#requires -Version 5.1
# Run from a reviewed Wartaqi checkout, as the interactive desktop user.
[CmdletBinding(DefaultParameterSetName = 'Prepare')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Prepare')]
    [ValidatePattern('^(mcp:)?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')]
    [string]$ProjectId,
    [Parameter(Mandatory, ParameterSetName = 'Prepare')]
    [string]$Executable,
    [Parameter(Mandatory, ParameterSetName = 'Prepare')]
    [string]$Desktop,
    [Parameter(Mandatory, ParameterSetName = 'Enable')]
    [switch]$Enable,
    [Parameter(Mandatory, ParameterSetName = 'Disable')]
    [switch]$Disable
)

$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:LOCALAPPDATA 'Wartaqi\T3FixBridge'
$path = Join-Path $directory 'bridge.json'
$worker = Join-Path $directory 't3-fix-bridge.ps1'
$name = 'Wartaqi - Review T3 fix requests'

if ($Disable) {
    Disable-ScheduledTask -TaskName $name | Out-Null
    return
}

if ($Enable) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or
        (Get-FileHash -LiteralPath $worker).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 't3-fix-bridge.ps1')).Hash) {
        throw 'Prepare the reviewed bridge before enabling it.'
    }
    $action = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -WorkingDirectory $directory -Argument (
        '-NoProfile -NonInteractive -STA -WindowStyle Hidden -File "' + $worker + '"'
    )
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
    $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force -Description 'Check approved Wartaqi requests and ask on this desktop before starting a T3 thread.' | Out-Null
    return
}

$root = Split-Path $PSScriptRoot -Parent
$remote = git -C $root remote get-url origin
if ($LASTEXITCODE -or $remote -notmatch '^(https://github\.com/|git@github\.com:)NasoohOlabi/wartaqi(\.git)?$') {
    throw 'Only the Wartaqi repository is supported.'
}
$cli = Get-Item -LiteralPath $Executable
$app = Get-Item -LiteralPath $Desktop
if ($cli.Name -ine 't3.exe' -or -not $app.VersionInfo.FileVersion) { throw 'Check T3 paths.' }
$version = $app.VersionInfo.FileVersion
if ((& $cli.FullName --version) -cne "t3 v$version" -or $LASTEXITCODE) {
    throw 'Use the CLI from the same T3 release as the desktop app.'
}

New-Item -Path $directory -ItemType Directory -Force | Out-Null
if (Test-Path -LiteralPath $path) {
    $existing = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($existing.projectId -cne $ProjectId -or $existing.root -ine $root) { throw 'Bridge already paired to another project.' }
    $secure = ConvertTo-SecureString -String $existing.token
    $bearer = [Net.NetworkCredential]::new('', $secure).Password
    if ($bearer -cnotmatch '^[0-9a-f]{64}$') { throw 'Invalid stored token.' }
} else {
    $bytes = [byte[]]::new(32)
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $bearer = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    $secure = ConvertTo-SecureString -String $bearer -AsPlainText -Force
}
try {
    $config = @{
        root = $root
        projectId = $ProjectId
        desktop = $app.FullName
        version = $version
        executable = $cli.FullName
        token = ConvertFrom-SecureString -SecureString $secure
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 't3-fix-bridge.ps1') -Destination $worker -Force
    [IO.File]::WriteAllText($path, ($config | ConvertTo-Json -Compress))
    # Only the verifier is needed by the operator to provision this desktop.
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($bearer))).Replace('-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
} finally {
    $secure.Dispose()
}
