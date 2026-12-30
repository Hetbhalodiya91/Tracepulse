param(
    [Parameter(Mandatory = $true)][string]$Kubeconfig,
    [string]$ServerImage = 'tracepulse-server:readiness-final',
    [string]$WebImage = 'tracepulse-web:readiness-final'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$context = 'kind-tracepulse-readiness-secondary'
$namespace = 'tracepulse-package'

function Invoke-Kube {
    & kubectl --kubeconfig $Kubeconfig --context $context @args
    if ($LASTEXITCODE -ne 0) { throw 'kubectl failed in the package validation cluster' }
}

if ((Invoke-Kube config current-context).Trim() -ne $context) { throw "Use a dedicated $context kubeconfig" }
Invoke-Kube create namespace $namespace
$dbPassword = [Guid]::NewGuid().ToString('N')
$signingKey = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$secrets = @{
    apiVersion = 'v1'; kind = 'Secret'; metadata = @{name = 'readiness-package-credentials'}; type = 'Opaque'
    stringData = @{
        POSTGRES_DB = 'tracepulse'
        POSTGRES_USER = 'tracepulse'
        POSTGRES_PASSWORD = $dbPassword
        TRACEPULSE_DB_URL = 'jdbc:postgresql://readiness-metadata:5432/tracepulse'
        TRACEPULSE_DB_USER = 'tracepulse'
        TRACEPULSE_DB_PASSWORD = $dbPassword
        TRACEPULSE_JWT_SECRET = $signingKey
    }
} | ConvertTo-Json -Compress
$secrets | & kubectl --kubeconfig $Kubeconfig --context $context -n $namespace create -f -
if ($LASTEXITCODE -ne 0) { throw 'Package validation Secret creation failed' }

@'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: readiness-metadata
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests: {storage: 1Gi}
---
apiVersion: v1
kind: Service
metadata:
  name: readiness-metadata
spec:
  selector: {app: readiness-metadata}
  ports:
    - {name: postgres, port: 5432}
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: readiness-metadata
spec:
  strategy: {type: Recreate}
  selector:
    matchLabels: {app: readiness-metadata}
  template:
    metadata:
      labels: {app: readiness-metadata}
    spec:
      automountServiceAccountToken: false
      containers:
        - name: postgres
          image: postgres:16-alpine
          env:
            - {name: PGDATA, value: /var/lib/postgresql/data/pgdata}
          envFrom:
            - secretRef: {name: readiness-package-credentials}
          readinessProbe:
            exec:
              command: ["pg_isready", "-U", "tracepulse", "-d", "tracepulse"]
            periodSeconds: 2
          volumeMounts:
            - {name: data, mountPath: /var/lib/postgresql/data}
      volumes:
        - name: data
          persistentVolumeClaim: {claimName: readiness-metadata}
'@ | & kubectl --kubeconfig $Kubeconfig --context $context -n $namespace apply -f -
if ($LASTEXITCODE -ne 0) { throw 'Package validation PostgreSQL creation failed' }
Invoke-Kube -n $namespace rollout status deployment/readiness-metadata --timeout=150s
& helm upgrade --install tracepulse-package (Join-Path $root 'deploy/helm/tracepulse') --kubeconfig $Kubeconfig --kube-context $context -n $namespace --set "server.image=$ServerImage" --set "web.image=$WebImage" --set server.existingSecret=readiness-package-credentials --set agent.enabled=false --wait --timeout 5m
if ($LASTEXITCODE -ne 0) { throw 'Helm package validation did not finish' }
Invoke-Kube -n $namespace get pods
