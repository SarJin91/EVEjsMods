# SPDX-License-Identifier: AGPL-3.0-only
$PythonToolsOwner = 'Custom Types client data'
$PythonToolsRelative = '_local\customTypes-client\python'
$PythonToolsPackages = @('Pillow>=10,<13')
$Python3MinVersion = '3.11'
$Python3MaxVersion = '3.14'
$PythonToolsStampFormat = 'customtypes-client-python-tools 1'
$Python27Url = 'https://www.python.org/ftp/python/2.7.18/python-2.7.18.amd64.msi'
$Python27Md5 = 'a425c758d38f8e28b56f4724b499239a'
$Python27Size = 20598784
$Python3PackageVersion = '3.12.10'
$Python3PackageUrl = 'https://api.nuget.org/v3-flatcontainer/python/3.12.10/python.3.12.10.nupkg'
$Python3PackageSha256 = '0eb85c2dfccccf1b17352de4c397f69194035b7d37149eacc16f1147d93de3b8'
$Python3PackageSize = 14515433
$Python3Manual = "install 64-bit Python 3.12 from https://www.python.org/downloads/ (tick `"Add python.exe to PATH`") and enable '$PythonToolsOwner' again"

function Get-PythonToolsLayout([string]$EvejsRoot) {
    $own = Join-Path $EvejsRoot $PythonToolsRelative
    $suite = Join-Path $EvejsRoot 'tools\.elysian-suite'
    return [ordered]@{
        root = $own
        ownVenv = Join-Path $own 'venv'
        ownVenvPython = Join-Path $own 'venv\Scripts\python.exe'
        ownStamp = Join-Path $own 'venv\.customtypes-client-stamp'
        ownPython27Root = Join-Path $own 'python27'
        ownPython27 = Join-Path $own 'python27\python.exe'
        ownDownloads = Join-Path $own 'downloads'
        ownPython3Root = Join-Path $own 'python3'
        ownPython3 = Join-Path $own 'python3\python.exe'
        ownPython3Partial = Join-Path $own 'python3.partial'
        suiteVenv = Join-Path $suite 'venv'
        suiteVenvPython = Join-Path $suite 'venv\Scripts\python.exe'
        suitePil = Join-Path $suite 'venv\Lib\site-packages\PIL'
        suitePython27 = Join-Path $suite 'runtime\python27\python.exe'
    }
}

function Get-PythonToolsStamp([System.Collections.IDictionary]$Layout) {
    return (@($PythonToolsStampFormat) + $PythonToolsPackages + @($Layout.ownVenv)) -join "`n"
}

function Test-Python27Runtime([string]$Python) {
    $directory = Split-Path -Parent $Python
    return (Test-Path -LiteralPath $Python -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $directory 'python27.dll') -PathType Leaf)
}

function Test-PythonCode([string]$Executable, [string]$Code) {
    $ErrorActionPreference = 'Continue'
    if (-not $Executable -or -not (Test-Path -LiteralPath $Executable -PathType Leaf)) { return $false }
    try {
        $global:LASTEXITCODE = 1
        & $Executable -I -c $Code 2>$null | Out-Null
        return $LASTEXITCODE -eq 0
    } catch {
        return $false
    }
}

function Test-VenvBase([string]$Venv) {
    $config = Join-Path $Venv 'pyvenv.cfg'
    if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { return $false }
    foreach ($line in [System.IO.File]::ReadAllLines($config)) {
        if ($line -match '^\s*home\s*=\s*(.+?)\s*$') {
            $base = Join-Path $Matches[1] 'python.exe'
            if ([System.IO.File]::Exists($base) -or (Test-Path -LiteralPath $base -PathType Leaf)) { return $true }
            # A Store Python base can sit behind an alias or a folder the user cannot list, so ask the venv itself.
            return Test-PythonCode (Join-Path $Venv 'Scripts\python.exe') 'import sys'
        }
    }
    return $false
}

function Get-Python3VersionCheck {
    $low = '(' + ($Python3MinVersion -replace '\.', ',') + ')'
    $high = '(' + ($Python3MaxVersion -replace '\.', ',') + ')'
    return "import sys; raise SystemExit(0 if $low <= sys.version_info[:2] <= $high else 1)"
}

function Test-PythonToolsVenv([string]$Python, [string]$Venv, [switch]$Probe) {
    if (-not (Test-VenvBase $Venv)) { return $false }
    if ($Probe) { return Test-PythonCode $Python ('import PIL; ' + (Get-Python3VersionCheck)) }
    return $true
}

