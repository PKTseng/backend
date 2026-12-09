$ErrorActionPreference = 'Stop'

$action = if ($args.Count -gt 0) { $args[0] } else { 'status' }
if ($action -notin @('up', 'down', 'reset', 'status', 'seed', 'stop-app1', 'start-app1', 'stop-app2', 'start-app2', 'daemon-stop')) {
    throw 'Usage: .\scripts\stage-08-compose.ps1 up|down|reset|status|seed|stop-app1|start-app1|stop-app2|start-app2|daemon-stop'
}

$distro = 'system-design-lab'
$projectName = 'system-design-lab-stage-08'
$composeFile = 'docker-compose.stage-08.yml'
$winRoot = Split-Path -Parent $PSScriptRoot
$wslRoot = (& wsl.exe -d $distro -- wslpath -a ($winRoot -replace '\\', '/')).Trim()

function Ensure-DockerDaemon {
    & wsl.exe -d $distro -- sh -c 'docker info >/dev/null 2>&1'
    if ($LASTEXITCODE -eq 0) { return }
    & wsl.exe -d $distro -- sh -c 'rm -f /var/run/docker.pid /var/run/docker/containerd/containerd.pid; nohup dockerd --host=unix:///var/run/docker.sock >/tmp/stage-08-dockerd.log 2>&1 </dev/null & echo $! >/tmp/stage-08-dockerd.pid'
    for ($i = 0; $i -lt 40; $i++) {
        & wsl.exe -d $distro -- sh -c 'docker info >/dev/null 2>&1'
        if ($LASTEXITCODE -eq 0) { return }
        Start-Sleep -Milliseconds 300
    }
    throw 'Docker daemon did not become ready in WSL2. Check /tmp/stage-08-dockerd.log.'
}

function Invoke-Compose([string]$ComposeArgs) {
    Ensure-DockerDaemon
    & wsl.exe -d $distro -- sh -c "cd '$wslRoot' && docker compose -p $projectName -f $composeFile $ComposeArgs"
    if ($LASTEXITCODE -ne 0) {
        throw "docker compose $ComposeArgs failed (exit $LASTEXITCODE)."
    }
}

switch ($action) {
    'up' {
        Invoke-Compose 'up -d --build --wait'
        Write-Host 'Stage 08 stack ready at http://127.0.0.1:8088'
    }
    'seed' {
        Ensure-DockerDaemon
        & wsl.exe -d $distro -- sh -c "cd '$wslRoot' && docker compose -p $projectName -f $composeFile exec -T postgres psql -U lab -d system_design_lab -v ON_ERROR_STOP=1 < sql/stage-02-seed.sql"
        if ($LASTEXITCODE -ne 0) { throw "Seed failed (exit $LASTEXITCODE)." }
    }
    'status' {
        Invoke-Compose 'ps'
    }
    'stop-app1' { Invoke-Compose 'stop app-1' }
    'start-app1' { Invoke-Compose 'start app-1' }
    'stop-app2' { Invoke-Compose 'stop app-2' }
    'start-app2' { Invoke-Compose 'start app-2' }
    'down' {
        Invoke-Compose 'down --remove-orphans'
    }
    'reset' {
        Invoke-Compose 'down --volumes --remove-orphans'
    }
    'daemon-stop' {
        & wsl.exe -d $distro -- sh -c 'if [ -f /tmp/stage-08-dockerd.pid ]; then kill $(cat /tmp/stage-08-dockerd.pid) 2>/dev/null || true; rm -f /tmp/stage-08-dockerd.pid; fi'
        Write-Host 'WSL2 dockerd stopped.'
    }
}
