param(
    [Parameter(Mandatory)][guid]$ClusterId,
    [guid[]]$AdditionalClusterIds = @()
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path "$PSScriptRoot/../.."
$config = Resolve-Path "$root/../CampusEventRegistration/.demo/kubeconfig"
function Invoke-CampusHistoryKubectl {
    & kubectl --kubeconfig $config --context kind-campus-events -n tracepulse-demo @args
    if ($LASTEXITCODE) { throw "kubectl failed: $args" }
}
function Set-CampusHistoryPatch($resource, $patch, $type) {
    $file = New-TemporaryFile
    try {
        $patch | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $file.FullName -Encoding UTF8
        Invoke-CampusHistoryKubectl patch $resource "--type=$type" --patch-file $file.FullName
    } finally { Remove-Item -LiteralPath $file.FullName }
}
$role = Invoke-CampusHistoryKubectl get role/tracepulse-demo-metrics -o json | ConvertFrom-Json
if ($role.rules[1].resources -notcontains 'deployments') {
    if ($role.rules[1].apiGroups -notcontains 'apps' -or $role.rules[1].resources -notcontains 'replicasets') { throw 'Unexpected demo role' }
    $role.rules[1].resources += 'deployments'
    Set-CampusHistoryPatch role/tracepulse-demo-metrics @{rules=$role.rules} merge
}
$deployment = Invoke-CampusHistoryKubectl get deployment/tracepulse-demo-state-metrics -o json | ConvertFrom-Json
$container = $deployment.spec.template.spec.containers[0]
$newArgs = @($container.args -replace '^--resources=pods,replicasets$', '--resources=pods,replicasets,deployments')
Set-CampusHistoryPatch deployment/tracepulse-demo-state-metrics @{spec=@{template=@{spec=@{containers=@(@{name=$container.name;args=$newArgs})}}}} strategic

# Keep live metrics under the kind name. Historical queries require the registration UUID.
$cm = Invoke-CampusHistoryKubectl get cm/tracepulse-demo-recording-rules -o json | ConvertFrom-Json
$rules = ($cm.data.'workload-rules.yml' -split '# Campus history')[0].TrimEnd()
$extra = Get-Content "$root/monitoring/prometheus/intelligence-rules.yml" -Raw
$rules += "`n# Campus history`n" + (($extra -split '  - name: tracepulse-service-graph')[0] -replace '^groups:\s*\r?\n','').TrimEnd()
$metrics = [regex]::Matches($rules,'record: (tracepulse:workload_\w+)')
foreach ($registration in (@($ClusterId) + $AdditionalClusterIds | Sort-Object -Unique)) {
    $rules += "`n  - name: campus-history-$registration`n    interval: 15s`n    rules:"
    foreach ($metric in $metrics) {
        $name = $metric.Groups[1].Value
        $rules += @"

      - record: $name
        expr: ${name}{cluster="kind-campus-events",namespace="tracepulse-demo",workload="campus-events"}
        labels:
          cluster: "$registration"
"@
    }
}
Set-CampusHistoryPatch cm/tracepulse-demo-recording-rules @{data=@{'workload-rules.yml'=$rules}} merge
$pod = 'deployment/tracepulse-demo-prometheus'
$deadline = (Get-Date).AddMinutes(3)
while (((Invoke-CampusHistoryKubectl exec $pod '--' cat /etc/tracepulse/workload-rules.yml) -join "`n").TrimEnd() -ne ($rules -replace "`r","").TrimEnd()) {
    if ((Get-Date) -gt $deadline) { throw 'Waiting for projected rules timed out.' }
    Start-Sleep -Seconds 5
}
Invoke-CampusHistoryKubectl exec $pod '--' /bin/promtool check config /etc/tracepulse/prometheus.yml
Invoke-CampusHistoryKubectl exec $pod '--' sh -c 'kill -HUP 1'
Invoke-CampusHistoryKubectl rollout status deployment/tracepulse-demo-state-metrics --timeout=120s
