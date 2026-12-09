$ErrorActionPreference = 'Stop'

$action = 'status'
$cliArgs = @()
if ($args.Count -gt 0) {
    $action = $args[0]
    $cliArgs = @($args | Select-Object -Skip 1)
}
if ($action -notin @('start', 'stop', 'status', 'reset', 'cli')) {
    throw 'Usage: .\scripts\stage-07-redis.ps1 start|stop|status|reset|cli [redis-cli args]'
}

$distro = 'system-design-lab'
$port = 56379
$pidFile = '/tmp/stage-07-redis.pid'
$logFile = '/tmp/stage-07-redis.log'

function Invoke-Wsl([string]$Command) {
    & wsl.exe -d $distro -- sh -c $Command
    return $LASTEXITCODE
}

function Test-RedisRunning {
    $code = Invoke-Wsl "redis-cli -h 127.0.0.1 -p $port ping >/dev/null 2>&1"
    return ($code -eq 0)
}

switch ($action) {
    'status' {
        if (Test-RedisRunning) {
            Write-Host "Redis lab is running on 127.0.0.1:$port."
        } else {
            Write-Host 'Redis lab is stopped.'
        }
    }
    'start' {
        if (-not (Test-RedisRunning)) {
            $startCmd = "redis-server --bind 127.0.0.1 --port $port --protected-mode yes --save '' --appendonly no --daemonize yes --pidfile $pidFile --logfile $logFile"
            $code = Invoke-Wsl $startCmd
            if ($code -ne 0) { throw "Failed to start Redis in WSL2 (exit $code)." }
            for ($i = 0; $i -lt 20; $i++) {
                if (Test-RedisRunning) { break }
                Start-Sleep -Milliseconds 150
            }
            if (-not (Test-RedisRunning)) { throw "Redis did not become ready on 127.0.0.1:$port." }
        }
        Write-Host "Redis lab ready at 127.0.0.1:$port."
    }
    'stop' {
        if (Test-RedisRunning) {
            [void](Invoke-Wsl "redis-cli -h 127.0.0.1 -p $port shutdown nosave >/dev/null 2>&1 || true")
            Start-Sleep -Milliseconds 200
        }
        Write-Host 'Redis lab stopped.'
    }
    'reset' {
        if (-not (Test-RedisRunning)) {
            throw 'Start Redis first with .\scripts\stage-07-redis.ps1 start.'
        }
        $code = Invoke-Wsl "redis-cli -h 127.0.0.1 -p $port FLUSHDB"
        if ($code -ne 0) { throw "Failed to flush Redis DB (exit $code)." }
        Write-Host "Redis lab DB flushed on 127.0.0.1:$port."
    }
    'cli' {
        $argStr = ($cliArgs | ForEach-Object { "'$($_ -replace "'", "'\''")'" }) -join ' '
        $code = Invoke-Wsl "redis-cli -h 127.0.0.1 -p $port $argStr"
        if ($code -ne 0) { throw "redis-cli exited with code $code." }
    }
}
