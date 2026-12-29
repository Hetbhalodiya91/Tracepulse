param(
    [switch]$Rebuild,
    [switch]$HighAvailability,
    [switch]$MonitorOnly,
    [switch]$Postgres,
    [switch]$InMemory,
    [switch]$Persistent
)

$ErrorActionPreference = 'Stop'
if ($InMemory -and ($Postgres -or $Persistent)) { throw 'Choose one storage mode.' }
if ($Persistent -and $Postgres) { throw 'Choose either -Persistent or -Postgres.' }
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

. (Join-Path $PSScriptRoot 'java-runtime.ps1')

function Find-Maven {
    $mvnCmd = Get-Command mvn -ErrorAction SilentlyContinue
    if ($mvnCmd) { return $mvnCmd.Source }
    $wrapperDir = Join-Path $env:USERPROFILE '.m2\wrapper\dists'
    if (Test-Path $wrapperDir) {
        $found = Get-ChildItem -Path $wrapperDir -Recurse -Filter 'mvn.cmd' -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($found) { return $found.FullName }
    }
    return $null
}

function Test-ExecutableJar {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $archive = $null
    try {
        $archive = [IO.Compression.ZipFile]::OpenRead($Path)
        return $null -ne $archive.GetEntry('org/springframework/boot/loader/launch/JarLauncher.class')
    } catch {
        return $false
    } finally {
        if ($archive) { $archive.Dispose() }
    }
}

