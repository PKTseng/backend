$ErrorActionPreference = 'Stop'

$action = if ($args.Count -gt 0) { $args[0] } else { 'status' }
if ($action -notin @('start', 'stop', 'status', 'reset')) {
    throw 'Usage: .\scripts\stage-09-rabbit.ps1 start|stop|status|reset'
}

$distro = 'system-design-lab'
$port = 5679
$baseDir = '/tmp/stage-09-rmq'
$envPrefix = "HOME=$baseDir RABBITMQ_NODE_IP_ADDRESS=127.0.0.1 RABBITMQ_NODE_PORT=$port RABBITMQ_MNESIA_BASE=$baseDir/mnesia RABBITMQ_LOG_BASE=$baseDir/log RABBITMQ_NODENAME=lab09@localhost RABBITMQ_CONFIG_FILES=$baseDir/rabbitmq.conf"

function Invoke-Wsl([string]$Command) {
    & wsl.exe -d $distro -- sh -c $Command
    return $LASTEXITCODE
}

function Test-RabbitReady {
    $code = Invoke-Wsl "$envPrefix rabbitmq-diagnostics -q ping >/dev/null 2>&1"
    return ($code -eq 0)
}

switch ($action) {
    'status' {
        if (Test-RabbitReady) {
            Write-Host "RabbitMQ lab is running on 127.0.0.1:$port."
        } else {
            Write-Host 'RabbitMQ lab is stopped.'
        }
    }
    'start' {
        if (-not (Test-RabbitReady)) {
            $prep = "mkdir -p $baseDir/mnesia $baseDir/log && printf 'loopback_users = none\nlisteners.tcp.1 = 127.0.0.1:%s\n' $port > $baseDir/rabbitmq.conf && chown -R rabbitmq:rabbitmq $baseDir && $envPrefix rabbitmq-server -detached"
            $code = Invoke-Wsl $prep
            if ($code -ne 0) { throw "Failed to start RabbitMQ (exit $code)." }
            for ($i = 0; $i -lt 40; $i++) {
                if (Test-RabbitReady) { break }
                Start-Sleep -Milliseconds 500
            }
            if (-not (Test-RabbitReady)) { throw "RabbitMQ did not become ready on 127.0.0.1:$port." }
            [void](Invoke-Wsl "$envPrefix rabbitmqctl add_user lab local-lab-only >/dev/null 2>&1 || true")
            [void](Invoke-Wsl "$envPrefix rabbitmqctl set_permissions -p / lab '.*' '.*' '.*' >/dev/null 2>&1")
        }
        Write-Host "RabbitMQ lab ready at amqp://lab:local-lab-only@127.0.0.1:$port."
    }
    'stop' {
        if (Test-RabbitReady) {
            [void](Invoke-Wsl "$envPrefix rabbitmqctl stop >/dev/null 2>&1 || true")
            Start-Sleep -Milliseconds 300
        }
        Write-Host 'RabbitMQ lab stopped.'
    }
    'reset' {
        if (Test-RabbitReady) {
            [void](Invoke-Wsl "$envPrefix rabbitmqctl stop >/dev/null 2>&1 || true")
            Start-Sleep -Milliseconds 300
        }
        [void](Invoke-Wsl "rm -rf $baseDir")
        Write-Host 'RabbitMQ lab state reset.'
    }
}
