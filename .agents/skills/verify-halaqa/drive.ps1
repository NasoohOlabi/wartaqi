param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9]+(?:-[a-z0-9]+)*$')][string]$Label,
    [ValidateRange(1024, 65535)][int]$Port,
    [string[]]$Spec = @(),
    [string]$Grep
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../../..").Path
$evidence = Join-Path $root ".artifacts/verification/$Label"
if (Test-Path -LiteralPath $evidence) { throw "Verification evidence already exists: $evidence" }
New-Item -ItemType Directory -Path $evidence | Out-Null
$log = Join-Path $evidence 'run.log'
$utf8 = New-Object System.Text.UTF8Encoding $false

function Write-Log([string]$Line) {
    [System.IO.File]::AppendAllText($log, $Line + "`n", $utf8)
    [Console]::Out.WriteLine($Line)
}

if (-not ('WartaqOwnedJob' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class WartaqOwnedJob {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpInfo, uint cbInfoLength);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr hObject);
  const int JobObjectExtendedLimitInformation = 9;
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS {
    public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount;
    public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
  }
  public static IntPtr Create() {
    IntPtr handle = CreateJobObject(IntPtr.Zero, null);
    if (handle == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
    IntPtr ptr = Marshal.AllocHGlobal(size);
    try {
      Marshal.StructureToPtr(info, ptr, false);
      if (!SetInformationJobObject(handle, JobObjectExtendedLimitInformation, ptr, (uint)size))
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(ptr); }
    return handle;
  }
  public static void Add(IntPtr job, Process process) {
    if (!AssignProcessToJobObject(job, process.Handle))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  }
  public static void Close(IntPtr job) { if (job != IntPtr.Zero) CloseHandle(job); }
}
'@
}

$process = $null
$job = [IntPtr]::Zero
$pushed = $false
Push-Location $root
try {
    $pushed = $true
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    try {
        $listener.Start()
        $selectedPort = [int]$listener.LocalEndpoint.Port
    } finally {
        $listener.Stop()
    }
    if ($selectedPort -lt 1024 -or $selectedPort -gt 65535) {
        throw "Playwright port $selectedPort is outside 1024-65535."
    }

    $results = Join-Path $evidence 'results'
    $html = Join-Path $evidence 'html'
    $reportPath = Join-Path $evidence 'report.json'
    $arguments = @(
        'run', 'verify:ui', '--',
        '--reporter=list,html,json',
        '--trace=retain-on-failure',
        "--output=$results"
    )
    if ($Grep) { $arguments += @('--grep', $Grep) }
    $arguments += $Spec

    $childScript = @'
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Continue'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$logPath = [Environment]::GetEnvironmentVariable('WARTAQ_VERIFY_LOG')
$parsed = ConvertFrom-Json -InputObject ([Environment]::GetEnvironmentVariable('WARTAQ_VERIFY_ARGS'))
$argList = [string[]]$parsed
[Environment]::SetEnvironmentVariable('WARTAQ_VERIFY_LOG', $null)
[Environment]::SetEnvironmentVariable('WARTAQ_VERIFY_ARGS', $null)
function Write-Both([string]$Line) {
    [System.IO.File]::AppendAllText($logPath, $Line + "`n", $utf8)
    [Console]::Out.WriteLine($Line)
}
& npm @argList 2>&1 | ForEach-Object {
    if ($_ -is [System.Management.Automation.ErrorRecord]) {
        if ($null -ne $_.TargetObject) { Write-Both ([string]$_.TargetObject) }
        else { Write-Both $_.ToString() }
    } else {
        Write-Both ([string]$_)
    }
}
exit $LASTEXITCODE
'@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childScript))
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = (Get-Process -Id $PID).Path
    $start.Arguments = "-NoProfile -NonInteractive -EncodedCommand $encoded"
    $start.WorkingDirectory = $root
    $start.UseShellExecute = $false
    # Copy of the parent environment. Removals below affect only this child.
    $privateNames = @(
        'TEST_RAILWAY_DATABASE_URL',
        'TEST_STUDENT_NAMES_DATABASE_URL',
        'TEST_STUDENT_TRANSFER_DATABASE_URL',
        'TEST_RUST_BROWSER_BINARY',
        'TEST_RUST_SYNC_BINARY',
        'TEST_RUST_WEB_BINARY',
        'TEST_LM_STUDIO_ORIGIN',
        'DATABASE_URL',
        'DATABASE_URL_UNPOOLED',
        'MIGRATION_TARGET_DATABASE_URL',
        'BETTER_AUTH_SECRET',
        'BETTER_AUTH_URL',
        'NEON_API_KEY',
        'TELEGRAM_BOT_TOKEN',
        'TELEGRAM_WORKER_SECRET',
        'LM_STUDIO_API_KEY',
        'LM_STUDIO_BASE_URL',
        'LM_STUDIO_MODEL'
    )
    foreach ($name in $privateNames) {
        if ($start.EnvironmentVariables.ContainsKey($name)) {
            [void]$start.EnvironmentVariables.Remove($name)
        }
    }
    $start.EnvironmentVariables['PLAYWRIGHT_PORT'] = [string]$selectedPort
    $start.EnvironmentVariables['PLAYWRIGHT_HTML_OUTPUT_DIR'] = $html
    $start.EnvironmentVariables['PLAYWRIGHT_HTML_OPEN'] = 'never'
    $start.EnvironmentVariables['PLAYWRIGHT_JSON_OUTPUT_FILE'] = $reportPath
    $start.EnvironmentVariables['WARTAQ_VERIFY_LOG'] = $log
    $start.EnvironmentVariables['WARTAQ_VERIFY_ARGS'] = (ConvertTo-Json -InputObject $arguments -Compress)

    Write-Log "Preview origin http://127.0.0.1:$selectedPort"
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $start
    [void]$process.Start()
    $job = [WartaqOwnedJob]::Create()
    try {
        [WartaqOwnedJob]::Add($job, $process)
    } catch {
        [WartaqOwnedJob]::Close($job)
        $job = [IntPtr]::Zero
        Write-Log "Process job was unavailable. Cleanup will stop this process tree only."
    }
    [void]$process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "Browser verification exited $($process.ExitCode)." }

    $htmlIndex = Join-Path $html 'index.html'
    if (!(Test-Path -LiteralPath $htmlIndex -PathType Leaf)) {
        throw 'The Playwright HTML report is missing.'
    }
    $checker = @'
