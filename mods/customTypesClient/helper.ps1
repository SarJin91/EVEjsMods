# SPDX-License-Identifier: AGPL-3.0-only AND GPL-3.0-only
param(
    [Parameter(Mandatory = $true)][string]$RequestPath,
    [Parameter(Mandatory = $true)][string]$ResultPath
)
$ErrorActionPreference = 'Stop'
$protocol = 'evejs_launcher_mod_v1'
$displayName = 'Custom Types client data'
$receiptRelative = '_local/mod-receipts/customTypesClient.json'
$stateRelative = '_local\customTypes-client'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$request = $null
$toolsScript = Join-Path $PSScriptRoot 'python_tools.ps1'

function New-Reply {
    param([string]$State, [string]$Message, $Receipt)
    $text = ($Message -replace '\s+', ' ').Trim()
    if ($text.Length -gt 4096) { $text = $text.Substring(0, 4096) }
    $requestId = 'invalid-request'
    if ($null -ne $request -and $request.requestId) { $requestId = [string]$request.requestId }
    $reply = [ordered]@{
        protocol = $protocol; requestId = $requestId; success = ($State -ne 'failed'); state = $State; message = $text
        restartRequired = @(); contributions = @(); environment = @{}; arguments = @()
    }
    if ($null -ne $Receipt) { $reply.receipt = $Receipt }
    return $reply
}

function Save-Reply($Reply) {
    [System.IO.File]::WriteAllText($ResultPath, ($Reply | ConvertTo-Json -Depth 10 -Compress), $utf8)
}

function Get-LastLine([string]$Text) {
    $lines = @($Text -split '\r?\n' | Where-Object { $_.Trim() -ne '' })
    if ($lines.Count -eq 0) { return 'no output' }
    return $lines[$lines.Count - 1].Trim()
}

function Get-EveJSRoot {
    foreach ($candidate in @([string]$request.mod.root, [string]$request.runtime.evejsRoot)) {
        if ($candidate -and (Test-Path -LiteralPath (Join-Path $candidate 'mods') -PathType Container)) { return $candidate }
    }
    return [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
}

function Get-StateDirectory {
    $client = [string]$request.runtime.clientRoot
    if (-not $client) { throw 'No EVE client folder is selected in the launcher.' }
    if (-not (Test-Path -LiteralPath $client -PathType Container)) {
        throw "The EVE client folder $client does not exist. Check the client folder in the launcher."
    }
    $directory = Join-Path $client $stateRelative
    [System.IO.Directory]::CreateDirectory($directory) | Out-Null
    return $directory
}

function Complete-WithoutTools {
    $client = [string]$request.runtime.clientRoot
    if (-not $client -or -not (Test-Path -LiteralPath $client -PathType Container)) {
        throw 'No EVE client folder is selected in the launcher.'
    }
    $receiptPath = Join-Path $client $receiptRelative
    if ([System.IO.File]::Exists($receiptPath)) {
        $existing = [System.IO.File]::ReadAllText($receiptPath) | ConvertFrom-Json
        if ($existing.state -ne 'restored') {
            throw "The Python tools for the client data are missing, so the applied data cannot be removed. Enable '$displayName' again to install them, then disable it."
        }
    }
    $receipt = [ordered]@{schemaVersion = 1; modIdentity = [string]$request.mod.identity; clientRoot = $client; state = 'restored'}
    $directory = [System.IO.Path]::GetDirectoryName($receiptPath)
    [System.IO.Directory]::CreateDirectory($directory) | Out-Null
    $temporary = $receiptPath + '.tmp'
    [System.IO.File]::WriteAllText($temporary, ($receipt | ConvertTo-Json -Compress), $utf8)
    if ([System.IO.File]::Exists($receiptPath)) { [System.IO.File]::Delete($receiptPath) }
    [System.IO.File]::Move($temporary, $receiptPath)
    return (New-Reply 'ready' 'No custom item data is applied to this client.' ([ordered]@{base = 'client'; path = $receiptRelative; state = 'restored'; schemaVersion = 1}))
}

function Invoke-Helper([string]$Python) {
    $ErrorActionPreference = 'Continue'
    $script = Join-Path $PSScriptRoot 'launcher_helper.py'
    $output = & $Python -B $script --request $RequestPath --result $ResultPath 2>&1 | ForEach-Object { "$_" } | Out-String
    $reply = $null
    if ([System.IO.File]::Exists($ResultPath)) {
        try { $reply = [System.IO.File]::ReadAllText($ResultPath) | ConvertFrom-Json } catch { $reply = $null }
    }
    if ($null -eq $reply -or $reply.protocol -ne $protocol -or [string]$reply.requestId -ne [string]$request.requestId) {
        throw ("The $displayName helper stopped without a reply: " + (Get-LastLine $output))
    }
    return [bool]$reply.success
}

try {
    $request = [System.IO.File]::ReadAllText($RequestPath) | ConvertFrom-Json
    if ($request.protocol -ne $protocol) { throw 'Unsupported request protocol.' }
    $action = [string]$request.action
    if (-not (Test-Path -LiteralPath $toolsScript -PathType Leaf)) {
        throw "The package file python_tools.ps1 is missing. Reinstall '$displayName' in the launcher."
    }
    try {
        . $toolsScript
    } catch {
        throw "The package file python_tools.ps1 could not be loaded ($($_.Exception.Message)). Reinstall '$displayName' in the launcher."
    }
    foreach ($name in @('PYTHONHOME', 'PYTHONPATH')) { [System.Environment]::SetEnvironmentVariable($name, $null, 'Process') }
    $root = Get-EveJSRoot
    $repair = $action -eq 'install' -or $action -eq 'recover'
    $tools = Resolve-PythonTools $root -Probe:$repair
    if ($repair) {
        if (-not ($tools.python -and $tools.python27)) {
            $log = Join-Path (Get-StateDirectory) ('helper-' + (Get-Date -Format 'yyyyMMdd-HHmmss-ffffff') + '-python-tools.log')
            $tools = Install-PythonTools $root $log
        }
    } elseif (-not $tools.python) {
        if ($action -eq 'prepare_disable' -or $action -eq 'prepare_remove') {
            Save-Reply (Complete-WithoutTools)
            exit 0
        }
        throw "The Python tools for the client data are not installed. Enable '$displayName' again to install them, or disable it to play without custom items."
    }
    if ($tools.python27) { $env:EVEJS_CLIENT_PYTHON27 = $tools.python27 }
    if (-not (Invoke-Helper $tools.python)) { exit 1 }
    exit 0
} catch {
    Save-Reply (New-Reply 'failed' $_.Exception.Message $null)
    exit 1
}
