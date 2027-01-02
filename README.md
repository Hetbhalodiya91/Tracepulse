# TracePulse

> **Repository status:** Application modules, monitoring rules, deployment manifests, host agent, examples, and documentation have been migrated into this repository. Automated tests, builds, and runtime verification have not been executed here (`NOT RUN`). Project planning files under `project-planning/` are kept locally outside Git commits.

For an existing managed Windows Campus installation, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\start-local.ps1` from this directory. The launcher uses the saved PostgreSQL installation, starts Docker Desktop if needed, and reconnects the existing Campus cluster when configured. Keep the launcher running and use the dashboard URL it prints. Ctrl+C stops its services and forwards. The Docker containers remain available.

Only one local launcher can run at a time. The `-Persistent` flag selects a separate H2 database with its own registrations. For missing Overview values, expand **Metric sources** and compare the workload scrape times with the stream update time. The managed Prometheus readiness endpoint is `http://127.0.0.1:19097/-/ready`. The launcher probes each forward every ten seconds and replaces a stalled connection after three failures. See the printed service log directory for individual forward errors.

For a private installation, start with the [production deployment checklist](docs/production.md). The default server requires a private JWT signing key. Registration and new direct cluster connections are closed by default.

See the [operations guide](docs/operations-windows.md) for scaling windows, deployment logs, metrics retention and scheduled PostgreSQL backups.

### 1. Project Overview

TracePulse monitors Kubernetes deployments and recommends or applies replica changes based on workload metrics and PostgreSQL capacity. It combines deployment discovery, scaling policies, decision history, and database incidents in one dashboard. The first release uses a rule-based scaling engine.

### 2. Key Features

The dashboard opens on **Websites**. See the [website operator guide](docs/websites.md) for discovery rules, agent setup, logs and alert delivery.

For servers without Kubernetes, open **Docker & Linux** and follow the [host monitoring guide](docs/hosts.md). Monitor Compose containers and systemd services, add local HTTP downtime alerts and optionally enable crash recovery on the host.

- Register an organization, sign in with JWT authentication, and discover workloads across registered clusters.
- Use the built-in simulator, connect directly to Kubernetes, or enroll a namespace-scoped outbound agent. A direct registration can also use the agent HTTP API as its adapter.
- View desired and ready replicas, workload metrics, recent decisions, scaling events, and audit logs. Direct and simulated connections support manual scaling and pod details. Outbound connections show deployment counts and scaling history and use policies for replica changes.
- Evaluate deployment policies in **Monitor** (`MONITOR`), **Recommend** (`RECOMMEND`), **Automatic** (`AUTOMATIC`), and **Paused** (`PAUSED`). Monitor records what it sees, Recommend records a proposed change, Automatic can apply it, and Paused suspends policy actions.
- Limit scale-ups using a PostgreSQL connection budget and active health findings. The dashboard supports incident acknowledgement, SMTP alerts, and cluster-scoped Slack and generic webhook delivery with per-channel retries.

### 3. Technology Stack

| Layer | Technology |
| --- | --- |
| Backend | Java 21, Maven, Spring Boot 3.4.4, Spring MVC, Spring Security, Spring Data JPA, JJWT, Springdoc OpenAPI |
| Kubernetes | Fabric8 7.1.0, Java Operator SDK 5.0.4, Kubernetes `Deployment`, `Lease`, and `TracePulseScaler` resources |
| Persistence | PostgreSQL 16 in Compose, Flyway schema migrations, H2 in the Windows local profile and integration tests |
| Observability and alerts | Prometheus v3.2.1 in Compose, Micrometer, PostgreSQL exporter, server-sent events, SMTP and Mailpit |
| Dashboard | React 19, TypeScript 5.8, Vite 6, Tailwind CSS 4, TanStack Query, Zustand, Recharts, Lucide |
| Packaging and testing | Docker, Docker Compose, Helm, kind, kubectl, JUnit 5, Spring MockMvc, Fabric8 mock server, optional k6 |