function Test-TcpPort {
    param([string]$TargetHost, [int]$Port)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect($TargetHost, $Port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(400, $false)) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Find-FreePort {
    param([int[]]$Ports)
    foreach ($port in $Ports) {
        if (-not (Test-TcpPort '127.0.0.1' $port)) { return $port }
    }
    throw "No available port among $($Ports -join ', ')."
}

function Start-ManagedContainer([string]$Name) {
    $running = docker inspect --format '{{.State.Running}}' $Name
    if ($LASTEXITCODE) { throw "Missing local container $Name. Restore the existing installation first." }
    if ($running -ne 'true') {
        docker start $Name | Out-Null
        if ($LASTEXITCODE -and (docker inspect --format '{{.State.Running}}' $Name) -ne 'true') {
            throw "Could not start $Name. Check Docker's port bindings."
        }
    }
}

$lockPath = Join-Path $env:TEMP 'tracepulse-local-launcher.lock'
try {
    $launcherLock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] {
    throw 'A TracePulse launcher is already active. Use its dashboard or stop it before changing storage modes.'
}
try {
if (Get-CimInstance Win32_Process -Filter "Name='java.exe'" | Where-Object { $_.CommandLine -match 'tracepulse-local-\d+[\\/]tracepulse-server\.jar' }) {
    throw 'TracePulse is already running. Use the existing dashboard or stop its launcher first.'
}
$javaInfo = Find-Java21Plus
$env:JAVA_HOME = $javaInfo.Home
Write-Host "Using Java $($javaInfo.Version): $($javaInfo.Exe)" -ForegroundColor Cyan

$serverJar = Join-Path $RootDir 'tracepulse-server\target\tracepulse-server-0.1.0-SNAPSHOT.jar'
$agentJar = Join-Path $RootDir 'tracepulse-agent\target\tracepulse-agent-0.1.0-SNAPSHOT-exec.jar'

Add-Type -AssemblyName System.IO.Compression.FileSystem
if ($Rebuild -or -not (Test-ExecutableJar $serverJar) -or -not (Test-ExecutableJar $agentJar)) {
    $mvn = Find-Maven
    if (-not $mvn) { throw 'Maven (mvn) not found to build backend JARs.' }
    Write-Host 'Building TracePulse Maven modules...' -ForegroundColor Yellow
    & $mvn -B package -DskipTests
    if ($LASTEXITCODE -ne 0) { throw 'Maven build failed.' }
}

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { throw 'Node.js and npm are required to run the dashboard.' }
if (-not (Test-Path (Join-Path $RootDir 'tracepulse-web\node_modules\.bin\vite.cmd'))) {
    Write-Host 'Installing tracepulse-web dependencies...' -ForegroundColor Yellow
    npm.cmd --prefix (Join-Path $RootDir 'tracepulse-web') ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
}

$usePostgres = -not ($Persistent -or $InMemory)
$vault = Join-Path $env:LOCALAPPDATA 'TracePulse\storage'
if ($usePostgres -and -not $env:TRACEPULSE_DB_URL -and (Test-Path (Join-Path $vault 'primary.ready'))) {
    $managedLocal = $true
    $engineReady = { try { docker info --format '{{.ServerVersion}}' 2>$null | Out-Null; return ($LASTEXITCODE -eq 0) } catch { return $false } }
    if (!(& $engineReady)) {
        $desktop = @("$env:LOCALAPPDATA\Programs\DockerDesktop\Docker Desktop.exe", "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe") |
            Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if (!$desktop) { throw 'Docker engine unavailable. Start Docker Desktop.' }
        Start-Process -FilePath $desktop -WindowStyle Hidden
        $until = (Get-Date).AddSeconds(120)
        while (!(& $engineReady)) {
            if ((Get-Date) -ge $until) { throw 'Docker engine startup timed out.' }
            Start-Sleep -Seconds 2
        }
    }
    Start-ManagedContainer 'tp-storage-postgres'
    if (Test-Path (Join-Path $vault 'campus-cluster.txt')) { Start-ManagedContainer 'campus-events-control-plane' }
    $until = (Get-Date).AddSeconds(60)
    do {
        docker exec tp-storage-postgres pg_isready -h 127.0.0.1 -U tracepulse -d tracepulse | Out-Null
        if (!$LASTEXITCODE) { break }
        if ((Get-Date) -ge $until) { throw 'TracePulse PostgreSQL did not become ready.' }
        Start-Sleep -Seconds 2
    } while ($true)
    try {
        Start-ManagedContainer 'tp-storage-backup'
    } catch {
        Write-Warning "Encrypted backup worker unavailable. Check Storage health. $_"
    }
    $env:TRACEPULSE_DB_URL='jdbc:postgresql://127.0.0.1:15433/tracepulse'
    $env:TRACEPULSE_DB_USER='tracepulse'
} elseif ($usePostgres -and -not $env:TRACEPULSE_DB_URL -and -not (Test-TcpPort '127.0.0.1' 5433)) {
    throw 'PostgreSQL unavailable. Use -Persistent for file H2 or -InMemory for a disposable session.'
}
$serverPort = Find-FreePort @(8080, 8082)
$webPort = Find-FreePort (5173..5183)
$serverArgs = @("--server.port=$serverPort")
if ($MonitorOnly) { $serverArgs += '--tracepulse.autoscaling.reconcile-enabled=false' }
$forwards = New-Object 'System.Collections.Generic.List[object]'
$probe = $null
$managedMonitoring = $managedLocal -and (Test-Path (Join-Path $vault 'campus-cluster.txt'))
if ($managedMonitoring) {
    . (Join-Path $RootDir 'deploy\local-monitor.ps1')
    $campusConfig = (Resolve-Path '../CampusEventRegistration/.demo/kubeconfig').Path
    $monitorCluster = ([guid](Get-Content (Join-Path $vault 'campus-cluster.txt') -Raw).Trim()).ToString()
    $probeBundle = Join-Path $vault 'tracepulse-host.pyz'
    $probePython = (Get-Content (Join-Path $vault 'probe-python.txt') -Raw).Trim()
}
if (-not $usePostgres) {
    $serverArgs += '--spring.profiles.active=local'
    if ($Persistent) {
        $serverArgs += '--spring.datasource.url=jdbc:h2:file:./data/tracepulse_local;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH'
        Write-Host 'Starting tracepulse-server with persistent local H2 data in TracePulse\data.' -ForegroundColor Yellow
    } else {
        $serverArgs += '--spring.datasource.url=jdbc:h2:mem:tracepulse_local;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1'
        Write-Host 'Disposable in-memory mode. Data will disappear on exit.' -ForegroundColor Yellow
    }
} else {
    $serverArgs += '--spring.profiles.active=dev'
    Write-Host 'Starting tracepulse-server with the PostgreSQL profile.' -ForegroundColor Green
}

$agentReady = $false
if (Test-TcpPort '127.0.0.1' 8081) {
    try {
        $existingAgent = Invoke-RestMethod -Uri 'http://127.0.0.1:8081/agent/v1/health' -TimeoutSec 2
        $agentReady = $existingAgent.connected -eq $true -and $existingAgent.mode
    } catch {}
    if (-not $agentReady) { throw 'Port 8081 is in use and does not have a healthy TracePulse agent.' }
}

$logDir = Join-Path ([System.IO.Path]::GetTempPath()) "tracepulse-local-$PID"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$standbyProc = $null
if ($HighAvailability) {
    if (!$managedLocal) { throw 'Local HA requires managed PostgreSQL.' }
    $standbyPort = Find-FreePort @(18082, 18083)
    Get-Content -LiteralPath (Join-Path $RootDir 'deploy/history-cache.sql') -Raw |
        docker exec -i tp-storage-postgres psql -v ON_ERROR_STOP=1 -U tracepulse -d tracepulse
    if ($LASTEXITCODE) { throw 'Unable to install shared history cache.' }
    $serverArgs += '--tracepulse.history-cache.enabled=true'
}
$srvProc = $null
$agtProc = $null
$webProc = $null
$runtimeServerJar = Join-Path $logDir 'tracepulse-server.jar'
$runtimeAgentJar = Join-Path $logDir 'tracepulse-agent.jar'
try {
    $processOptions = @{ WorkingDirectory = $RootDir; PassThru = $true; WindowStyle = 'Hidden' }
    Copy-Item -LiteralPath $serverJar -Destination $runtimeServerJar
    $serverLaunchArgs = @('-XX:+UseG1GC', '-XX:MaxGCPauseMillis=50', '-Xlog:gc', '-jar', ('"{0}"' -f $runtimeServerJar)) + $serverArgs
    if ($managedMonitoring) { Initialize-TracePulseTargets }
    if ($managedLocal) {
        $env:TRACEPULSE_DB_PASSWORD=(Import-Clixml (Join-Path $vault 'database.xml')).GetNetworkCredential().Password
        $env:TRACEPULSE_MFA_KEY=(Import-Clixml (Join-Path $vault 'mfa.xml')).GetNetworkCredential().Password
        $env:TRACEPULSE_JWT_SECRET=(Import-Clixml (Join-Path $vault 'jwt.xml')).GetNetworkCredential().Password
    }
    if ($HighAvailability) {
        $env:TRACEPULSE_HA_ENABLED = 'true'
        $env:SERVER_ADDRESS = '127.0.0.1'
        $env:SERVER_PORT = '0'
    }
    $srvProc = Start-Process @processOptions -FilePath $javaInfo.Exe -ArgumentList $serverLaunchArgs `
        -RedirectStandardOutput (Join-Path $logDir 'server.log') -RedirectStandardError (Join-Path $logDir 'server-error.log')
    if ($HighAvailability) {
        $deadline = (Get-Date).AddSeconds(100)
        do {
            if ($srvProc.HasExited -or (Get-Date) -gt $deadline) { throw 'Primary failed to become ready.' }
            Start-Sleep -Milliseconds 500
            try { $ready = Invoke-RestMethod "http://127.0.0.1:$serverPort/actuator/health" -TimeoutSec 2 }
            catch { $ready = $null }
        } until ($ready.status -eq 'UP')
        # The standby probe uses a separate socket. On promotion Spring takes the original API port.
        $env:SERVER_PORT = "$standbyPort"
        $standbyProc = Start-Process @processOptions -FilePath $javaInfo.Exe -ArgumentList $serverLaunchArgs `
            -RedirectStandardOutput (Join-Path $logDir 'standby.log') -RedirectStandardError (Join-Path $logDir 'standby-error.log')
        Remove-Item Env:TRACEPULSE_HA_ENABLED, Env:SERVER_ADDRESS, Env:SERVER_PORT -ErrorAction SilentlyContinue
    }
    if ($managedMonitoring) { Remove-Item Env:SPRING_APPLICATION_JSON -ErrorAction SilentlyContinue }
    if ($managedLocal) {
        Remove-Item Env:TRACEPULSE_DB_PASSWORD, Env:TRACEPULSE_MFA_KEY, Env:TRACEPULSE_JWT_SECRET -ErrorAction SilentlyContinue
    }
    if ($agentReady) {
        Write-Host 'Using the running TracePulse agent on port 8081.' -ForegroundColor Green
    } else {
        Copy-Item -LiteralPath $agentJar -Destination $runtimeAgentJar
        $agtProc = Start-Process @processOptions -FilePath $javaInfo.Exe -ArgumentList ('-jar "{0}" --server.address=127.0.0.1 --tracepulse.agent.http-api-enabled=true' -f $runtimeAgentJar) `
            -RedirectStandardOutput (Join-Path $logDir 'agent.log') -RedirectStandardError (Join-Path $logDir 'agent-error.log')
    }
    $env:VITE_API_PROXY_TARGET = "http://127.0.0.1:$serverPort"
    $webProc = Start-Process @processOptions -FilePath 'cmd.exe' `
        -ArgumentList @('/d', '/c', "npm.cmd --prefix tracepulse-web run dev -- --host 127.0.0.1 --port $webPort --strictPort") `
        -RedirectStandardOutput (Join-Path $logDir 'web.log') -RedirectStandardError (Join-Path $logDir 'web-error.log')

    Write-Host 'Waiting for services to become ready...' -ForegroundColor Cyan
    Write-Host "Service logs are in $logDir"
    $ready = $false
    $startup = [System.Diagnostics.Stopwatch]::StartNew()
    while ($startup.Elapsed.TotalSeconds -lt 120) {
        Start-Sleep -Milliseconds 500
        if ($srvProc.HasExited -or ($agtProc -and $agtProc.HasExited) -or $webProc.HasExited) {
            throw 'One of the TracePulse processes exited unexpectedly during startup.'
        }
        try {
            $sh = Invoke-RestMethod -Uri "http://127.0.0.1:$serverPort/actuator/health" -TimeoutSec 2
            $ah = Invoke-RestMethod -Uri 'http://127.0.0.1:8081/agent/v1/health' -TimeoutSec 2
            $wh = Invoke-WebRequest -Uri "http://127.0.0.1:$webPort/" -UseBasicParsing -TimeoutSec 2
            if ($sh.status -eq 'UP' -and $ah.connected -eq $true -and $wh.StatusCode -eq 200) {
                $ready = $true
                break
            }
        } catch {}
    }
    if (-not $ready) {
        throw 'Timed out waiting for TracePulse services to start.'
    }

    Write-Host ''
    if ($managedMonitoring -and (Test-Path (Join-Path $vault 'host.xml'))) {
        $probe = Start-TracePulseHostProbe
    }
    if ($MonitorOnly) { Write-Host 'Automatic scaling reconciliation disabled for this run.' }
    Write-Host 'TracePulse is running!' -ForegroundColor Green
    Write-Host "  Dashboard (React):  http://127.0.0.1:$webPort"
    Write-Host "  Control Plane API:  http://localhost:$serverPort/api/v1"
    Write-Host "  Swagger UI:         http://localhost:$serverPort/swagger-ui.html"
    Write-Host '  Agent API:          http://localhost:8081/agent/v1/health'
    Write-Host ''
    Write-Host 'Press Ctrl+C to stop all TracePulse services.' -ForegroundColor Yellow

    while ((-not $srvProc.HasExited -or ($standbyProc -and -not $standbyProc.HasExited)) -and (-not $agtProc -or -not $agtProc.HasExited) -and -not $webProc.HasExited) {
        if ($managedMonitoring) { Repair-TracePulseForwards }
        if ($probe -and $probe.HasExited) {
            Start-Sleep -Seconds 10
            $probe = Start-TracePulseHostProbe
        }
        Start-Sleep -Seconds 1
    }
    throw 'A TracePulse service exited unexpectedly.'
} finally {
    Write-Host 'Stopping TracePulse services...' -ForegroundColor Yellow
    foreach ($entry in $forwards) {
        if ($entry.Process -and !$entry.Process.HasExited) { Stop-Process -InputObject $entry.Process }
    }
    foreach ($p in @($probe, $webProc, $agtProc, $standbyProc, $srvProc)) {
        if ($p -and -not $p.HasExited) {
            & taskkill /PID $p.Id /T /F 2>$null | Out-Null
        }
    }
    Remove-Item -LiteralPath $runtimeServerJar, $runtimeAgentJar -ErrorAction SilentlyContinue
}
} finally {
    $launcherLock.Dispose()
}
