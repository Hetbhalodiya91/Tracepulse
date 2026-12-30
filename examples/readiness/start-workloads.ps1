param(
    [Parameter(Mandatory = $true)][string]$Kubeconfig,
    [int]$DurationSeconds = 2400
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
Invoke-Kube apply -f (Join-Path $root 'deploy/kubernetes/tracepulsescaler-crd.yaml')
Invoke-Kube apply -f (Join-Path $root 'deploy/kubernetes/rbac-namespaced.yaml')
Invoke-Kube -n $namespace create configmap measured-workloads "--from-file=workload.mjs=$(Join-Path $PSScriptRoot 'workload.mjs')" "--from-file=load.mjs=$(Join-Path $PSScriptRoot 'load.mjs')"

$collector = (Get-Content -LiteralPath (Join-Path $root 'monitoring/otel/collector-service-graph.yaml') -Raw).
    Replace('127.0.0.1:', '0.0.0.0:').Replace('service_graph', 'servicegraph')
$collectorPath = Join-Path ([IO.Path]::GetTempPath()) 'tracepulse-readiness-collector.yaml'
[IO.File]::WriteAllText($collectorPath, $collector)
Invoke-Kube -n $namespace create configmap measured-collector "--from-file=collector.yaml=$collectorPath"

$manifests = @"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: measured-collector
spec:
  selector:
    matchLabels: {app: measured-collector}
  template:
    metadata:
      labels: {app: measured-collector}
    spec:
      containers:
        - name: collector
          image: otel/opentelemetry-collector-contrib:0.120.0
          args: ["--config=/config/collector.yaml"]
          volumeMounts:
            - {name: config, mountPath: /config, readOnly: true}
      volumes:
        - name: config
          configMap: {name: measured-collector}
---
apiVersion: v1
kind: Service
metadata:
  name: measured-collector
spec:
  selector: {app: measured-collector}
  ports:
    - {name: otlp-http, port: 4318}
    - {name: metrics, port: 9464}
"@
foreach ($app in @('checkout', 'inventory')) {
    $extras = if ($app -eq 'checkout') { '            - {name: DOWNSTREAM, value: "http://inventory:8080"}' } else { '' }
    $manifests += @"

---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: $app
  annotations:
    tracepulse.io/allow-restart: "true"
    tracepulse.io/database-independent: "true"
    tracepulse.io/rollback-compatible-revisions: "1"
spec:
  replicas: 2
  strategy:
    type: RollingUpdate
    rollingUpdate: {maxUnavailable: 0, maxSurge: 1}
  selector:
    matchLabels: {app: $app}
  template:
    metadata:
      labels: {app: $app}
    spec:
      automountServiceAccountToken: false
      containers:
        - name: workload
          image: node:22-alpine
          args: ["node", "/app/workload.mjs"]
          ports:
            - {name: http, containerPort: 8080}
          env:
            - {name: SERVICE_NAME, value: "$app"}
            - name: POD_NAMESPACE
              valueFrom: {fieldRef: {fieldPath: metadata.namespace}}
            - {name: OTLP_ENDPOINT, value: "http://measured-collector:4318"}
$extras
          readinessProbe:
            httpGet: {path: /health, port: http}
            periodSeconds: 2
          resources:
            requests: {cpu: 100m, memory: 96Mi}
            limits: {memory: 160Mi}
          securityContext:
            allowPrivilegeEscalation: false
            runAsNonRoot: true
            runAsUser: 1000
          volumeMounts:
            - {name: scripts, mountPath: /app, readOnly: true}
      volumes:
        - name: scripts
          configMap: {name: measured-workloads}
---
apiVersion: v1
kind: Service
metadata:
  name: $app
spec:
  selector: {app: $app}
  ports:
    - {name: http, port: 8080}
"@
}
$manifests += @"

---
apiVersion: batch/v1
kind: Job
metadata:
  name: measured-load
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      automountServiceAccountToken: false
      containers:
        - name: load
          image: node:22-alpine
          args: ["node", "/app/load.mjs"]
          env:
            - {name: DURATION_SECONDS, value: "$DurationSeconds"}
          volumeMounts:
            - {name: scripts, mountPath: /app, readOnly: true}
      volumes:
        - name: scripts
          configMap: {name: measured-workloads}
"@
$manifests | & kubectl --kubeconfig $Kubeconfig --context $context -n $namespace apply -f -
if ($LASTEXITCODE -ne 0) { throw 'Failed to deploy measured workloads' }
Invoke-Kube -n $namespace rollout status deployment/checkout --timeout=150s
Invoke-Kube -n $namespace rollout status deployment/inventory --timeout=150s
Invoke-Kube -n $namespace rollout status deployment/measured-collector --timeout=150s
