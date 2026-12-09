$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$labDirectory = Join-Path $projectRoot '.lab'
$stageDirectory = Join-Path $labDirectory 'stage-02'
$installDirectory = Join-Path $stageDirectory 'pgsql'
$archiveName = 'postgresql-17.12-3-windows-x64-binaries.zip'
$archive = Join-Path $stageDirectory $archiveName
$checksum = '6AE2465747D38647B156AD2465B16A3E463E88E4B22BD8E154333144C7B04EF4'

foreach ($path in @($labDirectory, $stageDirectory, $installDirectory, $archive)) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "The PostgreSQL installation path must stay inside this workspace: $path"
    }
}

if (Test-Path -LiteralPath $installDirectory) {
    if ((Test-Path -LiteralPath (Join-Path $installDirectory 'bin/postgres.exe')) -and
        (Test-Path -LiteralPath (Join-Path $installDirectory 'bin/pg_ctl.exe')) -and
        (Test-Path -LiteralPath (Join-Path $installDirectory 'bin/initdb.exe')) -and
        (Test-Path -LiteralPath (Join-Path $installDirectory 'bin/psql.exe')) -and
        (Test-Path -LiteralPath (Join-Path $installDirectory 'share/postgresql.conf.sample'))) {
        Write-Host "Portable PostgreSQL already present at $installDirectory"
        return
    }

    throw "Incomplete PostgreSQL installation at $installDirectory. Move it aside before retrying."
}

[void][IO.Directory]::CreateDirectory($stageDirectory)
if (-not (Test-Path -LiteralPath $archive)) {
    $download = Join-Path $stageDirectory ([Guid]::NewGuid().ToString('N') + '.download')
    try {
        & curl.exe --fail --show-error --retry 2 --connect-timeout 15 --output $download "https://get.enterprisedb.com/postgresql/$archiveName"
        if ($LASTEXITCODE -ne 0) {
            throw "EDB PostgreSQL download failed (curl exit code $LASTEXITCODE)."
        }
        if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $checksum) {
            throw 'The EDB archive SHA-256 does not match the pinned checksum.'
        }
        Move-Item -LiteralPath $download -Destination $archive
    } finally {
        if (Test-Path -LiteralPath $download) {
            Remove-Item -LiteralPath $download
        }
    }
} elseif ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $checksum) {
    throw "The cached archive SHA-256 does not match the pinned checksum. Remove $archive and retry."
}

$stagingDirectory = Join-Path $stageDirectory ('extract-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($stagingDirectory)
& tar.exe -xf $archive -C $stagingDirectory 'pgsql/bin' 'pgsql/lib' 'pgsql/share' 'pgsql/server_license.txt' 'pgsql/commandlinetools_3rd_party_licenses.txt'
if ($LASTEXITCODE -ne 0) {
    throw "PostgreSQL extraction failed (tar exit code $LASTEXITCODE): $stagingDirectory"
}

$extractedDirectory = (Resolve-Path -LiteralPath (Join-Path $stagingDirectory 'pgsql')).ProviderPath
$resolvedStage = (Resolve-Path -LiteralPath $stageDirectory).ProviderPath
$expectedSource = Join-Path $resolvedStage (Join-Path (Split-Path -Leaf $stagingDirectory) 'pgsql')
$expectedDestination = Join-Path $resolvedStage 'pgsql'
if ($extractedDirectory -ne $expectedSource -or $installDirectory -ne $expectedDestination) {
    throw 'Cannot confirm the portable PostgreSQL installation paths.'
}
[IO.Directory]::Move($extractedDirectory, $expectedDestination)
Remove-Item -LiteralPath $stagingDirectory
Write-Host "Portable PostgreSQL installed at $installDirectory"
