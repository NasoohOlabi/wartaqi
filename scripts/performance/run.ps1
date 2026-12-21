param(
    [Parameter(Mandatory)][string]$Image,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string]$Label,
    [Parameter(Mandatory)][ValidateSet('hplus', 'hplus-warm', 'hplus-admin', 'hplus-dashboard', 'lan', 'lan-preparation', 'stress', 'audit', 'staff-tabs', 'offline')][string]$Mode,
    [ValidateSet('small', 'large', 'audit')][string]$Fixture = 'small',
    [string[]]$Migrations = @(),
    [switch]$ReclaimEvents,
    [switch]$IsolateDatabase,
    [int]$AppPort = 48617,
    [int]$ProxyPort = 48618,
    [ValidatePattern('^[a-z0-9]+(?:-[a-z0-9]+)*$')][string]$Worker,
    [ValidatePattern('^wartaq-perf(?:-[a-z0-9-]+)?$')][string]$ResourcePrefix = 'wartaq-perf',
    [string]$PasswordPath = '.artifacts/performance/fixture-password.local',
    [string]$SourceRoot
)

$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..").Path
if (!$SourceRoot) { $SourceRoot = (Get-Location).Path }
if ($Mode -eq 'audit') {
    if (!$PSBoundParameters.ContainsKey('Fixture')) { $Fixture = 'audit' }
    $IsolateDatabase = $true
} elseif ($Fixture -eq 'audit') {
    throw 'The audit fixture is available only in audit mode.'
}
if ($Mode -in @('staff-tabs', 'offline')) { $IsolateDatabase = $true }
if ($Mode -eq 'staff-tabs' -and !$PSBoundParameters.ContainsKey('Fixture')) { $Fixture = 'large' }
if ($Mode -ne 'offline' -and ($Worker -or $ResourcePrefix -ne 'wartaq-perf')) {
    throw 'Worker and ResourcePrefix apply to offline mode.'
}
$templateDatabase = "$ResourcePrefix-db"
$instance = if ($Worker) { "$ResourcePrefix-$Worker" } else { $ResourcePrefix }
$labNetwork = "$ResourcePrefix-lab"
$labDatabase = if ($IsolateDatabase) { "$instance-run-db" } else { $templateDatabase }
$labWeb = "$instance-web"
$shortLabel = $Label.Replace('-', '_')
$copy = "wartaq_run_$shortLabel"
$template = @{ small = 'wartaq_perf_small'; large = 'wartaq_perf'; audit = 'wartaq_perf_audit' }[$Fixture]

function Invoke-LabDocker {
    & docker @args
    if ($LASTEXITCODE) { throw "Docker command failed ($LASTEXITCODE): $($args[0])" }
}

function Get-AuditStorage([string]$Container, [string]$Database) {
    $sql = @'
SELECT json_build_object(
    'bytes', pg_database_size(current_database()),
    'students', (SELECT count(*) FROM students),
    'assignedStudents', (SELECT count(*) FROM students WHERE teacher_id IS NOT NULL),
    'courses', (SELECT count(*) FROM courses),
    'openCourses', (SELECT count(*) FROM courses WHERE open),
    'enrollments', (SELECT count(*) FROM course_enrollments),
    'activeEnrollments', (SELECT count(*) FROM course_enrollments WHERE active),
    'events', (SELECT count(*) FROM events)
);
'@
    Invoke-LabDocker exec $Container psql -X -U postgres -d $Database -At -v ON_ERROR_STOP=1 -c $sql | ConvertFrom-Json
}

if (!(Test-Path -LiteralPath $PasswordPath)) {
    throw 'Prepare the synthetic fixture and its password file first.'
}

if (docker ps -a --filter "name=^/$labWeb$" --format '{{.Names}}') {
    throw "Stop the previous task-owned $labWeb container before starting a repeat."
}