### 4. Architecture

The dashboard calls the Spring Boot control plane through the Vite development proxy or the packaged NGINX proxy. The control plane stores organizations, registrations, policies, decisions, scaling events, incidents, and audit records. The agent reports workloads, metrics, database health, and decisions to the control plane and receives its assigned policies in the same sync response. The control plane's own scheduler handles direct and simulated registrations.

```mermaid
flowchart LR
    UI["React dashboard"] <-->|REST and SSE| Server["Spring Boot control plane"]
    Server <-->|JPA and Flyway| Metadata["PostgreSQL metadata or local H2"]
    Server -->|Direct connection| Kube["Kubernetes API"]
    Server --> Simulator["In-memory simulator"]
    Agent["TracePulse agent and operator"] -->|Outbound reports| Server
    Server -.->|Policies in sync response| Agent
    Agent -->|Deployments, scale, Lease, scaler status| Kube
    Prom["Prometheus"] -->|Workload metrics| Agent
    Prom -->|Direct workload metrics| Server
    DB["Monitored PostgreSQL"] -->|Connection capacity and health| Agent
    DB -->|Connection capacity and health| Server
    Server --> Alerts["SMTP, Slack, generic webhook"]
```

The control plane and agent both use the same scaling engine in `tracepulse-core`. An enrolled agent stores its synchronized policies as `TracePulseScaler` resources. The namespace leader reconciles those resources and can keep using them during a control-plane outage.

### 5. Project Structure

| Path | Contents |
| --- | --- |
| [tracepulse-core](tracepulse-core) | Policy evaluation, connection budget calculation, and shared DTOs |
| [tracepulse-agent](tracepulse-agent) | Agent entry point `TracePulseAgentApplication`, Kubernetes adapters, metrics collector, operator, and sync scheduler |
| [tracepulse-server](tracepulse-server) | Server entry point `TracePulseServerApplication`, APIs, security, policy scheduler, persistence, incidents, and notifications |
| [tracepulse-web](tracepulse-web) | Browser entry point `src/main.tsx`, dashboard, policy editor, and API clients |
| [deploy](deploy) | Kubernetes CRD and RBAC, kind example, Helm chart, and NGINX configuration |
| [monitoring](monitoring) | Prometheus scrape and recording rules plus PostgreSQL initialization |
| [examples/sample-app](examples/sample-app) | NGINX deployment, sample scaler, monitoring manifests, and k6 script |
| [docs](docs) | QA results, screenshots, and the earlier requirements comparison |
| [pom.xml](pom.xml), [Dockerfile](Dockerfile), [docker-compose.yml](docker-compose.yml) | Maven reactor, runtime images, and local dependency configuration |
| [start-local.bat](start-local.bat), [start-local.ps1](start-local.ps1), [CI workflow](.github/workflows/ci.yml) | Windows launcher scripts and GitHub Actions CI workflow (not yet run) |

### 6. Prerequisites

- JDK 21, Maven 3.9, and Node.js 22 with npm for the development build. CI uses Java 21 and Node.js 22.
- Docker and Docker Compose for the default PostgreSQL, Prometheus, PostgreSQL exporter, and Mailpit stack. The `local` Spring profile defaults to a file-backed H2 database.
- For live mode, a test Kubernetes cluster and `kubectl` with access to that cluster. Docker and kind can create a local cluster. Use Helm for chart deployments and k6 for the optional sample load test.
- An accessible Prometheus endpoint with suitable workload series for metric-driven decisions. Supply a separate monitored PostgreSQL connection where database protection is needed.

### 7. Installation and Setup

Run from the repository root.

```sh
mvn -B package
npm --prefix tracepulse-web ci
npm --prefix tracepulse-web run build
```

The first command runs the Java tests and packages both executable JARs. The frontend command uses the checked-in lockfile. The dashboard development server uses the same installed dependencies.