import { readFile } from 'node:fs/promises'
const report = JSON.parse(await readFile(process.argv[1], 'utf8'))
const stats = report.stats ?? {}
const expected = Number(stats.expected ?? 0)
const unexpected = Number(stats.unexpected ?? 0)
const flaky = Number(stats.flaky ?? 0)
const skipped = Number(stats.skipped ?? 0)
if (!(expected >= 1) || unexpected !== 0 || flaky !== 0) {
  console.error('Browser verification needs at least one passing case and zero failed or flaky cases.')
  process.exit(2)
}
process.stdout.write(`Passed ${expected} cases, skipped ${skipped}.`)
'@
    $preference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $summary = & node --input-type=module --eval $checker $reportPath 2>&1
    $checkerExit = $LASTEXITCODE
    $ErrorActionPreference = $preference
    if ($checkerExit -ne 0) { throw (($summary | Out-String).Trim()) }
    Write-Log "$summary Evidence: $evidence"
} catch {
    $message = $_.Exception.Message
    if (Test-Path -LiteralPath $evidence) {
        [System.IO.File]::AppendAllText($log, $message + "`n", $utf8)
    }
    throw "Verification failed. Evidence: $evidence. $message"
} finally {
    try {
        if ($job -ne [IntPtr]::Zero) {
            [WartaqOwnedJob]::Close($job)
        } elseif ($process -and -not $process.HasExited) {
            $kill = New-Object System.Diagnostics.ProcessStartInfo
            $kill.FileName = 'taskkill.exe'
            $kill.Arguments = "/PID $($process.Id) /T /F"
            $kill.UseShellExecute = $false
            $kill.CreateNoWindow = $true
            $kill.RedirectStandardOutput = $true
            $kill.RedirectStandardError = $true
            $killer = [System.Diagnostics.Process]::Start($kill)
            [void]$killer.WaitForExit()
        }
    } finally {
        if ($pushed) { Pop-Location }
    }
}
