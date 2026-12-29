param(
    [Parameter(Mandatory)] [Guid]$ClusterId,
    [Parameter(Mandatory)] [Uri]$ServerUrl,
    [string]$Context,
    [string]$Namespace,
    [string]$PrometheusUrl = $env:TRACEPULSE_PROMETHEUS_URL,
    [string]$AgentJar,
    [ValidateRange(0, 65535)] [int]$Port = 0
)

$ErrorActionPreference = 'Stop'
$isLocalHttp = $ServerUrl.IsAbsoluteUri -and $ServerUrl.Scheme -eq 'http' -and
    $ServerUrl.Host -in @('localhost', '127.0.0.1', '[::1]')
if (-not $ServerUrl.IsAbsoluteUri -or ($ServerUrl.Scheme -ne 'https' -and -not $isLocalHttp) -or
    $ServerUrl.UserInfo -or $ServerUrl.Query -or $ServerUrl.Fragment) {
    throw 'Use the TracePulse dashboard URL with HTTPS or local loopback HTTP.'
}
$serverAddress = $ServerUrl.AbsoluteUri.TrimEnd('/')

if (-not $AgentJar) {
    $AgentJar = Join-Path $PSScriptRoot 'tracepulse-agent/target/tracepulse-agent-0.1.0-SNAPSHOT-exec.jar'
}
if (-not (Test-Path -LiteralPath $AgentJar -PathType Leaf)) {
    throw 'Build the agent first with mvn -pl tracepulse-agent -am package -DskipTests.'
}
. (Join-Path $PSScriptRoot 'java-runtime.ps1')
$java = Find-Java21Plus
Write-Host "Using Java $($java.Version): $($java.Exe)"
$kubectl = Get-Command kubectl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $kubectl) {
    throw 'kubectl must be available on PATH.'
}

$apiReady = $false
try {
    $null = Invoke-WebRequest -UseBasicParsing -Uri "$serverAddress/api/v1/clusters" -TimeoutSec 5
} catch {
    $apiReady = $_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401
}
if (-not $apiReady) {
    throw "Could not reach the TracePulse API at $serverAddress. Open the running dashboard and copy its setup command again."
}

if (-not $Context) {
    $contexts = & $kubectl.Source config get-contexts -o name
    if ($LASTEXITCODE -ne 0 -or -not $contexts) {
        throw 'Configure a Kubernetes context with kubectl first.'
    }
    $config = & $kubectl.Source config view -o json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not read the active Kubernetes context.'
    }
    $currentContext = $config.'current-context'
    Write-Host "Available Kubernetes contexts: $($contexts -join ', ')"
    $Context = (Read-Host "Kubernetes context [${currentContext}]").Trim()
    if (-not $Context) { $Context = $currentContext }
    if ($Context -cnotin $contexts) {
        throw 'Choose one of the Kubernetes contexts listed above.'
    }
}
$demoContext = $Context -cin @('kind-tracepulse-local', 'kind-campus-events')
if (-not $Namespace) {
    $defaultNamespace = 'default'
    if ($demoContext) {
        $defaultNamespace = 'tracepulse-demo'
    }
    $Namespace = (Read-Host "Kubernetes namespace [$defaultNamespace]").Trim()
    if (-not $Namespace) { $Namespace = $defaultNamespace }
}

$null = & $kubectl.Source --context $Context --namespace $Namespace --request-timeout=10s get deployments -o name
if ($LASTEXITCODE -ne 0) { throw "Could not list deployments in $Context / $Namespace." }
$scalerResource = 'tracepulsescalers.autoscaling.tracepulse.io'
$resources = & $kubectl.Source --context $Context --request-timeout=10s api-resources --api-group=autoscaling.tracepulse.io -o name
if ($LASTEXITCODE -ne 0) { throw "Could not check TracePulse API resources in Kubernetes context '$Context'." }
if ($scalerResource -cnotin $resources) {
    $quotedContext = $Context.Replace("'", "''")
    throw "The TracePulseScaler CRD is missing in Kubernetes context '$Context'. If this is your intended cluster, run from the project folder: kubectl --context '$quotedContext' apply -f .\deploy\kubernetes\tracepulsescaler-crd.yaml"
}
$null = & $kubectl.Source --context $Context --namespace $Namespace --request-timeout=10s get $scalerResource -o name
if ($LASTEXITCODE -ne 0) {
    throw "Could not list TracePulse scalers in $Context / $Namespace. Check namespace permissions."
}

