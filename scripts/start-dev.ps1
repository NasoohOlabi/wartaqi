param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 5173
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

function New-DevSecret {
    $bytes = [byte[]]::new(32)
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

function Set-DevPort {
    param([string]$Path, [int]$Value)
    $portLine = "WARTAQ_DEV_PORT=$Value"
    $fullPath = (Resolve-Path -LiteralPath $Path).Path
    $lines = [System.Collections.Generic.List[string]]::new()
    $lines.AddRange([string[]][System.IO.File]::ReadAllLines($fullPath))
    $found = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i].StartsWith('WARTAQ_DEV_PORT=')) {
            $lines[$i] = $portLine
            $found = $true
        }
    }
    if (-not $found) { $lines.Add($portLine) }
    $utf8 = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllLines($fullPath, $lines, $utf8)
}

$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
$previousDevPort = $env:WARTAQ_DEV_PORT
try {
    New-Item -ItemType Directory -Force .local | Out-Null
    $settings = '.local/wartaq-dev.env'
    $admin = '.local/wartaq-dev-admin.json'

    if (-not (Test-Path -LiteralPath $settings)) {
        @(
            "WARTAQ_DEV_DB_PASSWORD=$(New-DevSecret)"
            "WARTAQ_DEV_AUTH_SECRET=$(New-DevSecret)"
            "WARTAQ_DEV_PORT=$Port"
        ) | Set-Content -LiteralPath $settings -Encoding ascii
    } else {
        Set-DevPort -Path $settings -Value $Port
    }

    $env:WARTAQ_DEV_PORT = "$Port"
    docker compose --env-file $settings up -d --build --wait --wait-timeout 1200
    if ($LASTEXITCODE) { throw 'The Wartaq development containers failed to start.' }

    $hasAdmin = (docker compose --env-file $settings exec -T db psql -X -U wartaq -d wartaq -Atc "SELECT EXISTS (SELECT FROM app_accounts WHERE role = 'administrator');").Trim()
    if ($LASTEXITCODE) { throw 'Could not check the local administrator.' }
    if ($hasAdmin -ne 't' -and $hasAdmin -ne 'f') { throw 'Unexpected administrator check result.' }
    if ($hasAdmin -eq 'f') {
        if (-not (Test-Path -LiteralPath $admin)) {
            @{
                name = 'Local Wartaq Admin'
                phone = '+12025550187'
                phoneConfirmed = $true
                password = New-DevSecret
            } | ConvertTo-Json | Set-Content -LiteralPath $admin -Encoding ascii
        }
        $databasePassword = (ConvertFrom-StringData (Get-Content -Raw -LiteralPath $settings)).WARTAQ_DEV_DB_PASSWORD
        if (-not $databasePassword) { throw 'The local database password is missing.' }
        docker compose --env-file $settings run --rm --no-deps --entrypoint node `
            -e "DATABASE_URL_UNPOOLED=postgres://wartaq:${databasePassword}@db:5432/wartaq" `
            -v "${root}/scripts:/app/scripts:ro" `
            -v "${root}/.local/wartaq-dev-admin.json:/dev-secrets/admin.json:ro" `
            frontend --import tsx scripts/neon-admin.ts account bootstrap /dev-secrets/admin.json
        if ($LASTEXITCODE) { throw 'Could not create the local Wartaq administrator.' }
    }

    Write-Output "Wartaq is running at http://127.0.0.1:$Port"
    if (Test-Path -LiteralPath $admin) {
        Write-Output "Local administrator credentials are in $admin"
    }
} finally {
    if ($null -eq $previousDevPort) {
        Remove-Item Env:WARTAQ_DEV_PORT -ErrorAction SilentlyContinue
    } else {
        $env:WARTAQ_DEV_PORT = $previousDevPort
    }
    Pop-Location
}
