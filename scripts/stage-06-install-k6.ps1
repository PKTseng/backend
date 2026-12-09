$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$labDirectory = Join-Path $projectRoot '.lab'
$stageDirectory = Join-Path $labDirectory 'stage-06'
$installDirectory = Join-Path $stageDirectory 'k6'
$k6Exe = Join-Path $installDirectory 'k6.exe'
$version = 'v2.4.0'
$archiveName = "k6-$version-windows-amd64.zip"
$archive = Join-Path $stageDirectory $archiveName
$checksum = 'AAA90B3AFC336FAF90172C7ADDF45C4F41305F6F188E3D564F79466E80AC68E3'
$url = "https://github.com/grafana/k6/releases/download/$version/$archiveName"

if (Test-Path -LiteralPath $k6Exe -PathType Leaf) {
    Write-Host "Portable k6 already present at $k6Exe"
    return
}

[void][IO.Directory]::CreateDirectory($stageDirectory)
if (-not (Test-Path -LiteralPath $archive)) {
    $download = Join-Path $stageDirectory ([Guid]::NewGuid().ToString('N') + '.download')
    try {
        & curl.exe -L --fail --show-error --retry 2 --connect-timeout 15 --output $download $url
        if ($LASTEXITCODE -ne 0) {
            throw "k6 download failed (curl exit code $LASTEXITCODE)."
        }
        if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $checksum) {
            throw 'The k6 archive SHA-256 does not match the pinned checksum.'
        }
        Move-Item -LiteralPath $download -Destination $archive
    } finally {
        if (Test-Path -LiteralPath $download) {
            Remove-Item -LiteralPath $download
        }
    }
} elseif ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $checksum) {
    throw "The cached k6 archive SHA-256 does not match. Remove $archive and retry."
}

$staging = Join-Path $stageDirectory ('extract-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($staging)
try {
    Expand-Archive -LiteralPath $archive -DestinationPath $staging -Force
    $extractedExe = Get-ChildItem -LiteralPath $staging -Recurse -Filter 'k6.exe' | Select-Object -First 1
    if (-not $extractedExe) {
        throw 'Could not locate k6.exe inside the downloaded archive.'
    }
    [void][IO.Directory]::CreateDirectory($installDirectory)
    Move-Item -LiteralPath $extractedExe.FullName -Destination $k6Exe -Force
} finally {
    if (Test-Path -LiteralPath $staging) {
        Remove-Item -LiteralPath $staging -Recurse -Force
    }
}
Write-Host "Portable k6 installed at $k6Exe"
