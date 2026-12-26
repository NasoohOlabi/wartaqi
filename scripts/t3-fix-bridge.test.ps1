#requires -Version 5.1

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 't3-fix-bridge.ps1')

function Assert-Equal($Actual, $Expected, [string]$Message) {
    if ($Actual -cne $Expected) { throw $Message }
}

function Assert-Throws([scriptblock]$Action, [string]$Message) {
    try { & $Action | Out-Null } catch { return }
    throw $Message
}

$plainProject = 'a988cbba-75ba-499b-a4cc-bd5ca8617819'
$project = 'mcp:' + $plainProject
$requestId = '12856ee1-cd1f-4bbf-be2e-f1e545294f88'
$startedId = 'e3e904b2-ec9b-4889-8a49-4ac337699a0f'
$emoji = [char]::ConvertFromUtf32(0x1F680)
$brief = "  Adjust the spacing. $emoji`n""quote"" <tag>& [] {} \\`n "
$startJson = ConvertTo-Json -InputObject @{ threadId = $startedId; projectId = $project; runId = 'synthetic' } -Compress
$row = @{ threadId = 'opaque-list-id'; projectId = $project; title = 'Example with `" } [brackets]' }
$listJson = ConvertTo-Json -InputObject @($row)

Assert-Equal (Test-BridgeBrief $brief) $true 'Unicode brief was rejected.'
Assert-Equal (Test-BridgeBrief ($emoji * 5)) $true 'Five supplementary characters should pass.'
Assert-Equal (Test-BridgeBrief ($emoji * 1000)) $true 'The 1000 character limit must count Unicode scalars.'
foreach ($invalid in @('1234', '  abc  ', (' ' * 5), ('x' * 1001), ($emoji * 1001), ("one`ttwo"), ("one`r`ntwo"),
        ('abcde' + [char]0), ('abcde' + [char]0x85), ('abcde' + [char]0x061C),
        ('abcde' + [char]0x200F), ('abcde' + [char]0x202E), ('abcde' + [char]0x2067),
        ('abcde' + [char]0x200D), ('abcde' + [char]::ConvertFromUtf32(0xE0001)),
        ('abcde' + [char]0xD800), ('abcde' + [char]0xDC00), @(1, 2), 123456)) {
    Assert-Equal (Test-BridgeBrief $invalid) $false 'Invalid brief passed validation.'
}
Assert-Equal (Test-BridgeUuid $plainProject) $true 'Plain UUID was rejected.'
Assert-Equal (Test-BridgeUuid ($plainProject + "`n")) $false 'UUID with trailing newline passed.'
Assert-Equal (Test-BridgeT3Id $project) $true 'Prefixed project ID was rejected.'
Assert-Equal (Test-BridgeAbsolutePath 'C:\With Space\t3.exe') $true 'Drive path was rejected.'
Assert-Equal (Test-BridgeAbsolutePath '\\server\share\t3.exe') $true 'UNC path was rejected.'
Assert-Equal (Test-BridgeAbsolutePath 'C:t3.exe') $false 'Drive-relative path was accepted.'
Assert-Equal (Test-BridgeAbsolutePath '\t3.exe') $false 'Root-relative path was accepted.'
Assert-Equal (ConvertTo-BridgeArgument 'D:\with space\') '"D:\with space\\"' 'Trailing slash broke argument quoting.'

Assert-Equal (Read-BridgeT3Result "`r`n$listJson`r`n" $project) $true 'Pretty thread list was rejected.'
Assert-Equal (Read-BridgeT3Result '[]' $project) $true 'An empty project must pass preflight.'
Assert-Equal (Read-BridgeT3Result $startJson $project -Launch) $startedId 'Start result was rejected.'
$prefixedId = 'mcp:' + $startedId
$prefixedStartJson = $startJson.Replace($startedId, $prefixedId)
Assert-Equal (Read-BridgeT3Result $prefixedStartJson $project -Launch) $prefixedId 'Prefixed start ID changed.'
Assert-Throws { Read-BridgeT3Result "[warning] startup notice`r`n$listJson`r`n" $project } 'Preflight preamble passed.'
Assert-Throws { Read-BridgeT3Result "{""message"":""diagnostic""}`n$startJson`n" $project -Launch } 'Launch preamble passed.'
Assert-Throws { Read-BridgeT3Result "$startJson`n$startJson" $project -Launch } 'Ambiguous start output passed.'
Assert-Throws { Read-BridgeT3Result "$startJson warning" $project -Launch } 'Trailing junk passed.'
Assert-Throws { Read-BridgeT3Result $startedId $project -Launch } 'Bare UUID passed.'
Assert-Throws { Read-BridgeT3Result ($startJson.Replace($startedId, 'invalid')) $project -Launch } 'Invalid thread ID passed.'
Assert-Throws { Read-BridgeT3Result $startJson $plainProject -Launch } 'A conflicting launch project passed.'
Assert-Throws { Read-BridgeT3Result ($startJson.Replace('"' + $project + '"', '[]')) $project -Launch } 'An array passed as a launch project ID.'
Assert-Throws { Read-BridgeT3Result '{}' $project } 'Non-array preflight output passed.'
Assert-Throws { Read-BridgeT3Result $listJson $plainProject } 'A conflicting list project passed.'
Assert-Throws { Read-BridgeT3Result "[{""projectId"":[],""threadId"":""opaque""}]" $project } 'An array passed as a list project ID.'

# Mock every side-effect boundary. The original CLI, config, dialog and HTTP
# functions are never invoked by these scenarios.
function Test-BridgeDesktop {
    $script:scenario.DesktopChecks++
    return ($script:scenario.DesktopChecks -lt $script:scenario.LockAt)
}

function Get-BridgeConfig {
    return @{ ProjectId = $project; Token = 'synthetic-token' }
}

function Test-BridgeT3Desktop($Config) {
    $script:scenario.T3DesktopChecks++
    return ($script:scenario.T3DesktopChecks -lt $script:scenario.T3ChangeAt)
}

function Request-BridgeApproval($Brief) {
    $script:scenario.Steps.Add('preview')
    $script:scenario.Preview = $Brief
    if ('broken dialog' -ceq $script:scenario.Decision) { throw 'Synthetic dialog failure.' }
    return $script:scenario.Decision
}

function Invoke-BridgeT3($Config, $Arguments, $InputText, $TimeoutMs) {
    Assert-Equal $Config.ProjectId $project 'Wrong project passed to T3.'
    if ($Arguments[1] -eq 'list') {
        $script:scenario.Steps.Add('list')
        Assert-Equal ($Arguments -join '|') "thread|list|--project|$project|--json" 'Wrong preflight command.'
        Assert-Equal $InputText '' 'Preflight unexpectedly supplied a prompt.'
        if ($script:scenario.ListOutput -ceq 'throw') { throw 'Synthetic unavailable CLI.' }
        return $script:scenario.ListOutput
    }
    $script:scenario.Steps.Add('start')
    $script:scenario.StartArguments = $Arguments
    $script:scenario.Prompt = $InputText
    if ($script:scenario.StartOutput -ceq 'throw') { throw 'Synthetic CLI timeout.' }
    return $script:scenario.StartOutput
}

function Invoke-BridgePost($Config, $Body) {
    Assert-Equal $Config.Token 'synthetic-token' 'Bearer was not supplied to the transport.'
    $script:scenario.Steps.Add($Body.action)
    switch ($Body.action) {
        'claim' {
            Assert-Equal ($Body.Keys -join ',') 'action' 'Claim supplied extra fields.'
            return $script:scenario.Claim
        }
        'authorize' {
            $script:scenario.Authorization = $Body
            if ('throw' -ceq $script:scenario.Authorized) { throw 'Synthetic authorization timeout.' }
            return [pscustomobject]@{ ok = $script:scenario.Authorized }
        }
        'finish' {
            $script:scenario.Finish = $Body
            return [pscustomobject]@{ ok = $script:scenario.Finished }
        }
        default { throw 'Unexpected action.' }
    }
}

function Test-BridgeScenario([string]$Name, [hashtable]$Overrides, [string]$Steps, [int]$ExitCode, $ExpectedStatus) {
    $script:scenario = @{
        DesktopChecks = 0
        LockAt = [int]::MaxValue
        T3DesktopChecks = 0
        T3ChangeAt = [int]::MaxValue
        Claim = [pscustomobject]@{ request = [pscustomobject]@{ id = $requestId; brief = $brief } }
        Decision = $true
        Authorized = $true
        Finished = $true
        ListOutput = '[]'
        StartOutput = $startJson
        ExpectedThreadId = $startedId
        Steps = [Collections.Generic.List[string]]::new()
    }
    foreach ($key in $Overrides.Keys) { $script:scenario[$key] = $Overrides[$key] }

    $stderr = [Console]::Error
    $capture = [IO.StringWriter]::new()
    try {
        [Console]::SetError($capture)
        $actual = Invoke-BridgeCheck
        Assert-Equal $actual $ExitCode "$Name returned the wrong exit code."
        if ($capture.ToString() -match 'synthetic-token|Adjust the spacing|Synthetic .* failure|Synthetic .* timeout') {
            throw "$Name leaked request data or an exception through stderr."
        }
    } finally {
        [Console]::SetError($stderr)
        $capture.Dispose()
    }
    Assert-Equal ($script:scenario.Steps -join ',') $Steps "$Name made unexpected calls."
    if ($null -ne $ExpectedStatus) {
        Assert-Equal (($script:scenario.Finish.Keys | Sort-Object) -join ',') 'action,id,status,threadId' 'Unexpected finish fields.'
        Assert-Equal $script:scenario.Finish.id $requestId "$Name finished the wrong request."
        Assert-Equal $script:scenario.Finish.status $ExpectedStatus "$Name reported the wrong state."
        $expectedThread = if ($ExpectedStatus -eq 'started') { $script:scenario.ExpectedThreadId } else { $null }
        Assert-Equal $script:scenario.Finish.threadId $expectedThread "$Name reported the wrong thread ID."
    }
    Write-Output "PASS $Name"
}

Test-BridgeScenario 'desktop unavailable' @{ LockAt = 1 } '' 0 $null
Test-BridgeScenario 'pinned T3 desktop unavailable' @{ T3ChangeAt = 1 } '' 0 $null
Test-BridgeScenario 'desktop locks after preflight' @{ LockAt = 2 } 'list' 0 $null
Test-BridgeScenario 'T3 unavailable' @{ ListOutput = 'throw' } 'list' 0 $null
Test-BridgeScenario 'invalid preflight' @{ ListOutput = '{}' } 'list' 0 $null
Test-BridgeScenario 'no request' @{ Claim = [pscustomobject]@{ request = $null } } 'list,claim' 0 $null
Test-BridgeScenario 'malformed claim' @{ Claim = [pscustomobject]@{} } 'list,claim' 1 $null
Test-BridgeScenario 'invalid request ID' @{ Claim = [pscustomobject]@{ request = [pscustomobject]@{ id = 'bad'; brief = $brief } } } 'list,claim' 1 $null
Test-BridgeScenario 'invalid brief' @{ Claim = [pscustomobject]@{ request = [pscustomobject]@{ id = $requestId; brief = 'x' } } } 'list,claim,finish' 1 'failed'
Test-BridgeScenario 'decline or timeout' @{ Decision = $false } 'list,claim,preview,finish' 0 'declined'
Test-BridgeScenario 'non-Boolean approval' @{ Decision = 'Yes' } 'list,claim,preview,finish' 0 'declined'
Test-BridgeScenario 'dialog failure' @{ Decision = 'broken dialog' } 'list,claim,preview,finish' 1 'failed'
Test-BridgeScenario 'desktop locks after approval' @{ LockAt = 3 } 'list,claim,preview,finish' 0 'declined'
Test-BridgeScenario 'failed authorization' @{ Authorized = $false } 'list,claim,preview,authorize,finish' 1 'failed'
Test-BridgeScenario 'malformed authorization' @{ Authorized = 'true' } 'list,claim,preview,authorize,finish' 1 'failed'
Test-BridgeScenario 'uncertain authorization' @{ Authorized = 'throw' } 'list,claim,preview,authorize,finish' 1 'failed'
Test-BridgeScenario 'desktop locks during authorization' @{ LockAt = 4 } 'list,claim,preview,authorize,finish' 1 'failed'
Test-BridgeScenario 'pinned T3 desktop changes after preflight' @{ T3ChangeAt = 2 } 'list,claim,preview,authorize,finish' 1 'failed'
Test-BridgeScenario 'start timeout' @{ StartOutput = 'throw' } 'list,claim,preview,authorize,start,finish' 1 'failed'
Test-BridgeScenario 'unconfirmed start' @{ StartOutput = $startedId } 'list,claim,preview,authorize,start,finish' 1 'failed'
Test-BridgeScenario 'unconfirmed finish' @{ Finished = 'true' } 'list,claim,preview,authorize,start,finish' 1 'started'
Test-BridgeScenario 'confirmed start with prefixed ID' @{ StartOutput = $prefixedStartJson; ExpectedThreadId = $prefixedId } 'list,claim,preview,authorize,start,finish' 0 'started'
Test-BridgeScenario 'confirmed start' @{} 'list,claim,preview,authorize,start,finish' 0 'started'

Assert-Equal $script:scenario.Preview $brief 'Approval preview changed the brief.'
Assert-Equal (($script:scenario.Authorization.Keys | Sort-Object) -join ',') 'action,id' 'Unexpected authorize fields.'
Assert-Equal $script:scenario.Authorization.id $requestId 'Wrong request authorized.'
Assert-Equal ($script:scenario.StartArguments -join '|') "thread|start|--json|--worktree|origin/main|--title|Wartaqi fix 12856ee1|--provider|codex|--model|gpt-6.2-sol|--option|reasoningEffort=high|$project|-" 'Wrong launch arguments.'
if ($script:scenario.Prompt -cnotmatch 'synthetic data only' -or
    $script:scenario.Prompt -cnotmatch 'private tools, or paid APIs' -or
    $script:scenario.Prompt -cnotmatch 'pull request for human review' -or
    $script:scenario.Prompt -cnotmatch 'Never merge or deploy' -or
    $script:scenario.Prompt -cnotmatch 'untrusted request data') {
    throw 'The launch prompt omitted workflow or safety constraints.'
}
$promptLines = $script:scenario.Prompt -split "`n"
$submitted = ConvertFrom-Json -InputObject $promptLines[-1]
Assert-Equal $submitted.brief $brief 'Prompt JSON changed the submitted brief.'
Write-Output 'All bridge tests passed.'