For the default local services, run `docker compose up -d`. The supplied Compose development ports are PostgreSQL `5433`, Prometheus `9090`, SMTP `1025`, and Mailpit UI `8025`. The PostgreSQL exporter participates on the Compose network.

### 8. Configuration

The server reads [application.yml](tracepulse-server/src/main/resources/application.yml) and the optional [local profile](tracepulse-server/src/main/resources/application-local.yml). The agent reads its own [application.yml](tracepulse-agent/src/main/resources/application.yml). Supply credentials through process environment variables or deployment Secrets. The checked-in development defaults are intended for local use.

| Settings | Purpose |
| --- | --- |
| `TRACEPULSE_DB_URL`, `TRACEPULSE_DB_USER`, `TRACEPULSE_DB_PASSWORD` | Server metadata PostgreSQL connection. The local profile specifies H2. |
| `TRACEPULSE_MFA_KEY` | Separate base64-encoded 32-byte key for authenticator enrollment. See [account security](docs/production.md#account-security). |
| `TRACEPULSE_JWT_SECRET`, `TRACEPULSE_JWT_EXPIRATION_MS`, `TRACEPULSE_CORS_ORIGINS` | Server signing key, token lifetime (default 1 hour), and allowed browser origins |
| `TRACEPULSE_ALLOW_DIRECT_CLUSTERS` | Defaults to false outside local development and tests. Use an outbound agent for shared installations. |
| `TRACEPULSE_REGISTRATION_CODE` | Temporary private code for creating administrator workspaces. Remove after onboarding. |
| `TRACEPULSE_PROMETHEUS_URL`, `TRACEPULSE_PROMETHEUS_CLUSTER` | Prometheus URL (defaults to `http://localhost:9090`). The agent uses an explicit series label or falls back to `TRACEPULSE_CLUSTER_NAME`. Direct mode matches the registered cluster name. |
| `TRACEPULSE_AGENT_MODE`, `TRACEPULSE_KUBECONFIG_PATH`, `TRACEPULSE_KUBE_CONTEXT` | Agent mode (`SIMULATED` by default or `KUBERNETES`) and optional Kubernetes client configuration |
| `TRACEPULSE_OPERATOR_ENABLED`, `TRACEPULSE_OPERATOR_NAMESPACE` | Enable the operator in Kubernetes mode and select a namespace. Registering a namespace enables Lease-based leadership. |
| `TRACEPULSE_AGENT_CLUSTER_ID`, `TRACEPULSE_AGENT_TOKEN`, `TRACEPULSE_SERVER_URL` | Enrolled agent identity, cluster-specific credential, and control-plane URL. Enrollment accepts HTTPS or loopback HTTP in local development. |
| `TRACEPULSE_AGENT_ID`, `TRACEPULSE_CLUSTER_NAME`, `TRACEPULSE_AGENT_HTTP_API_ENABLED` | The unauthenticated management API is off by default. Only enable it on trusted loopback for development. Helm exposes health probes with the management API disabled. |
| `TRACEPULSE_MONITORED_DB_URL`, `TRACEPULSE_MONITORED_DB_USER`, `TRACEPULSE_MONITORED_DB_PASSWORD`, `TRACEPULSE_MONITORED_DB_HEADROOM` | PostgreSQL workload monitoring on the server or agent, with five connections reserved by default |
| `TRACEPULSE_MONITORED_DB_CLUSTER_ID`, `TRACEPULSE_MONITORED_DB_CONNECTIONS_PER_POD`, `TRACEPULSE_POSTGRES_EXPORTER_INSTANCE` | Server monitoring target registration, connection-budget default, and optional exporter instance. Set `connectionsPerPod` on a workload policy to specify its pool size. |
| `TRACEPULSE_SMTP_HOST`, `TRACEPULSE_SMTP_PORT`, `TRACEPULSE_SMTP_USERNAME`, `TRACEPULSE_SMTP_PASSWORD`, `TRACEPULSE_SMTP_AUTH`, `TRACEPULSE_SMTP_STARTTLS`, `TRACEPULSE_DB_ALERT_FROM` | Server SMTP delivery and incident sender |
| `TRACEPULSE_ALERT_WEBHOOK_CLUSTER_ID`, `TRACEPULSE_ALERT_WEBHOOK_URL`, `TRACEPULSE_SLACK_WEBHOOK_URL` | Optional webhook and Slack destinations for the specified cluster |
| `TRACEPULSE_WEBSITE_EMAIL` | Enable website outage and recovery email for configured organization recipients. Defaults to false. |
| `TRACEPULSE_WEBSITE_WEBHOOK_HOST_ID`, `TRACEPULSE_WEBSITE_WEBHOOK_URL` | Optional [website event webhook](docs/hosts.md) for one registered server |
| `VITE_API_PROXY_TARGET` | Vite `/api` proxy, defaulting to `http://localhost:8080` |
| `TRACEPULSE_METRICS_INTERVAL_MS` | Delay between collection scheduler ticks, default 500 ms. A cluster has at most one collection in flight; collection and network time affect actual delivery. Lower values increase query and Kubernetes API load. |
| `TRACEPULSE_METRICS_INVENTORY_CACHE_MS` | Metrics-only Kubernetes inventory cache, default 1000 ms; allowed range 0–5000 ms, with 0 disabling the cache. Scaling checks still read current deployment state directly. |

The live metrics graph streams each collected sample and shows its collection time to millisecond precision. In the Campus Events demo, application metrics are scraped every second, Kubernetes metrics every ten seconds, and recording rules evaluated every five seconds; existing deployments must reload or reapply their configuration. Backend collection can therefore repeat the same source reading. Request rate and latency use a 30-second window. Prometheus scrape and recording-rule intervals, upstream instrumentation, and rate windows limit how quickly values actually change. Outbound-agent reports use their separate heartbeat interval (15 seconds by default). This pipeline does not provide 20 ms measurements or a 20 ms delivery guarantee; that requires a different high-frequency telemetry source and transport.

The server exposes collection duration, collection failures, samples with all measured fields unavailable, and stream write failures through its Prometheus actuator endpoint. These counters do not measure individual dropped application requests or partially missing samples. Use them alongside Prometheus target health and an agreed workload to compare collection time and sample freshness before and after changes.

Metric streams deliver independently of collection. A slow subscriber receives the latest pending snapshot per cluster, and `tracepulse_metrics_stream_coalesced_total` counts superseded pending snapshots. The dashboard reconnects a silent direct-cluster stream after eight seconds; outbound-agent streams have a longer threshold to accommodate their separate reporting cadence. A connected stream is not proof that its Prometheus inputs are fresh; check the displayed source timestamps as well.

Load [the workload recording rules](monitoring/prometheus/workload-rules.yml) into a Prometheus that scrapes kube-state-metrics and kubelet cAdvisor to collect CPU and memory. The rules match workloads using cluster, namespace, and pod labels. Request rate and p95 latency require the application to expose `http_server_requests_seconds_count` and `http_server_requests_seconds_bucket` with cluster, namespace, and workload labels. The bundled NGINX example supports CPU and memory collection through the Kubernetes scrape setup.

**PostgreSQL incident rules**

| Rule | Trigger |
| --- | --- |
| DB-001 | Client sessions exhaust the usable connection budget. |
| DB-002 | A running query is older than five seconds. |
| DB-003 | A query waiting on a lock has run for over five seconds. |
| DB-004 | Deadlocks increase by at least one in five minutes. |
| DB-005 | A transaction is open for over 60 seconds. |
| DB-006 | A session is idle in a transaction for over 30 seconds. |
| DB-007 | At least ten idle sessions consume at least half of the usable connection budget. |
| DB-008 | A statement averages at least 500 ms over at least five calls. |
| DB-009 | The buffer cache miss ratio reaches 10% over five minutes. |
| DB-010 | Temporary file writes reach 64 MiB in five minutes. |
| DB-011 | The monitoring connection is unavailable. |

Deadlock, cache miss, and temporary file rules need PostgreSQL exporter metrics. Incident delivery uses configured SMTP, Slack, or webhook settings. [Monitoring thresholds and queries](tracepulse-agent/src/main/java/io/tracepulse/agent/service/PostgresMonitor.java)

### 9. How to Run the Project

**Windows quick start**

```powershell
.\start-local.bat -Rebuild
```

The Windows launcher defaults to PostgreSQL. It stops if PostgreSQL is unavailable. Use -InMemory explicitly for a disposable session. See [storage operations](docs/storage.md). After starting Compose, use `.\start-local.bat -Postgres` for PostgreSQL. The launcher checks the server, agent, and dashboard and prints the selected ports and log directory. Stop the stack with Ctrl+C.

For a persistent local-only H2 database, run `.\start-local.bat -Persistent`. It stores metadata under `TracePulse/data` and starts with a separate empty database; it does not import an existing in-memory session. The file can contain account and cluster configuration, so protect and back it up appropriately. This local option is not a production database; use PostgreSQL for production and multi-instance deployments. If no `TRACEPULSE_JWT_SECRET` is supplied, the local signing key changes on restart and users must sign in again.

**Run each service explicitly**

```sh
# Run each long-lived command in a separate terminal
docker compose up -d
java -jar tracepulse-server/target/tracepulse-server-0.1.0-SNAPSHOT.jar --spring.profiles.active=dev
java -jar tracepulse-agent/target/tracepulse-agent-0.1.0-SNAPSHOT-exec.jar --server.address=127.0.0.1 --tracepulse.agent.http-api-enabled=true
npm --prefix tracepulse-web run dev
```

The dashboard defaults to `http://localhost:5173`, the API to `http://localhost:8080/api/v1`, and local agent health to `http://localhost:8081/agent/v1/health`. For a standalone H2 server, replace `--spring.profiles.active=dev` with `--spring.profiles.active=local`. If the server runs on port `8082`, set `VITE_API_PROXY_TARGET=http://127.0.0.1:8082` before starting Vite.

**Prepare the sample Kubernetes deployment**

Use a dedicated development cluster. These commands target the kind context specified by the repository's example configuration.

```sh
kind create cluster --config deploy/kubernetes/kind-config.yaml
kubectl --context kind-tracepulse-local apply -f deploy/kubernetes/tracepulsescaler-crd.yaml
kubectl --context kind-tracepulse-local apply -f deploy/kubernetes/rbac-namespaced.yaml
kubectl --context kind-tracepulse-local apply -f examples/sample-app/deployment.yaml
kubectl --context kind-tracepulse-local -n tracepulse-demo rollout status deployment/ecommerce-api
```

To collect live CPU and memory on this cluster, install the supplied example Prometheus setup and forward its port before starting the Kubernetes-side collector.

```sh
kubectl --context kind-tracepulse-local -n tracepulse-demo create configmap tracepulse-demo-recording-rules --from-file=monitoring/prometheus/workload-rules.yml
kubectl --context kind-tracepulse-local apply -f examples/sample-app/monitoring.yaml
kubectl --context kind-tracepulse-local -n tracepulse-demo rollout status deployment/tracepulse-demo-prometheus
kubectl --context kind-tracepulse-local -n tracepulse-demo port-forward svc/tracepulse-demo-prometheus 9091:9090
```

Set `TRACEPULSE_PROMETHEUS_URL=http://127.0.0.1:9091` on the host process. Use `kind-tracepulse-local` as the registered cluster name for direct mode or as the agent's Prometheus cluster label. To run the included traffic scenario, forward `svc/ecommerce-api` to local port `18080` in a second terminal, then run `k6 run examples/sample-app/load.js`.

**Deploy with containers**

```sh
docker build --target server -t tracepulse-server:local .
docker build --target agent -t tracepulse-agent:local .
docker build --target web -t tracepulse-web:local .
```

Build the Java JARs and frontend bundle before building the images. Apply the CRD before installing the chart with the agent enabled. Create Kubernetes Secrets with the server database and signing settings and the agent's enrollment and database settings, as applicable. With kind, load the images into the target cluster first.

```sh
helm upgrade --install tracepulse-stack deploy/helm/tracepulse -n tracepulse-demo \
  --set server.existingSecret=tracepulse-server \
  --set agent.existingSecret=tracepulse-agent
```

For centralized deployment, install the control plane with `agent.enabled=false`, expose the dashboard and `/api` through HTTPS, and install an agent in each target namespace with `server.enabled=false,web.enabled=false`. A standalone operator can use its own `TracePulseScaler` resources without outbound enrollment.

### 10. Recommended Mode — Complete Workflow

1. Sign in, pick an enrolled or direct Kubernetes cluster, and open **Scaling Policies**. Select the deployment.
2. Set **Operating mode** to **Recommend**. Enter the minimum and maximum replicas, at least one metric target, the stabilization windows, and the maximum pod changes per minute. Supply the workload's PostgreSQL pool size if it should be protected.
3. Check **Live decision preview** and select **Save policy**. An outbound policy is synchronized to the namespace leader. A direct or simulated policy is evaluated by the control plane.
4. The engine calculates a replica target for each configured metric it receives, takes the highest target, and applies replica bounds, controller checks, the database budget, stabilization, and the rolling rate limit. **Recent decisions** displays the proposed replica count when these checks yield `RECOMMEND`.
5. Check the workload's replica count. Recommend records the proposed change and leaves the Deployment's desired replicas at their existing value.

The QA input was `tracepulse-demo/ecommerce-api` with two ready replicas, a 90% CPU sample from the test Prometheus rule, and a 70% CPU target. The decision recommended three replicas.

![Recommend configuration and preview](docs/screenshots/recommended-mode/02-recommend-configuration.png)

### 11. Automatic Agent Mode — Complete Workflow

**Windows agent setup**

Register an **Outbound Agent** cluster and open **Workloads → Agent enrollment**. Use **Copy command**, then run the command in PowerShell from the TracePulse project folder. Choose the Kubernetes context and namespace. When prompted, issue or copy the token in the dashboard and press Enter in PowerShell. The launcher validates the token and starts the agent using the dashboard's API endpoint. For the bundled kind demo, it also connects to the demo Prometheus service when available. Check **Agent enrollment** for the first report.

The launcher needs the agent JAR, a Kubernetes context with namespace access, and the TracePulseScaler CRD. Use the steps below to configure the agent environment manually.

1. In **Workloads → Connect Cluster**, register an **Outbound Agent** cluster. An organization administrator issues a cluster-scoped token. Put the token in the agent process environment or its deployment Secret.
2. Set the host agent's namespace, Kubernetes context, control-plane URL, and enrollment settings. For a host agent targeting the supplied example, use the following process environment after setting `TRACEPULSE_AGENT_CLUSTER_ID` and `TRACEPULSE_AGENT_TOKEN`.

   ```powershell
   $env:TRACEPULSE_AGENT_MODE = 'KUBERNETES'
   $env:TRACEPULSE_OPERATOR_ENABLED = 'true'
   $env:TRACEPULSE_OPERATOR_NAMESPACE = 'tracepulse-demo'
   $env:TRACEPULSE_KUBE_CONTEXT = 'kind-tracepulse-local'
   $env:TRACEPULSE_CLUSTER_NAME = 'kind-tracepulse-local'
   $env:TRACEPULSE_PROMETHEUS_URL = 'http://127.0.0.1:9091'
   $env:TRACEPULSE_SERVER_URL = 'http://127.0.0.1:8080'
   java -jar tracepulse-agent/target/tracepulse-agent-0.1.0-SNAPSHOT-exec.jar
   ```

3. When the agent connects, select **Refresh Discovery** from **Workloads**. Open **Scaling Policies**, select the deployment, choose **Automatic**, review the preview, and save. The preview displays `SCALE` for an eligible change. The write happens after the namespace leader synchronizes and reconciles the saved policy.
4. The operator checks for a competing HPA or scaler before patching the Kubernetes scale subresource. It records `APPLIED` upon a successful write and reports the decision and scaling event to the control plane. Kubernetes independently schedules the new pods.
5. Verify **Recent decisions** and **Workloads → Scaling History**. Use `kubectl --context kind-tracepulse-local -n tracepulse-demo get deployment ecommerce-api` to verify desired and ready replicas.

To manage a standalone operator through Kubernetes, apply [the sample scaler](examples/sample-app/scaler.yaml) and inspect `kubectl -n tracepulse-demo get tracepulsescalers -o yaml` with the intended context. Its policy starts in Recommend. An HPA or another `TracePulseScaler` targeting the same Deployment can produce `CONTROLLER_CONFLICT`. Use one policy owner per Deployment.

![Automatic configuration and the 2-to-3 preview](docs/screenshots/automatic-agent-mode/01-automatic-preview.png)

### 12. Execution Results

Both modes passed on 12 December 2026. The audit used revision `77f7a7c`, an isolated kind cluster, live Kubernetes v1.37.0, PostgreSQL metadata, and the enrolled TracePulse agent. A fixed Prometheus recording rule supplied the same 90% CPU sample to both policies for `tracepulse-demo/ecommerce-api`.

Recommend proposed three replicas and the Deployment stayed at **2 desired / 2 ready**. Automatic applied the change and the Deployment reached **3 desired / 3 ready**. The control plane stored one `AUTOMATIC` scaling event attributed to the TracePulse agent. [QA report](docs/test-results.md) · [Runtime evidence](docs/evidence/runtime.txt)

### 13. Comparison of Both Modes

| Comparison | Recommended Mode | Automatic Agent Mode |
| --- | --- | --- |
| Execution workflow | Save Recommend in the dashboard. The leader syncs and evaluates the policy. | Save Automatic in the dashboard. The leader syncs, evaluates, and can apply the policy. |
| Configuration | `RECOMMEND`, 2–3 replicas, CPU target 70%, stabilization 0 s, limit 2 pods/min. | `AUTOMATIC` with the same bounds, target, windows, and limit. |
| Input handling | Starting replicas 2, CPU 90%, traffic and memory targets unset. | Starting replicas 2 with the same CPU sample and target inputs. |
| Execution behavior | The preview and stored decision both returned `RECOMMEND` for 2 → 3. | The preview returned `SCALE`. The operator reported `APPLIED` for 2 → 3 and later held at the configured maximum. |
| Final output | 2 desired / 2 ready, zero scaling events. | 3 desired / 3 ready, one agent scaling event. |
| Save acknowledgement to agent decision | 12.89 s | 12.36 s |
| Save acknowledgement to first observed control-plane history | 28.02 s | 27.82 s |
| Errors and warnings | No errors in the successful policy run. | No errors in the successful policy run. |

These timings reflect one pair of runs with the default 15-second agent sync cadence. They include waiting for the agent's next sync and, for the history measurement, the return sync and polling. [Timing details and startup warnings](docs/test-results.md)

### 14. Testing

Run `mvn -B test` for the existing suite and `npm --prefix tracepulse-web run build` for TypeScript checking and production bundling. The repository has no frontend automated test script. The December 12 audit ran all 11 Java tests and built the frontend. See [test results](docs/test-results.md) for scenario coverage, observed warnings, and open issues.

### 15. Screenshots Gallery

**Recommended Mode**

![TracePulse sign-in page on the running dashboard](docs/screenshots/recommended-mode/01-dashboard-startup.png)

![Recommend saved with a 2-to-3 decision in history](docs/screenshots/recommended-mode/03-recommend-decision-history.png)

**Automatic Agent Mode**

![The agent's applied 2-to-3 decision in the dashboard](docs/screenshots/automatic-agent-mode/02-applied-decision-history.png)

![The Kubernetes workload at three desired and three ready replicas](docs/screenshots/automatic-agent-mode/03-deployment-three-ready.png)

![The automatic scale event in Scaling History](docs/screenshots/automatic-agent-mode/04-scaling-event.png)

### 16. Complete Project Workflow

```mermaid
flowchart TD
    Start["Register or sign in"] --> Connect["Select or register a cluster"]
    Connect --> Discover["Discover workloads and collect metrics"]
    Discover --> Configure["Choose a deployment and configure a policy"]
    Configure --> Preview["Preview the decision"]
    Preview --> Save["Save the policy"]
    Save --> Route{"Cluster connection"}
    Route -->|Outbound Agent| Sync["Leader receives and stores policy in a TracePulseScaler"]
    Route -->|Direct or simulated| Scheduler["Control-plane scheduler loads saved policy"]
    Sync --> Evaluate["Evaluate metrics, controller ownership, database cap, stabilization, and rate limit"]
    Scheduler --> Evaluate
    Evaluate --> Mode{"Eligible replica change and policy mode?"}
    Mode -->|Recommend| Recommend["Record proposed replicas"]
    Mode -->|Automatic| Scale["Apply target through the cluster adapter"]
    Mode -->|Monitor, Paused, or a guard condition| Hold["Record the applicable decision"]
    Recommend --> History["Report or store decision for dashboard"]
    Scale --> Result["Record APPLIED or SCALE_FAILED"]
    Result --> History
    Hold --> History
```

### 17. Troubleshooting

| Symptom | What to check |
| --- | --- |
| `No Java 21+ JDK found` | Install JDK 21 and point `JAVA_HOME` to the JDK, or use the explicit Java commands. |
| API proxy connects to the wrong port | Match `VITE_API_PROXY_TARGET` to the control plane and restart Vite. The Windows launcher sets it automatically. |
| Policy returns `METRICS_UNAVAILABLE` | Confirm the configured target has a matching Prometheus series and the expected cluster labels. The built-in simulator provides replica counts only. An outbound preview discards metrics over 60 seconds old. |
| `CONTROLLER_CONFLICT` | Check the Deployment for an HPA or a competing `TracePulseScaler`. Inspect the custom resource status. |
| Agent registration remains disconnected | Verify the cluster ID and token, namespace, operator settings, control-plane URL, and the `tracepulse-scaler` Lease. Check that the agent can list the expected Deployment and reach the server. |
| Scaling Policies has no deployment after enrollment | Once the agent reports a heartbeat, use **Workloads → Refresh Discovery**, then return to **Scaling Policies**. |
| Preview still proposes a change after it appears in Recent decisions | Preview and decision history refresh separately. Check **Recent decisions** for the applied action and **Workloads** for ready and desired replicas. |
| Scale-up stops at the database budget | Check **Incidents**, the monitored PostgreSQL connection, configured headroom, and the workload pool size. PostgreSQL monitoring can use the `pg_monitor` role. Enable `pg_stat_statements` where statement metrics are required. |
| Scale request returns HTTP 409 on outbound cluster | Configure an agent-managed policy. The dashboard's manual scale and pod detail workflows require a direct connection. |

### 18. Limitations and Future Improvements

Scaling targets Kubernetes Deployments. Metrics history stays in memory with up to 120 samples per workload, while the database stores policy and decision records. Each agent monitors one configured PostgreSQL connection. The shipped NGINX sample needs separate instrumentation for request rate and latency.

The [requirements comparison](docs/requirements-status.md) tracks planned work for multi-database registration and binding, capacity diagnostics, OIDC, and production deployment and recovery validation.

### 19. Conclusion

TracePulse's shared policy engine supports advisory and automatic replica decisions. The [QA report](docs/test-results.md) records the measured outcome for both modes and links it to the browser and Kubernetes evidence from the audited revision.