$launchKey = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$ownsDatabase = $false
$ownsWeb = $false
$dumpId = [guid]::NewGuid().ToString('N')
$dumpName = "wartaq-fixture-$dumpId.dump"
$dumpPath = ".artifacts/performance/$dumpName"
$oldPassword = $env:WARTAQ_PERF_PASSWORD
$oldWeb = $env:WARTAQ_PERF_WEB
$oldDatabase = $env:WARTAQ_PERF_DB
try {
    if ($IsolateDatabase) {
        Invoke-LabDocker run --detach --rm --name $labDatabase --network $labNetwork --cpus 1.0 --memory 512m `
            -e 'POSTGRES_HOST_AUTH_METHOD=trust' -e "POSTGRES_DB=$copy" postgres:17
        $ownsDatabase = $true
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            docker exec $labDatabase pg_isready -h 127.0.0.1 -U postgres -d $copy -q
            if (!$LASTEXITCODE) { break }
            Start-Sleep -Seconds 1
        }
        if ($LASTEXITCODE) { throw 'The isolated database did not start.' }
        try {
            Invoke-LabDocker exec $templateDatabase pg_dump -U postgres -Fc -f "/tmp/$dumpName" $template
            Invoke-LabDocker cp "$($templateDatabase):/tmp/$dumpName" $dumpPath
        } finally {
            Invoke-LabDocker exec $templateDatabase rm -f "/tmp/$dumpName"
        }
        Invoke-LabDocker cp $dumpPath "$($labDatabase):/tmp/wartaq-fixture.dump"
        Invoke-LabDocker exec $labDatabase pg_restore -U postgres -d $copy --exit-on-error /tmp/wartaq-fixture.dump
    } else {
        Invoke-LabDocker exec $labDatabase createdb -U postgres -T $template $copy
        $ownsDatabase = $true
    }
    foreach ($migration in $Migrations) {
        Invoke-LabDocker cp (Resolve-Path -LiteralPath $migration).Path "$($labDatabase):/tmp/wartaq-run-migration.sql"
        Invoke-LabDocker exec $labDatabase psql -U postgres -d $copy -v ON_ERROR_STOP=1 -q -f /tmp/wartaq-run-migration.sql
    }
    if ($ReclaimEvents) {
        Invoke-LabDocker exec $labDatabase psql -U postgres -d $copy -v ON_ERROR_STOP=1 -q -c 'VACUUM (FULL, ANALYZE) public.events'
    }
    $runArgs = @(
        'run', '--detach', '--rm', '--name', $labWeb, '--network', $labNetwork,
        '--cpus', '1.0', '--memory', '512m', '-p', "127.0.0.1:$($AppPort):3000",
        '-e', "DATABASE_URL=postgres://postgres@$($labDatabase):5432/$copy",
        '-e', "BETTER_AUTH_URL=http://127.0.0.1:$ProxyPort",
        '-e', "BETTER_AUTH_SECRET=$launchKey", $Image
    )
    Invoke-LabDocker @runArgs
    $ownsWeb = $true
    $curl = if ($env:OS -eq 'Windows_NT') { 'curl.exe' } else { 'curl' }
    & $curl --retry 10 --retry-delay 1 --retry-all-errors -fsS "http://127.0.0.1:$AppPort/health"
    if ($LASTEXITCODE) { throw 'The application failed its local Docker health check.' }
    $env:WARTAQ_PERF_WEB = $labWeb
    $env:WARTAQ_PERF_DB = $labDatabase
    $env:WARTAQ_PERF_PASSWORD = (Get-Content -Raw -LiteralPath $PasswordPath).Trim()
    if ($Mode -eq 'stress') {
        node scripts/performance/stress.mjs $Label $ProxyPort $AppPort
        $workloadExit = $LASTEXITCODE
    } elseif ($Mode -eq 'audit') {
        $before = Get-AuditStorage $labDatabase $copy
        node scripts/performance/audit.mjs $Label $ProxyPort $AppPort
        $workloadExit = $LASTEXITCODE
        $after = Get-AuditStorage $labDatabase $copy
        @{ label = $Label; fixture = $Fixture; before = $before; after = $after } |
            ConvertTo-Json | Set-Content -Encoding ascii -LiteralPath ".artifacts/performance/$Label-storage.json"
    } elseif ($Mode -in @('staff-tabs', 'offline')) {
        node (Join-Path $SourceRoot "scripts/performance/$Mode.mjs") $Label $ProxyPort $AppPort $Fixture
        $workloadExit = $LASTEXITCODE
    } else {
        node scripts/performance/journey.mjs $Label $Mode $ProxyPort $AppPort
        $workloadExit = $LASTEXITCODE
    }
    if ($workloadExit) { throw "Benchmark $Label failed ($workloadExit)." }
} finally {
    $env:WARTAQ_PERF_PASSWORD = $oldPassword
    $env:WARTAQ_PERF_WEB = $oldWeb
    $env:WARTAQ_PERF_DB = $oldDatabase
    try {
        if ($ownsWeb -and (docker ps --filter "name=^/$labWeb$" --format '{{.Names}}')) {
            Invoke-LabDocker stop $labWeb
        }
    } finally {
        if ($ownsDatabase) {
            if ($IsolateDatabase) { Invoke-LabDocker stop $labDatabase }
            else { Invoke-LabDocker exec $labDatabase dropdb -U postgres $copy }
        }
        if (Test-Path -LiteralPath $dumpPath) { Remove-Item -LiteralPath $dumpPath }
    }
}