function Resolve-PythonTools([string]$EvejsRoot, [switch]$Probe) {
    $layout = Get-PythonToolsLayout $EvejsRoot
    $tools = [ordered]@{ python = $null; pythonSource = $null; python27 = $null; python27Source = $null }
    $stamp = $null
    if (Test-Path -LiteralPath $layout.ownStamp -PathType Leaf) {
        $stamp = [System.IO.File]::ReadAllText($layout.ownStamp).Trim()
    }
    $ownVenv = (Test-Path -LiteralPath $layout.ownVenvPython -PathType Leaf) -and
        $stamp -eq (Get-PythonToolsStamp $layout) -and
        (Test-PythonToolsVenv $layout.ownVenvPython $layout.ownVenv -Probe:$Probe)
    if ($ownVenv) {
        $tools.python = $layout.ownVenvPython; $tools.pythonSource = 'own'
    } elseif ((Test-Path -LiteralPath $layout.suiteVenvPython -PathType Leaf) -and
        (Test-Path -LiteralPath $layout.suitePil -PathType Container) -and
        (Test-PythonToolsVenv $layout.suiteVenvPython $layout.suiteVenv -Probe:$Probe)) {
        $tools.python = $layout.suiteVenvPython; $tools.pythonSource = 'suite'
    }
    if (Test-Python27Runtime $layout.ownPython27) {
        $tools.python27 = $layout.ownPython27; $tools.python27Source = 'own'
    } elseif (Test-Python27Runtime $layout.suitePython27) {
        $tools.python27 = $layout.suitePython27; $tools.python27Source = 'suite'
    }
    return $tools
}

function Get-PythonToolsLastLine([string]$Text) {
    $lines = @($Text -split '\r?\n' | Where-Object { $_.Trim() -ne '' })
    if ($lines.Count -eq 0) { return 'no output' }
    return $lines[$lines.Count - 1].Trim()
}

function Write-PythonToolsLog([string]$Log, [string]$Text) {
    $directory = Split-Path -Parent $Log
    [System.IO.Directory]::CreateDirectory($directory) | Out-Null
    [System.IO.File]::AppendAllText($Log, $Text.TrimEnd() + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
}

function Get-PythonToolsDetails([string]$Log) {
    if ($Log -and (Test-Path -LiteralPath $Log -PathType Leaf)) { return " Details: $Log" }
    return ''
}

function Invoke-PythonToolsCommand([string]$Executable, [string[]]$Arguments, [string]$Log) {
    $ErrorActionPreference = 'Continue'
    Write-PythonToolsLog $Log ('> ' + $Executable + ' ' + ($Arguments -join ' '))
    try {
        $global:LASTEXITCODE = 1
        $output = & $Executable @Arguments 2>&1 | ForEach-Object { "$_" } | Out-String
        $code = $LASTEXITCODE
    } catch {
        $output = $_.Exception.Message
        $code = 1
    }
    Write-PythonToolsLog $Log ($output + "exit $code")
    return [ordered]@{ code = $code; output = $output }
}

function Test-Python3Version([string]$Executable) {
    return Test-PythonCode $Executable (Get-Python3VersionCheck)
}

function Find-Python3 {
    $ErrorActionPreference = 'Continue'
    $candidates = New-Object System.Collections.Generic.List[string]
    $py = Get-Command py.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($py) {
        foreach ($selector in @('-3.12', '-3')) {
            $resolved = & $py.Source $selector -c 'import sys; print(sys.executable)' 2>$null
            if ($LASTEXITCODE -eq 0 -and $resolved) { $candidates.Add([string]($resolved | Select-Object -First 1)) }
        }
    }
    $python = Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($python) { $candidates.Add($python.Source) }
    if ($env:LOCALAPPDATA) {
        $localPrograms = Join-Path $env:LOCALAPPDATA 'Programs\Python'
        if (Test-Path -LiteralPath $localPrograms -PathType Container) {
            Get-ChildItem -LiteralPath $localPrograms -Filter python.exe -Recurse -ErrorAction SilentlyContinue |
                ForEach-Object { $candidates.Add($_.FullName) }
        }
    }
    foreach ($candidate in $candidates) {
        if (Test-Python3Version $candidate) { return (Resolve-Path -LiteralPath $candidate).Path }
    }
    return $null
}

function Test-Python27Installer([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    if ((Get-Item -LiteralPath $Path).Length -ne $Python27Size) { return $false }
    return (Get-FileHash -LiteralPath $Path -Algorithm MD5).Hash -eq $Python27Md5.ToUpperInvariant()
}

function Save-PythonToolsDownload([string]$Url, [string]$OutFile) {
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $Url -OutFile $OutFile -UseBasicParsing -ErrorAction Stop
}

function Save-Python27Installer([string]$Msi, [string]$Log) {
    $partial = $Msi + '.partial'
    if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force -ErrorAction Stop }
    Write-PythonToolsLog $Log "> download $Python27Url"
    try {
        Save-PythonToolsDownload $Python27Url $partial
    } catch {
        Write-PythonToolsLog $Log $_.Exception.Message
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue }
        throw ("Downloading Python 2.7 failed ($(Get-PythonToolsLastLine $_.Exception.Message)). Check the internet connection, then enable '$PythonToolsOwner' again." + (Get-PythonToolsDetails $Log))
    }
    if (-not (Test-Python27Installer $partial)) {
        Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
        Write-PythonToolsLog $Log 'size or MD5 of the download does not match'
        throw ("The downloaded Python 2.7 installer is damaged. Check the internet connection, then enable '$PythonToolsOwner' again." + (Get-PythonToolsDetails $Log))
    }
    Move-Item -LiteralPath $partial -Destination $Msi -Force -ErrorAction Stop
}

