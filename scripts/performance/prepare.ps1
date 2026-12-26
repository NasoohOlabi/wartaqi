param(
    [int]$ThroughMigration = [int]::MaxValue,
    [ValidateSet('all', 'large', 'audit')][string]$Fixture = 'all'
)

$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path "$PSScriptRoot/../..").Path
$labDatabase = 'wartaq-perf-db'
$labNetwork = 'wartaq-perf-lab'
$fixtures = @()
if ($Fixture -eq 'all') {
    $fixtures += @{ name = 'wartaq_perf_small'; students = 48; days = 24; courses = 8; enrolled = 48; slots = 2 }
}
if ($Fixture -in 'all', 'large') {
    $fixtures += @{ name = 'wartaq_perf'; students = 480; days = 120; courses = 8; enrolled = 480; slots = 2 }
}
if ($Fixture -in 'all', 'audit') {
    $fixtures += @{ name = 'wartaq_perf_audit'; students = 134; assignedStudents = 52; days = 10; courses = 2; openCourses = 1; enrolled = 74; slots = 1 }
}

function Invoke-LabDocker {
    & docker @args
    if ($LASTEXITCODE) { throw "Docker command failed ($LASTEXITCODE): $($args[0])" }
}

if (docker ps -a --filter "name=^/$labDatabase$" --format '{{.Names}}') {
    throw "The benchmark database already exists. Reuse the templates or stop $labDatabase first."
}
if (!(docker network ls --filter "name=^$labNetwork$" --format '{{.Name}}')) {
    Invoke-LabDocker network create $labNetwork
}
$runArgs = @(
    'run', '--detach', '--rm', '--name', $labDatabase, '--network', $labNetwork,
    '--cpus', '1.0', '--memory', '512m', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17'
)
Invoke-LabDocker @runArgs

for ($attempt = 0; $attempt -lt 30; $attempt++) {
    docker exec $labDatabase pg_isready -h 127.0.0.1 -U postgres -q
    if (!$LASTEXITCODE) { break }
    Start-Sleep -Seconds 1
}
if ($LASTEXITCODE) { throw 'The synthetic PostgreSQL container never became ready.' }

$artifactRoot = '.artifacts/performance'
New-Item -ItemType Directory -Force -Path $artifactRoot | Out-Null
$env:WARTAQ_PERF_PASSWORD = [guid]::NewGuid().ToString('N') + 'Perf!'
Set-Content -NoNewline -LiteralPath "$artifactRoot/fixture-password.local" -Value $env:WARTAQ_PERF_PASSWORD
$hash = (node --input-type=module --eval "import { hashPassword } from 'better-auth/crypto'; console.log(await hashPassword(process.env.WARTAQ_PERF_PASSWORD))").Trim()
if ($LASTEXITCODE -or !$hash) { throw 'Failed to generate a disposable password hash.' }
Remove-Item Env:WARTAQ_PERF_PASSWORD

$migrationFiles = @(Get-ChildItem railway -Filter '*.sql' | Sort-Object Name) +
    @(Get-ChildItem neon -Filter '*.sql' | Where-Object { [int]$_.BaseName.Split('-')[0] -le $ThroughMigration } | Sort-Object Name)
Invoke-LabDocker cp scripts/performance/fixture.sql "$($labDatabase):/tmp/wartaq-fixture.sql"
foreach ($profile in $fixtures) {
    Invoke-LabDocker exec $labDatabase createdb -U postgres $profile.name
    foreach ($migration in $migrationFiles) {
        Invoke-LabDocker cp $migration.FullName "$($labDatabase):/tmp/wartaq-migration.sql"
        Invoke-LabDocker exec $labDatabase psql -U postgres -d $profile.name -v ON_ERROR_STOP=1 -q -f /tmp/wartaq-migration.sql
    }
    $seedArgs = @(
        'exec', $labDatabase, 'psql', '-U', 'postgres', '-d', $profile.name, '-q',
        '-v', "students=$($profile.students)", '-v', "days=$($profile.days)",
        '-v', "courses=$($profile.courses)", '-v', "enrolled=$($profile.enrolled)", '-v', "slots=$($profile.slots)",
        '-v', "password_hash=$hash"
    )
    if ($profile.ContainsKey('assignedStudents')) { $seedArgs += @('-v', "assigned_students=$($profile.assignedStudents)") }
    if ($profile.ContainsKey('openCourses')) { $seedArgs += @('-v', "open_courses=$($profile.openCourses)") }
    $seedArgs += @('-f', '/tmp/wartaq-fixture.sql')
    Invoke-LabDocker @seedArgs
}
