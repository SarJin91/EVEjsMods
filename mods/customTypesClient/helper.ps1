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

function Install-PythonTools([string]$Root, [string]$Python, [string]$Python27) {
    $ErrorActionPreference = 'Continue'
    $bootstrap = Join-Path $Root 'tools\ElysianToolSuite\Bootstrap.ps1'
    if (-not (Test-Path -LiteralPath $bootstrap -PathType Leaf)) {
        throw "The Python tools for the client data are missing and their installer was not found ($bootstrap)."
    }
    $log = Join-Path (Get-StateDirectory) ('helper-' + (Get-Date -Format 'yyyyMMdd-HHmmss-ffffff') + '-bootstrap.log')
    $shell = (Get-Process -Id $PID).Path
    $output = & $shell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $bootstrap -Tool ItemForge -NoLaunch 2>&1 | Out-String
    $code = $LASTEXITCODE
    [System.IO.File]::AppendAllText($log, $output, $utf8)
    $ready = (Test-Path -LiteralPath $Python -PathType Leaf) -and (Test-Path -LiteralPath $Python27 -PathType Leaf)
    if ($code -ne 0 -and -not $ready) {
        $last = Get-LastLine $output
        $hint = 'Run tools\Launch-Elysian-Tools.bat once, then enable the package again.'
        if ($output -match 'winget') { $hint = "Install Python 3.12 from python.org, then enable '$displayName' again." }
        throw "Installing the Python tools for the client data failed: $last $hint Details: $log"
    }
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
    $output = & $Python -B $script --request $RequestPath --result $ResultPath 2>&1 | Out-String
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
    $root = Get-EveJSRoot
    $suite = Join-Path $root 'tools\.elysian-suite'
    $python = Join-Path $suite 'venv\Scripts\python.exe'
    $python27 = Join-Path $suite 'runtime\python27\python.exe'
    $hasPython = Test-Path -LiteralPath $python -PathType Leaf
    $hasTools = $hasPython -and (Test-Path -LiteralPath $python27 -PathType Leaf)
    if ($action -eq 'install' -or $action -eq 'recover') {
        if (-not $hasTools) { Install-PythonTools $root $python $python27 }
    } elseif (-not $hasPython) {
        if ($action -eq 'prepare_disable' -or $action -eq 'prepare_remove') {
            Save-Reply (Complete-WithoutTools)
            exit 0
        }
        throw "The Python tools for the client data are not installed. Enable '$displayName' again to install them, or disable it to play without custom items."
    }
    if (-not (Invoke-Helper $python)) { exit 1 }
    exit 0
} catch {
    Save-Reply (New-Reply 'failed' $_.Exception.Message $null)
    exit 1
}
