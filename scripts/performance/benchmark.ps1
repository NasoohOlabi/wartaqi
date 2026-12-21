param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9]+(?:-[a-z0-9]+)*$')][string]$Label,
    [ValidatePattern('^[a-z0-9]+(?:-[a-z0-9]+)*$')][string]$Baseline,
    [ValidateSet('full', 'smoke')][string]$Profile = 'full'
)
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..").Path
$root = (Get-Location).Path
$artifacts = Join-Path $root '.artifacts/performance'
New-Item -ItemType Directory -Force $artifacts | Out-Null
$manifestPath = Join-Path $artifacts "$Label-benchmark.json"
if (Test-Path $manifestPath) { throw "Label already exists: $Label" }
if ($Baseline -and !(Test-Path (Join-Path $artifacts "$Baseline-benchmark.json"))) { throw "Baseline not found: $Baseline" }
$names = @('wartaq-perf-db', 'wartaq-perf-run-db', 'wartaq-perf-web', 'wartaq-benchmark-db', 'wartaq-benchmark-extract')
foreach ($name in $names) {
    if (docker ps -a --filter "name=^/$name$" --format '{{.Names}}') { throw "Container $name already exists; no existing lab resources will be changed." }
}
$labNetworkExisted = [bool](docker network ls --filter 'name=^wartaq-perf-lab$' --format '{{.Name}}')
if ($labNetworkExisted -and (docker network inspect wartaq-perf-lab --format '{{json .Containers}}') -ne '{}') { throw 'The performance lab network is in use.' }
$passwordPath = Join-Path $artifacts 'fixture-password.local'
$previousPassword = if (Test-Path $passwordPath) { [IO.File]::ReadAllBytes($passwordPath) } else { $null }
$network = 'wartaq-benchmark-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
$volume = $network + '-deps'
$image = 'wartaq-benchmark:' + $Label
$harness = 'wartaq-benchmark-harness:' + $Label
$rustHarness = 'wartaq-benchmark-rust:' + $Label
$pythonHarness = 'wartaq-benchmark-python:' + $Label
$snapshot = Join-Path $artifacts ($Label + '-snapshot')
$binary = Join-Path $snapshot '.artifacts/performance/wartaq-web'
New-Item -ItemType Directory -Force (Split-Path $binary) | Out-Null
foreach ($relative in @(git -c core.quotepath=false ls-files --cached --others --exclude-standard | Sort-Object -Unique)) {
    if ($relative -match '(^|/)\.env(?:\.|$)|\.local(?:/|$)|(^|/)\.git/' -or !(Test-Path -LiteralPath $relative -PathType Leaf)) { continue }
    $destination = Join-Path $snapshot $relative
    New-Item -ItemType Directory -Force (Split-Path $destination) | Out-Null
    Copy-Item -LiteralPath $relative -Destination $destination
}
function Get-Fingerprint($Files) {
    $lines = @($Files | Sort-Object FullName | ForEach-Object {
        $relativePath = $_.FullName.Substring($snapshot.Length + 1).Replace('\', '/')
        "$relativePath`:$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash)"
    }) -join "`n"
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($lines))).Replace('-', '').ToLowerInvariant() } finally { $hasher.Dispose() }
}
$fixtureFingerprint = Get-Fingerprint @('scripts/performance/fixture.sql', 'scripts/performance/prepare.ps1' | ForEach-Object { Get-Item -LiteralPath (Join-Path $snapshot $_) })
$schemaFingerprint = Get-Fingerprint @(Get-ChildItem -LiteralPath (Join-Path $snapshot 'railway'), (Join-Path $snapshot 'neon') -Filter '*.sql' | Sort-Object FullName)
$sourceFingerprint = Get-Fingerprint @(Get-ChildItem -LiteralPath $snapshot -File -Recurse)
$workloadPaths = @('scripts/performance/benchmark.ps1', 'scripts/performance/benchmark-harness.Dockerfile', 'scripts/performance/benchmark-rust.Dockerfile', 'scripts/performance/benchmark-python.Dockerfile', 'scripts/performance/run.ps1', 'scripts/performance/prepare.ps1', 'scripts/performance/fixture.sql', 'scripts/performance/journey.mjs', 'scripts/performance/audit.mjs', 'scripts/performance/staff-tabs.mjs', 'scripts/performance/staff-tabs-metrics.mjs', 'scripts/performance/stress.mjs', 'scripts/performance/meter.mjs', 'scripts/performance/resources.mjs')
$workloadFingerprint = Get-Fingerprint @($workloadPaths | ForEach-Object { Get-Item -LiteralPath (Join-Path $snapshot $_) })
$lockText = [IO.File]::ReadAllText((Join-Path $snapshot 'bun.lock'))
$playwrightMatch = [regex]::Match($lockText, '"@playwright/test@([^" ]+)"')
if (!$playwrightMatch.Success) { throw 'Could not determine Playwright version from bun.lock.' }
$manifest = [ordered]@{
    label = $Label; commit = (git rev-parse HEAD); branch = (git branch --show-current)
    dirty = [bool](git status --porcelain); profile = $Profile; protocol = 'wartaq-benchmark-v3'
    host = [ordered]@{ computer = [Environment]::MachineName; os = [Environment]::OSVersion.VersionString; docker = (docker version --format '{{.Server.Version}}'); resources = (docker info --format '{{.OperatingSystem}};{{.NCPU}};{{.MemTotal}}'); chromium = ('playwright-' + $playwrightMatch.Groups[1].Value + ';revision-unavailable') }
    fixtureFingerprint = $fixtureFingerprint; schemaFingerprint = $schemaFingerprint; workloadFingerprint = $workloadFingerprint; sourceFingerprint = $sourceFingerprint; stages = @(); disk = $null; dependencyVolume = $null; log = "$Label-run.log"
}
$planned = @('image', 'harness-image', 'dependencies', 'build', 'verify', 'workspace-sync', 'fixtures', 'sql-fixtures', 'audit', 'staff-tabs', 'hplus', 'source-consistency')
if ($Profile -eq 'full') { $planned += @('e2e', 'rust-parity', 'rust-endpoints', 'agent-fixtures', 'python-image', 'python-fixtures', 'rust-image', 'rust-sync', 'rust-telegram', 'stress', 'hplus-dashboard', 'hplus-warm', 'hplus-admin', 'lan', 'lan-preparation') }
$manifest.stages = @($planned | ForEach-Object { [ordered]@{ name = $_; status = 'skipped'; seconds = 0 } })
function Save-Manifest { [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 8)) }
function Stage([string]$Name, [scriptblock]$Action, [string]$Report = '') {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $status = 'passed'
    try { $global:LASTEXITCODE = 0; & $Action | Out-Host; if ($LASTEXITCODE) { throw "Command exited $LASTEXITCODE" } }
    catch { $status = 'failed'; Write-Warning "$Name failed: $_" }
    $timer.Stop()
    $item = [ordered]@{ name = $Name; status = $status; seconds = [math]::Round($timer.Elapsed.TotalSeconds, 2) }
    if ($Report) { $item.report = $Report }
    $manifest.stages = @($manifest.stages | ForEach-Object { if ($_.name -eq $Name) { $item } else { $_ } })
    Save-Manifest
    return $status -eq 'passed'
}
function Docker-Check { $ErrorActionPreference = 'Continue'; & docker @args 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Host $_.Exception.Message } else { Write-Host $_ } }; if ($LASTEXITCODE) { throw "Docker failed: $($args[0])" } }
function Harness([string]$Command, [string]$Kind = 'standard') {
    $args = @('run', '--rm', '--network', $network, '--mount', "type=volume,source=$volume,target=/workspace", '-e', 'TEST_RAILWAY_DATABASE_URL=postgres://postgres@wartaq-benchmark-db:5432/notebook_test', '-e', 'TEST_STUDENT_NAMES_DATABASE_URL=postgres://postgres@wartaq-benchmark-db:5432/student_names_test', '-e', 'TEST_STUDENT_TRANSFER_DATABASE_URL=postgres://postgres@wartaq-benchmark-db:5432/postgres', '-e', "TEST_RUST_BROWSER_BINARY=/workspace/.artifacts/performance/wartaq-web")
    if ($Kind -eq 'sync') { $args += @('-e', 'TEST_RUST_SYNC_BINARY=/workspace/.artifacts/performance/wartaq-web') }
    if ($Kind -eq 'web') { $args += @('-e', 'TEST_RUST_WEB_BINARY=/workspace/.artifacts/performance/wartaq-web') }
    $args += @($harness, 'sh', '-ec', $Command)
    Docker-Check @args
}
Save-Manifest
Start-Transcript -Path (Join-Path $artifacts "$Label-run.log") | Out-Null
$ownsLab = $false
$ownsNetwork = $false
$ownsVolume = $false
$ownsDb = $false
try {
    $built = Stage 'image' { Docker-Check build -t $image $snapshot }
    $harnessBuilt = Stage 'harness-image' { Docker-Check build -f (Join-Path $snapshot 'scripts/performance/benchmark-harness.Dockerfile') -t $harness $snapshot }
    if ($harnessBuilt) { $manifest.host.chromium = docker run --rm --network none $harness node -e "const b=require('/app/node_modules/playwright-core/browsers.json').browsers.find(x=>x.name==='chromium'); process.stdout.write('playwright-'+require('/app/node_modules/playwright-core/package.json').version+';chromium-'+b.revision)"; Save-Manifest }
    if ($built -and $harnessBuilt) {
        Docker-Check network create --internal $network
        $ownsNetwork = $true
        Docker-Check volume create $volume
        $ownsVolume = $true
        $manifest.dependencyVolume = $volume
        Save-Manifest
        Docker-Check run -d --rm --name wartaq-benchmark-db --network $network -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=notebook_test postgres:17
        $ownsDb = $true
        $ready = $false
        for ($i = 0; $i -lt 40; $i++) { docker exec wartaq-benchmark-db pg_isready -h 127.0.0.1 -U postgres -q; if (!$LASTEXITCODE) { $ready = $true; break }; Start-Sleep -Seconds 1 }
        if (!$ready) { throw 'Benchmark database did not start.' }
        foreach ($file in @(Get-ChildItem railway -Filter '*.sql' | Sort-Object Name) + @(Get-ChildItem neon -Filter '*.sql' | Sort-Object Name)) {
            Docker-Check cp $file.FullName 'wartaq-benchmark-db:/tmp/migration.sql'
            Docker-Check exec wartaq-benchmark-db psql -U postgres -d notebook_test -v ON_ERROR_STOP=1 -q -f /tmp/migration.sql
        }
        Docker-Check exec wartaq-benchmark-db createdb -U postgres student_names_test
        Docker-Check create --name wartaq-benchmark-extract $image
        try { Docker-Check cp "wartaq-benchmark-extract:/usr/local/bin/wartaq-web" $binary } finally { docker rm wartaq-benchmark-extract | Out-Null }
        # Copy the image's Linux dependencies into an isolated volume.
        $install = Stage 'dependencies' { Docker-Check run --rm --mount "type=bind,source=$snapshot,target=/source,readonly" --mount "type=volume,source=$volume,target=/workspace" --network none $harness sh -ec 'cp -a /source/. /workspace/ && cp -a /app/node_modules /workspace/' }
        if ($install) {
            $null = Stage 'build' { Harness 'npm run build' }
            if ($Profile -eq 'full') {
                $null = Stage 'verify' { Harness 'npm run verify' }
                $null = Stage 'e2e' { Harness 'set +e; npm run verify:ui -- --trace=off; result=$?; mkdir -p .artifacts/benchmark-e2e; cp -a .artifacts/playwright-report .artifacts/test-results .artifacts/benchmark-e2e/ 2>/dev/null; exit $result' }
                $null = Stage 'rust-parity' { Harness 'npm test -- tests/rust-backend-parity.test.ts tests/sync-transport.test.ts' 'sync' }
                $null = Stage 'rust-endpoints' { Harness 'npm test -- tests/oauth-runtime-parity.test.ts tests/mcp-integration.test.ts tests/telegram-integration.test.ts tests/telegram-phone-integration.test.ts tests/invitations-integration.test.ts tests/device-accounts-integration.test.ts tests/admin-password-reset.test.ts' 'web' }
                $null = Stage 'agent-fixtures' { Harness 'npm run agent:lab -- --json' }
                $pythonBuilt = Stage 'python-image' { Docker-Check build -f (Join-Path $snapshot 'scripts/performance/benchmark-python.Dockerfile') -t $pythonHarness $snapshot }
                if ($pythonBuilt) { $null = Stage 'python-fixtures' { Docker-Check run --rm --network $network --mount "type=volume,source=$volume,target=/workspace" $pythonHarness sh -ec 'ruff check . && ruff format --check . && python -m unittest discover -s tests -p ''test_*.py''' } }
                $rustBuilt = Stage 'rust-image' { Docker-Check build -f (Join-Path $snapshot 'scripts/performance/benchmark-rust.Dockerfile') -t $rustHarness $snapshot }
                if ($rustBuilt) { foreach ($crate in @('rust-sync', 'rust-telegram')) { $null = Stage $crate { Docker-Check run --rm --network $network --mount "type=volume,source=$volume,target=/workspace" -e 'TEST_RAILWAY_DATABASE_URL=postgres://postgres@wartaq-benchmark-db:5432/notebook_test' $rustHarness cargo test --offline --locked --manifest-path "$crate/Cargo.toml" } } }
            } else { $null = Stage 'verify' { Harness 'npm test -- tests/sync-transport.test.ts' 'sync' } }
            $null = Stage 'workspace-sync' { Harness 'npm run build && (set +e; npx playwright test e2e/workspace-sync.spec.ts --project=chromium --trace=off; result=$?; mkdir -p .artifacts/benchmark-workspace-sync; cp -a .artifacts/playwright-report .artifacts/test-results .artifacts/benchmark-workspace-sync/ 2>/dev/null; exit $result)' }
        }
    }
    if ($built) {
        $ownsLab = $true
        $prepared = Stage 'fixtures' { & ./scripts/performance/prepare.ps1 }
        if ($prepared) {
            $null = Stage 'sql-fixtures' { Docker-Check exec wartaq-perf-db createdb -U postgres compact_test; Docker-Check cp tests 'wartaq-perf-db:/tmp/tests'; Docker-Check cp neon 'wartaq-perf-db:/tmp/neon'; Docker-Check exec wartaq-perf-db psql -U postgres -d compact_test -v ON_ERROR_STOP=1 -f /tmp/tests/compact-attendance.sql }
            $null = Stage 'audit' { & ./scripts/performance/run.ps1 -Image $image -Label "$Label-audit" -Mode audit } "$Label-audit-audit.json"
            $null = Stage 'staff-tabs' { & ./scripts/performance/run.ps1 -Image $image -Label $Label -Mode staff-tabs -Fixture large } "$Label-staff-tabs.json"
            $null = Stage 'hplus' { & ./scripts/performance/run.ps1 -Image $image -Label "$Label-hplus" -Mode hplus -IsolateDatabase } "$Label-hplus-hplus.json"
            if ($Profile -eq 'full') {
                $null = Stage 'stress' { & ./scripts/performance/run.ps1 -Image $image -Label "$Label-stress" -Mode stress -Fixture large -IsolateDatabase } "$Label-stress-stress.json"
                $null = Stage 'hplus-dashboard' { & ./scripts/performance/run.ps1 -Image $image -Label "$Label-dashboard" -Mode hplus-dashboard -Fixture large -IsolateDatabase } "$Label-dashboard-hplus-dashboard.json"
                foreach ($mode in @('hplus-warm', 'hplus-admin', 'lan', 'lan-preparation')) {
                    $fixture = if ($mode -eq 'lan-preparation') { 'large' } else { 'small' }
                    $null = Stage $mode { & ./scripts/performance/run.ps1 -Image $image -Label "$Label-$mode" -Mode $mode -Fixture $fixture -IsolateDatabase } "$Label-$mode-$mode.json"
                }
            }
            $dbBytes = docker exec wartaq-perf-db psql -U postgres -d wartaq_perf -At -c 'SELECT pg_database_size(current_database())'
            $walBytes = docker exec wartaq-perf-db sh -c 'du -sb /var/lib/postgresql/data/pg_wal | cut -f1'
            if ($dbBytes -match '^\d+$' -and $walBytes -match '^\d+$') { $manifest.disk = @{ dbBytes = [long]$dbBytes; walBytes = [long]$walBytes; imageBytes = [long](docker image inspect $image --format '{{.Size}}') } }
        }
    }
} catch {
    $manifest.stages += @{ name = 'orchestration'; status = 'failed'; seconds = 0; error = $_.Exception.Message }
    Write-Warning $_
} finally {
    $null = Stage 'source-consistency' {
        foreach ($file in @(Get-ChildItem -LiteralPath $snapshot -File -Recurse | Where-Object { $_.FullName -notlike (Join-Path $snapshot '.artifacts/*') })) {
            $relativePath = $file.FullName.Substring($snapshot.Length + 1)
            $currentPath = Join-Path $root $relativePath
            if (!(Test-Path -LiteralPath $currentPath -PathType Leaf) -or (Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $currentPath).Hash) { throw "Working tree changed during benchmark: $relativePath" }
        }
    }
    if ($ownsLab) { foreach ($ownedName in @('wartaq-perf-web', 'wartaq-perf-run-db', 'wartaq-perf-db')) { if (docker ps --filter "name=^/$ownedName$" --format '{{.Names}}') { docker stop $ownedName | Out-Null } }; if (!$labNetworkExisted) { docker network rm wartaq-perf-lab 2>$null | Out-Null }; if ($previousPassword) { [IO.File]::WriteAllBytes($passwordPath, $previousPassword) } elseif (Test-Path $passwordPath) { Remove-Item $passwordPath } }
    if ($ownsDb) { docker stop wartaq-benchmark-db 2>$null | Out-Null }
    if ($ownsNetwork) { docker network rm $network 2>$null | Out-Null }
    if ($ownsVolume) { docker run --rm --network none --mount "type=volume,source=$volume,target=/workspace" --mount "type=bind,source=$snapshot,target=/output" $harness sh -ec 'mkdir -p /output/.artifacts; if [ -d /workspace/.artifacts ]; then cp -a /workspace/.artifacts/. /output/.artifacts/; fi' | Out-Null; Write-Host "Retained benchmark dependency volume: $volume" }
    if (Test-Path $binary) { Remove-Item $binary }; if (Test-Path (Join-Path $snapshot '.artifacts')) { Copy-Item -Recurse -Force (Join-Path $snapshot '.artifacts') (Join-Path $artifacts ($Label + '-test-artifacts')) }; if (Test-Path $snapshot) { $resolvedSnapshot = (Resolve-Path -LiteralPath $snapshot).Path; $resolvedRoot = (Resolve-Path -LiteralPath $artifacts).Path.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar; if (!$resolvedSnapshot.StartsWith($resolvedRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe snapshot path' }; Remove-Item -Recurse -Force -LiteralPath $resolvedSnapshot }
    Save-Manifest
    Stop-Transcript | Out-Null
    if (Test-Path scripts/performance/benchmark-card.mjs) {
        if ($Baseline) { node scripts/performance/benchmark-card.mjs $Label $Baseline } else { node scripts/performance/benchmark-card.mjs $Label }
    }
}
if (@($manifest.stages | Where-Object status -ne 'passed').Count) { exit 1 }
