$ErrorActionPreference = 'Stop'

$action = if ($args.Count -gt 0) { $args[0] } else { 'status' }
if ($action -notin @('start', 'stop', 'status', 'reset')) {
    throw 'Usage: .\scripts\stage-12-observability.ps1 start|stop|status|reset'
}

$distro = 'system-design-lab'
$baseDir = '/tmp/stage-12-obs'
$winRoot = Split-Path -Parent $PSScriptRoot
$wslRoot = (& wsl.exe -d $distro -- wslpath -a ($winRoot -replace '\\', '/')).Trim()

function Invoke-Wsl([string]$Command) {
    & wsl.exe -d $distro -- sh -c $Command
    return $LASTEXITCODE
}

function Test-UrlReady([string]$Url) {
    $code = Invoke-Wsl "wget -qO- '$Url' >/dev/null 2>&1"
    return ($code -eq 0)
}

switch ($action) {
    'status' {
        $prom = Test-UrlReady 'http://127.0.0.1:9090/-/ready'
        $graf = Test-UrlReady 'http://127.0.0.1:3030/api/health'
        Write-Host "Prometheus (127.0.0.1:9090): $(if ($prom) { 'running' } else { 'stopped' })"
        Write-Host "Grafana    (127.0.0.1:3030): $(if ($graf) { 'running' } else { 'stopped' })"
    }
    'start' {
        $prep = "mkdir -p $baseDir/prom-data $baseDir/grafana/data $baseDir/grafana/logs $baseDir/grafana/plugins $baseDir/grafana/provisioning/datasources $baseDir/grafana/provisioning/dashboards $baseDir/grafana/dashboards && cp '$wslRoot/ops/prometheus/prometheus.yml' '$wslRoot/ops/prometheus/alerts.yml' $baseDir/ && cp '$wslRoot/ops/grafana/provisioning/datasources/prometheus.yml' $baseDir/grafana/provisioning/datasources/ && cp '$wslRoot/ops/grafana/provisioning/dashboards/dashboards.yml' $baseDir/grafana/provisioning/dashboards/ && cp '$wslRoot/ops/grafana/dashboards/system-design-lab.json' $baseDir/grafana/dashboards/"
        if ((Invoke-Wsl $prep) -ne 0) { throw 'Failed to stage Prometheus/Grafana configs.' }

        if (-not (Test-UrlReady 'http://127.0.0.1:9090/-/ready')) {
            $startProm = "nohup prometheus --config.file=$baseDir/prometheus.yml --storage.tsdb.path=$baseDir/prom-data --web.listen-address=127.0.0.1:9090 >$baseDir/prometheus.log 2>&1 </dev/null & sleep 1"
            [void](Invoke-Wsl $startProm)
            for ($i = 0; $i -lt 30; $i++) {
                if (Test-UrlReady 'http://127.0.0.1:9090/-/ready') { break }
                Start-Sleep -Milliseconds 300
            }
            if (-not (Test-UrlReady 'http://127.0.0.1:9090/-/ready')) {
                [void](Invoke-Wsl "cat $baseDir/prometheus.log 2>&1 || true")
                throw 'Prometheus did not become ready on 127.0.0.1:9090.'
            }
        }

        if (-not (Test-UrlReady 'http://127.0.0.1:3030/api/health')) {
            $startGraf = "GF_SERVER_HTTP_ADDR=127.0.0.1 GF_SERVER_HTTP_PORT=3030 GF_AUTH_ANONYMOUS_ENABLED=true GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer GF_SECURITY_ADMIN_USER=admin GF_SECURITY_ADMIN_PASSWORD=admin GF_PATHS_DATA=$baseDir/grafana/data GF_PATHS_LOGS=$baseDir/grafana/logs GF_PATHS_PLUGINS=$baseDir/grafana/plugins GF_PATHS_PROVISIONING=$baseDir/grafana/provisioning nohup grafana server --homepath=/usr/share/grafana >$baseDir/grafana.log 2>&1 </dev/null & sleep 2"
            [void](Invoke-Wsl $startGraf)
            for ($i = 0; $i -lt 60; $i++) {
                if (Test-UrlReady 'http://127.0.0.1:3030/api/health') { break }
                Start-Sleep -Milliseconds 400
            }
            if (-not (Test-UrlReady 'http://127.0.0.1:3030/api/health')) {
                [void](Invoke-Wsl "cat $baseDir/grafana.log 2>&1 | tail -n 30 || true")
                throw 'Grafana did not become ready on 127.0.0.1:3030.'
            }
        }

        Write-Host 'Observability lab ready: Prometheus http://127.0.0.1:9090, Grafana http://127.0.0.1:3030'
    }
    'stop' {
        [void](Invoke-Wsl 'pkill -f "stage-12-obs/prometheus.yml" 2>/dev/null || true; pkill -f "grafana server" 2>/dev/null || true')
        Start-Sleep -Milliseconds 300
        Write-Host 'Observability lab stopped.'
    }
    'reset' {
        [void](Invoke-Wsl "pkill -f 'stage-12-obs/prometheus.yml' 2>/dev/null || true; pkill -f 'grafana server' 2>/dev/null || true; sleep 0.3; rm -rf $baseDir")
        Write-Host 'Observability lab reset.'
    }
}
