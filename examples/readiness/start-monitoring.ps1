param(
    [Parameter(Mandatory = $true)][string]$Kubeconfig,
    [Parameter(Mandatory = $true)][Guid[]]$ClusterId
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$context = 'kind-tracepulse-readiness'
$namespace = 'tracepulse-demo'

function Invoke-Kube {
    & kubectl --kubeconfig $Kubeconfig --context $context @args
    if ($LASTEXITCODE -ne 0) { throw 'kubectl failed in the readiness cluster' }
}

if ((Invoke-Kube config current-context).Trim() -ne $context) { throw "Use a dedicated $context kubeconfig" }
Invoke-Kube -n $namespace create configmap tracepulse-demo-recording-rules "--from-file=$(Join-Path $root 'monitoring/prometheus/workload-rules.yml')" "--from-file=$(Join-Path $root 'monitoring/prometheus/intelligence-rules.yml')"
Invoke-Kube apply -f (Join-Path $root 'examples/sample-app/monitoring.yaml')
$rolePatch = '{"rules":[{"apiGroups":[""],"resources":["pods"],"verbs":["list","watch"]},{"apiGroups":["apps"],"resources":["replicasets","deployments"],"verbs":["list","watch"]}]}'
$patchFile = Join-Path ([IO.Path]::GetTempPath()) 'tracepulse-readiness-state-role.json'
[IO.File]::WriteAllText($patchFile, $rolePatch)
Invoke-Kube -n $namespace patch role tracepulse-demo-metrics --type=merge --patch-file $patchFile
$deploymentPatch = '{"spec":{"template":{"spec":{"containers":[{"name":"kube-state-metrics","args":["--namespaces=tracepulse-demo","--resources=pods,replicasets,deployments"]}]}}}}'
[IO.File]::WriteAllText($patchFile, $deploymentPatch)
Invoke-Kube -n $namespace patch deployment tracepulse-demo-state-metrics --type=strategic --patch-file $patchFile

$config = @"
global:
  scrape_interval: 10s
  evaluation_interval: 10s
rule_files:
  - /etc/tracepulse/*-rules.yml
scrape_configs:
"@
$names = @('readiness') + @($ClusterId | ForEach-Object { $_.ToString() })
foreach ($name in $names) {
    $config += @"

  - job_name: state-$name
    static_configs:
      - targets: ['tracepulse-demo-state-metrics:8080']
        labels: {cluster: '$name'}
  - job_name: kubelet-$name
    scheme: https
    metrics_path: /metrics/cadvisor
    kubernetes_sd_configs:
      - role: node
    authorization:
      credentials_file: /var/run/secrets/kubernetes.io/serviceaccount/token
    tls_config:
      insecure_skip_verify: true
    relabel_configs:
      - target_label: cluster
        replacement: '$name'
    metric_relabel_configs:
      - source_labels: [namespace]
        regex: tracepulse-demo
        action: keep
  - job_name: application-$name
    kubernetes_sd_configs:
      - role: pod
        namespaces: {names: [tracepulse-demo]}
    relabel_configs:
      - source_labels: [__meta_kubernetes_pod_label_app, __meta_kubernetes_pod_container_port_name]
        regex: '(checkout|inventory);http'
        action: keep
      - source_labels: [__meta_kubernetes_namespace]
        target_label: namespace
      - source_labels: [__meta_kubernetes_pod_label_app]
        target_label: workload
      - target_label: cluster
        replacement: '$name'
  - job_name: service-graph-$name
    static_configs:
      - targets: ['measured-collector:9464']
        labels: {cluster: '$name'}
    metric_relabel_configs:
      - source_labels: [client_k8s_namespace_name]
        target_label: client_namespace
      - source_labels: [server_k8s_namespace_name]
        target_label: server_namespace
"@
}
$promPatch = @{ data = @{ 'prometheus.yml' = $config } } | ConvertTo-Json -Compress
$patchFile = Join-Path ([IO.Path]::GetTempPath()) 'tracepulse-readiness-prometheus.json'
[IO.File]::WriteAllText($patchFile, $promPatch)
Invoke-Kube -n $namespace patch configmap tracepulse-demo-prometheus --type=merge --patch-file $patchFile
Invoke-Kube -n $namespace rollout restart deployment/tracepulse-demo-prometheus
Invoke-Kube -n $namespace rollout status deployment/tracepulse-demo-prometheus --timeout=150s
Invoke-Kube -n $namespace rollout status deployment/tracepulse-demo-state-metrics --timeout=150s