do {
    $null = Read-Host 'Click Copy token in TracePulse, then return here and press Enter'
    $token = ([string](Get-Clipboard -Raw)).Trim()
    $validToken = $token -cmatch '\A[A-Za-z0-9_-]{43}\z'
    if (-not $validToken) {
        Write-Host 'The clipboard did not contain a TracePulse agent token. Use Copy token in the dashboard.' -ForegroundColor Yellow
    }
} until ($validToken)

function Test-DemoPrometheus {
    try {
        $null = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:9091/-/ready' -TimeoutSec 2
        return $true
    } catch {
        return $false
    }
}

$portForward = $null
$previousToken = $env:TRACEPULSE_AGENT_TOKEN
$runtimeAgentJar = Join-Path ([IO.Path]::GetTempPath()) ("tracepulse-agent-{0}.jar" -f [Guid]::NewGuid())
try {
    $isDemo = $demoContext -and $Namespace -eq 'tracepulse-demo'
    if ($isDemo -and (-not $PrometheusUrl -or $PrometheusUrl -eq 'http://127.0.0.1:9091')) {
        if (-not (Test-DemoPrometheus)) {
            $service = & $kubectl.Source --context $Context --namespace $Namespace --request-timeout=10s get service tracepulse-demo-prometheus --ignore-not-found -o name
            if ($LASTEXITCODE -ne 0) { throw 'Could not check the demo Prometheus service.' }
            if ($service) {
                $forwardArgs = @('--context', $Context, '--namespace', $Namespace, 'port-forward',
                    '--address', '127.0.0.1', $service, '9091:9090')
                $portForward = Start-Process -FilePath $kubectl.Source -ArgumentList $forwardArgs -WindowStyle Hidden -PassThru
                $deadline = (Get-Date).AddSeconds(20)
                while (-not $portForward.HasExited -and (Get-Date) -lt $deadline -and -not (Test-DemoPrometheus)) {
                    Start-Sleep -Seconds 1
                }
                if (-not (Test-DemoPrometheus)) {
                    throw 'The demo Prometheus port-forward could not start on port 9091.'
                }
            }
        }
        if (Test-DemoPrometheus) { $PrometheusUrl = 'http://127.0.0.1:9091' }
    }

    Copy-Item -LiteralPath $AgentJar -Destination $runtimeAgentJar
    $agentArgs = @(
        '-jar', $runtimeAgentJar,
        "--server.port=$Port",
        '--server.address=127.0.0.1',
        '--tracepulse.agent.mode=KUBERNETES',
        '--tracepulse.agent.operator-enabled=true',
        "--tracepulse.agent.operator-namespace=$Namespace",
        "--tracepulse.agent.kube-context=$Context",
        "--tracepulse.agent.cluster-name=$Context",
        "--tracepulse.agent.cluster-id=$ClusterId",
        "--tracepulse.agent.server-url=$serverAddress"
    )
    if ($PrometheusUrl) {
        $agentArgs += "--tracepulse.prometheus.url=$PrometheusUrl"
    }

    Write-Host "Starting the outbound agent for $Context / $Namespace."
    Write-Host 'Keep this window open and check Agent enrollment for the first report.'
    $env:TRACEPULSE_AGENT_TOKEN = $token
    & $java.Exe @agentArgs
    if ($LASTEXITCODE -ne 0) { throw "The agent exited with code $LASTEXITCODE." }
} finally {
    $env:TRACEPULSE_AGENT_TOKEN = $previousToken
    if ($portForward -and -not $portForward.HasExited) {
        Stop-Process -InputObject $portForward -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $runtimeAgentJar -ErrorAction SilentlyContinue
}