function Install-Python27([System.Collections.IDictionary]$Layout, [string]$Log) {
    $extract = Join-Path $Layout.root 'python27.extract'
    $partial = Join-Path $Layout.root 'python27.partial'
    foreach ($stale in @($extract, $partial, $Layout.ownPython27Root)) {
        if (Test-Path -LiteralPath $stale) { Remove-Item -LiteralPath $stale -Recurse -Force -ErrorAction Stop }
    }
    [System.IO.Directory]::CreateDirectory($Layout.ownDownloads) | Out-Null
    $msi = Join-Path $Layout.ownDownloads 'python-2.7.18.amd64.msi'
    if ((Test-Path -LiteralPath $msi) -and -not (Test-Python27Installer $msi)) {
        Write-PythonToolsLog $Log "removing the damaged $msi"
        Remove-Item -LiteralPath $msi -Force -ErrorAction Stop
    }
    if (-not (Test-Path -LiteralPath $msi)) { Save-Python27Installer $msi $Log }
    [System.IO.Directory]::CreateDirectory($extract) | Out-Null
    Write-PythonToolsLog $Log "> msiexec /a $msi TARGETDIR=$extract"
    $arguments = @('/a', "`"$msi`"", '/qn', "TARGETDIR=`"$extract`"")
    $process = Start-Process msiexec.exe -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden
    Write-PythonToolsLog $Log "exit $($process.ExitCode)"
    if ($process.ExitCode -ne 0) {
        throw ("Preparing the Python 2.7 runtime failed (MSI exit $($process.ExitCode)). Enable '$PythonToolsOwner' again; if it fails again, delete $($Layout.root) and retry." + (Get-PythonToolsDetails $Log))
    }
    $found = Get-ChildItem -LiteralPath $extract -Filter python.exe -Recurse | Select-Object -First 1
    if (-not $found) {
        throw ("Preparing the Python 2.7 runtime failed (no python.exe in the installer). Delete $($Layout.root), then enable '$PythonToolsOwner' again." + (Get-PythonToolsDetails $Log))
    }
    [System.IO.Directory]::CreateDirectory($partial) | Out-Null
    Get-ChildItem -LiteralPath $found.Directory.FullName | Where-Object { $_.Extension -ne '.msi' } |
        Copy-Item -Destination $partial -Recurse -Force -ErrorAction Stop
    if (-not (Test-Python27Runtime (Join-Path $partial 'python.exe'))) {
        throw ("Preparing the Python 2.7 runtime failed (python27.dll is missing). Delete $($Layout.root), then enable '$PythonToolsOwner' again." + (Get-PythonToolsDetails $Log))
    }
    [System.IO.Directory]::Move($partial, $Layout.ownPython27Root)
    Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue
    return $Layout.ownPython27
}

function Remove-PythonToolsItem([System.IO.FileSystemInfo]$Item) {
    $attributes = $Item.Attributes
    $directory = $Item -is [System.IO.DirectoryInfo]
    if ($attributes -band [System.IO.FileAttributes]::ReparsePoint) {
        # The recursive .NET Framework delete fails on junctions, so a link is removed on its own and never entered.
        if ($directory) { [System.IO.Directory]::Delete($Item.FullName, $false) } else { [System.IO.File]::Delete($Item.FullName) }
        return
    }
    if ($attributes -band [System.IO.FileAttributes]::ReadOnly) {
        $Item.Attributes = [System.IO.FileAttributes]([int]$attributes -band (-bnot [int][System.IO.FileAttributes]::ReadOnly))
    }
    if ($directory) {
        foreach ($child in $Item.GetFileSystemInfos()) { Remove-PythonToolsItem $child }
        [System.IO.Directory]::Delete($Item.FullName, $false)
    } else {
        [System.IO.File]::Delete($Item.FullName)
    }
}

function Remove-PythonToolsPath([string]$Path) {
    if ([System.IO.Directory]::Exists($Path)) {
        Remove-PythonToolsItem (New-Object System.IO.DirectoryInfo($Path))
    } elseif ([System.IO.File]::Exists($Path)) {
        Remove-PythonToolsItem (New-Object System.IO.FileInfo($Path))
    }
}

function Clear-PythonToolsLeftovers([System.Collections.IDictionary]$Layout, [string]$Log, [string[]]$Paths = @()) {
    try {
        foreach ($path in @($Layout.ownPython3Partial) + $Paths) { Remove-PythonToolsPath $path }
        if ([System.IO.Directory]::Exists($Layout.ownDownloads)) {
            foreach ($file in [System.IO.Directory]::GetFiles($Layout.ownDownloads, '*.partial')) { Remove-PythonToolsPath $file }
        }
    } catch {
        $reason = $_.Exception.GetBaseException().Message
        Write-PythonToolsLog $Log $reason
        $failure = New-Object System.InvalidOperationException("Removing the files of an earlier installation failed ($(Get-PythonToolsLastLine $reason)). Close the programs that use $($Layout.root), then enable '$PythonToolsOwner' again; if it fails again, restart Windows and retry." + (Get-PythonToolsDetails $Log))
        $failure.Data['PythonToolsFilesInUse'] = $true
        throw $failure
    }
}

function Test-Python3Package([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    if ((Get-Item -LiteralPath $Path).Length -ne $Python3PackageSize) { return $false }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $Python3PackageSha256.ToUpperInvariant()
}

function Save-Python3Package([string]$Package, [string]$Log) {
    $partial = $Package + '.partial'
    Remove-PythonToolsPath $partial
    Write-PythonToolsLog $Log "> download $Python3PackageUrl"
    try {
        Save-PythonToolsDownload $Python3PackageUrl $partial
    } catch {
        Write-PythonToolsLog $Log $_.Exception.Message
        Remove-PythonToolsPath $partial
        throw ("Downloading Python 3.12 failed ($(Get-PythonToolsLastLine $_.Exception.Message)). Check the internet connection and enable '$PythonToolsOwner' again, or $Python3Manual." + (Get-PythonToolsDetails $Log))
    }
    if (-not (Test-Python3Package $partial)) {
        Remove-PythonToolsPath $partial
        Write-PythonToolsLog $Log 'size or SHA256 of the download does not match'
        throw ("The downloaded Python 3.12 package is damaged. Check the internet connection and enable '$PythonToolsOwner' again, or $Python3Manual." + (Get-PythonToolsDetails $Log))
    }
    Move-Item -LiteralPath $partial -Destination $Package -Force -ErrorAction Stop
}

function Install-Python3Portable([System.Collections.IDictionary]$Layout, [string]$Log) {
    Clear-PythonToolsLeftovers $Layout $Log @($Layout.ownPython3Root)
    [System.IO.Directory]::CreateDirectory($Layout.ownDownloads) | Out-Null
    $package = Join-Path $Layout.ownDownloads "python.$Python3PackageVersion.nupkg"
    if ((Test-Path -LiteralPath $package) -and -not (Test-Python3Package $package)) {
        Write-PythonToolsLog $Log "removing the damaged $package"
        Remove-PythonToolsPath $package
    }
    if (-not (Test-Path -LiteralPath $package)) { Save-Python3Package $package $Log }
    $partial = $Layout.ownPython3Partial
    Write-PythonToolsLog $Log "> unpack $package to $partial"
    try {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($package, $partial)
        $python = Join-Path $partial 'tools\python.exe'
        if (-not (Test-Python3Version $python)) { throw "$python does not start" }
        [System.IO.Directory]::Move((Join-Path $partial 'tools'), $Layout.ownPython3Root)
    } catch {
        Write-PythonToolsLog $Log $_.Exception.Message
        Remove-PythonToolsPath $partial
        throw ("Preparing the downloaded Python 3.12 failed ($(Get-PythonToolsLastLine $_.Exception.Message)). Delete $($Layout.root) and enable '$PythonToolsOwner' again, or $Python3Manual." + (Get-PythonToolsDetails $Log))
    }
    Remove-PythonToolsPath $partial
    Write-PythonToolsLog $Log "Python 3.12 ready in $($Layout.ownPython3Root)"
    return $Layout.ownPython3
}

function Select-Python3Base([System.Collections.IDictionary]$Layout) {
    if (Test-Python3Version $Layout.ownPython3) { return $Layout.ownPython3 }
    return Find-Python3
}

function Install-ToolsVenv([System.Collections.IDictionary]$Layout, [string]$Python3, [string]$Log) {
    if (Test-Path -LiteralPath $Layout.ownVenv) {
        Write-PythonToolsLog $Log "rebuilding $($Layout.ownVenv)"
        Clear-PythonToolsLeftovers $Layout $Log @($Layout.ownVenv)
    }
    $run = Invoke-PythonToolsCommand $Python3 @('-I', '-m', 'venv', $Layout.ownVenv) $Log
    if ($run.code -ne 0 -or -not (Test-Path -LiteralPath $Layout.ownVenvPython -PathType Leaf)) {
        throw ("Creating the Python environment failed ($(Get-PythonToolsLastLine $run.output)). Install 64-bit Python 3.12 from https://www.python.org/downloads/, then enable '$PythonToolsOwner' again." + (Get-PythonToolsDetails $Log))
    }
    $arguments = @('-I', '-m', 'pip', 'install', '--disable-pip-version-check', '--only-binary=:all:') + $PythonToolsPackages
    $run = Invoke-PythonToolsCommand $Layout.ownVenvPython $arguments $Log
    if ($run.code -eq 0) { $run = Invoke-PythonToolsCommand $Layout.ownVenvPython @('-I', '-c', 'import PIL') $Log }
    if ($run.code -ne 0) {
        throw ("Downloading Pillow failed ($(Get-PythonToolsLastLine $run.output)). Check the internet connection, then enable '$PythonToolsOwner' again; if it fails again, install 64-bit Python 3.12 from https://www.python.org/downloads/." + (Get-PythonToolsDetails $Log))
    }
    [System.IO.File]::WriteAllText($Layout.ownStamp, (Get-PythonToolsStamp $Layout), (New-Object System.Text.UTF8Encoding($false)))
    return $Layout.ownVenvPython
}

function Install-PythonTools([string]$EvejsRoot, [string]$Log) {
    $layout = Get-PythonToolsLayout $EvejsRoot
    Clear-PythonToolsLeftovers $layout $Log
    $tools = Resolve-PythonTools $EvejsRoot -Probe
    if ($tools.python -and $tools.python27) { return $tools }
    $python3 = $null
    if (-not $tools.python) {
        $python3 = Select-Python3Base $layout
        if (-not $python3) {
            Write-PythonToolsLog $Log "no Python $Python3MinVersion to $Python3MaxVersion found"
            $python3 = Install-Python3Portable $layout $Log
        }
        Write-PythonToolsLog $Log "Python 3: $python3"
    }
    if (-not $tools.python27) { Install-Python27 $layout $Log | Out-Null }
    if (-not $tools.python) {
        try {
            Install-ToolsVenv $layout $python3 $Log | Out-Null
        } catch {
            if ($python3 -eq $layout.ownPython3 -or $_.Exception.Data['PythonToolsFilesInUse']) { throw }
            Write-PythonToolsLog $Log "the environment on $python3 failed, switching to Python $Python3PackageVersion"
            $python3 = Install-Python3Portable $layout $Log
            Install-ToolsVenv $layout $python3 $Log | Out-Null
        }
    }
    $tools = Resolve-PythonTools $EvejsRoot
    $missing = @()
    if (-not $tools.python) { $missing += 'Python 3 environment' }
    if (-not $tools.python27) { $missing += 'Python 2.7 runtime' }
    if ($missing.Count -gt 0) {
        throw ("The Python tools for the client data are still incomplete after the installation ($($missing -join ', ')). Delete $($layout.root), then enable '$PythonToolsOwner' again." + (Get-PythonToolsDetails $Log))
    }
    return $tools
}
