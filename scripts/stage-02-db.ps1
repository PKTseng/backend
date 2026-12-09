$ErrorActionPreference = 'Stop'

$action = 'status'
$psqlArguments = @()
if ($args.Count -gt 0) {
    $action = $args[0]
    $psqlArguments = @($args | Select-Object -Skip 1)
}
if ($action -notin @('start', 'stop', 'status', 'reset', 'psql')) {
    throw 'Usage: .\scripts\stage-02-db.ps1 start|stop|status|reset|psql [psql arguments]'
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$labDirectory = Join-Path $projectRoot '.lab'
$stageDirectory = Join-Path $labDirectory 'stage-02'
$installDirectory = Join-Path $stageDirectory 'pgsql'
$binDirectory = Join-Path $installDirectory 'bin'
$dataDirectory = Join-Path $stageDirectory 'data'
$logFile = Join-Path $stageDirectory 'postgres.log'
$adminPasswordFile = Join-Path $stageDirectory 'postgres-password.txt'
$pgCtl = Join-Path $binDirectory 'pg_ctl.exe'
$initDb = Join-Path $binDirectory 'initdb.exe'
$psql = Join-Path $binDirectory 'psql.exe'
$pgVersion = Join-Path $dataDirectory 'PG_VERSION'
$clientOptions = @('-X', '-w', '-h', '127.0.0.1', '-p', '55432', '-v', 'ON_ERROR_STOP=1')

foreach ($path in @($labDirectory, $stageDirectory, $installDirectory, $binDirectory, $dataDirectory, $logFile, $adminPasswordFile)) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "The PostgreSQL lab path must stay inside this workspace: $path"
    }
}

function Test-LabRunning {
    if (-not (Test-Path -LiteralPath $pgVersion -PathType Leaf)) {
        return $false
    }

    & $pgCtl status -D $dataDirectory | Out-Null
    switch ($LASTEXITCODE) {
        0 { return $true }
        3 { return $false }
        default { throw "Could not check PostgreSQL status (pg_ctl exit code $LASTEXITCODE)." }
    }
}

function Initialize-LabCluster {
    if (Test-Path -LiteralPath $pgVersion -PathType Leaf) {
        return
    }

    if (-not (Test-Path -LiteralPath $adminPasswordFile)) {
        $bytes = [byte[]]::new(32)
        $random = [Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            $random.GetBytes($bytes)
        } finally {
            $random.Dispose()
        }
        [IO.File]::WriteAllText($adminPasswordFile, [Convert]::ToBase64String($bytes) + [Environment]::NewLine)
    }

    & $initDb -D $dataDirectory -U postgres --auth=scram-sha-256 --encoding=UTF8 --no-locale --pwfile $adminPasswordFile
    if ($LASTEXITCODE -ne 0) {
        throw "Could not initialize PostgreSQL (initdb exit code $LASTEXITCODE)."
    }
}

function Stop-LabServer {
    & $pgCtl stop -D $dataDirectory -m fast -w -t 30
    if ($LASTEXITCODE -ne 0) {
        throw "Could not stop PostgreSQL (pg_ctl exit code $LASTEXITCODE)."
    }
}

function Initialize-LabDatabase([bool]$Reset) {
    $previousPassword = $env:PGPASSWORD
    try {
        $env:PGPASSWORD = [IO.File]::ReadAllText($adminPasswordFile).Trim()
        $adminOptions = $clientOptions + @('-U', 'postgres', '-d', 'postgres')
        $serverDirectory = & $psql @adminOptions -A -t -c 'SHOW data_directory'
        if (($LASTEXITCODE -ne 0) -or ([IO.Path]::GetFullPath($serverDirectory) -ne $dataDirectory)) {
            throw 'The PostgreSQL server at 127.0.0.1:55432 is not the workspace cluster.'
        }

        if ($Reset) {
            & $psql @adminOptions -c 'DROP DATABASE IF EXISTS system_design_lab'
            if ($LASTEXITCODE -ne 0) {
                throw 'Could not drop system_design_lab. Close the active lab connections before retrying.'
            }
        }

        $bootstrapSql = @'
SELECT 'CREATE ROLE lab LOGIN PASSWORD ''local-lab-only'''
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lab')
\gexec
SELECT 'CREATE DATABASE system_design_lab OWNER lab'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'system_design_lab')
\gexec
'@
        $bootstrapSql | & $psql @adminOptions
        if ($LASTEXITCODE -ne 0) {
            throw 'Could not prepare the system_design_lab database.'
        }
    } finally {
        $env:PGPASSWORD = $previousPassword
    }
}

if ($Action -in @('status', 'stop') -and -not (Test-Path -LiteralPath $pgVersion -PathType Leaf)) {
    Write-Host 'The PostgreSQL lab has not been initialized.'
    return
}
foreach ($file in @($pgCtl, $initDb, $psql)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw 'Run .\scripts\stage-02-install.ps1 to install portable PostgreSQL.'
    }
}

$running = Test-LabRunning
switch ($Action) {
    'status' {
        if ($running) {
            Write-Host 'The PostgreSQL lab is running on 127.0.0.1:55432.'
        } else {
            Write-Host 'The PostgreSQL lab is stopped.'
        }
    }
    'stop' {
        if ($running) {
            Stop-LabServer
        } else {
            Write-Host 'The PostgreSQL lab is already stopped.'
        }
    }
    'psql' {
        if (-not $running) {
            throw 'Run .\scripts\stage-02-db.ps1 start to start the PostgreSQL lab.'
        }
        $previousPassword = $env:PGPASSWORD
        try {
            $env:PGPASSWORD = 'local-lab-only'
            & $psql @clientOptions -U lab -d system_design_lab @psqlArguments
            if ($LASTEXITCODE -ne 0) {
                throw "The PostgreSQL client exited with code $LASTEXITCODE."
            }
        } finally {
            $env:PGPASSWORD = $previousPassword
        }
    }
    default {
        if (-not $running) {
            Initialize-LabCluster
            & $pgCtl start -D $dataDirectory -l $logFile -w -t 30 -o '-h 127.0.0.1 -p 55432'
            if ($LASTEXITCODE -ne 0) {
                throw "Could not start PostgreSQL. Check $logFile."
            }
        }
        try {
            Initialize-LabDatabase ($Action -eq 'reset')
        } catch {
            if (-not $running) {
                Stop-LabServer
            }
            throw
        }
        Write-Host 'PostgreSQL lab ready at 127.0.0.1:55432 (database system_design_lab, user lab).'
    }
}
