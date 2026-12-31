# Installation, telemetry and validation

## Enable the analytics

1. Build the server and agent with `mvn verify` and the web UI with `npm ci && npm run build` from `tracepulse-web`. Start the application using the repository's normal Docker, Helm or local startup instructions. Flyway applies pending migrations through V10 on startup.
2. Set the server's `TRACEPULSE_INTELLIGENCE_PROMETHEUS_URL` to the trusted Prometheus endpoint. It defaults to the server's existing `TRACEPULSE_PROMETHEUS_URL`. In Helm, set it under `server.env`. To disable new jobs, set `TRACEPULSE_INTELLIGENCE_ENABLED=false`. Stored results remain readable.
3. Assign the TracePulse cluster ID as the `cluster` label at trusted scrape or ingestion jobs. The cluster ID is available from `GET /api/v1/clusters` or the agent enrollment panel. Attach Kubernetes `namespace` and Deployment `workload` labels to workload series. A separate Prometheus datasource can preserve legacy display-name labels used by live scaling.
4. Load the existing [workload recording rules](../../monitoring/prometheus/workload-rules.yml) and the [intelligence recording rules](../../monitoring/prometheus/intelligence-rules.yml). The examples use kube-state-metrics, cAdvisor and Micrometer's HTTP histogram/count series. Evaluate the rules every 15 seconds and set retention to cover the history you want to replay.
5. For agent topology and deployment history, redeploy the namespace Role and agent version together. The expanded Role reads Services, Ingresses and ReplicaSets. The endpoint and token enrollment remain the existing outbound flow.

The analyzer also accepts the following optional `tracepulse:workload_<signal>` series. Publish them only for workloads to which the metric actually applies.

| Signal suffix | Units and semantics |
| --- | --- |
| `usable_connections`, `connected_clients`, `db_saturated` | PostgreSQL connection counts and a 0/1 saturation observation for the bound database. |
| `db_locks`, `db_slow_queries`, `db_long_transactions`, `db_io_pressure_ratio` | Blocking activity counts and a 0–1 observed I/O pressure ratio. |
| `controller_conflict` | An observed 0/1 controller conflict for the selected Deployment at that timestamp. |
| `startup_seconds` | Recent measured time from scheduling to pod readiness in seconds. |
| `network_error_ratio`, `external_error_ratio` | A 0–1 failure ratio for the workload and its measured dependency calls. |

## Job API

The five job families are `simulations`, `optimization/recommendations`, `forecasts`, `investigations` and `recovery-evaluations` under `/api/v1`. A creation request returns 202 and the job ID. The job contains the cluster and workload, configuration, timestamps and state. Poll `/{id}` until the state becomes `COMPLETE` or `FAILED`, and retrieve the payload from `/{id}/results`. List prior jobs with `?workloadId=<id>&limit=20&offset=0`. Processing is bounded and concurrent server instances claim each job with an atomic database update. A timed-out job becomes failed. Results expire after seven days.

```json
{
  "workloadId": "<TracePulse workload ID>",
  "window": { "start": "<UTC timestamp>", "end": "<UTC timestamp>", "stepSeconds": 60 },
  "scenarios": [{
    "name": "Current targets",
    "startupSeconds": 30,
    "policy": {
      "mode": "AUTOMATIC",
      "minReplicas": 2,
      "maxReplicas": 8,
      "targetCpuPercent": 70,
      "targetRequestsPerSecondPerPod": 120,
      "scaleUpStabilizationSeconds": 15,
      "scaleDownStabilizationSeconds": 300,
      "maxPodsPerMinute": 2,
      "connectionsPerPod": 5
    }
  }]
}
```

Paste the body into `POST /api/v1/simulations` in Swagger UI after substituting an owned workload ID and a whole-second time range aligned with the step. The installed application exposes its OpenAPI schema at `/v3/api-docs`.

## Checks

```sh
mvn verify
promtool check rules monitoring/prometheus/workload-rules.yml monitoring/prometheus/intelligence-rules.yml
promtool test rules monitoring/prometheus/intelligence-rules.test.yml
docker compose config --quiet
helm lint deploy/helm/tracepulse --set server.existingSecret=server-test --set agent.existingSecret=agent-test
cd tracepulse-web
npm ci
npm run build
npx playwright install chromium --only-shell
npm run test:e2e
```

The Playwright run starts a loopback Spring server with disposable H2 storage, Vite and an explicitly test-only telemetry source. It verifies registration, simulation, the advisory draft flow and the intelligence views through browser entry points. The Java tests cover point-in-time inference, missing telemetry, tenant-scoped ranges, replay, database holds, resource recommendations, incident correlation, recovery conditions, and Kubernetes discovery using a mock API server.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Historical telemetry is unavailable | Verify network access from the server to the configured endpoint and the recording rule status. The server uses the same endpoint for bounded, form-encoded PromQL range requests. |
| The query completes with missing values | Compare exact cluster UUID, namespace and workload labels. Clean up duplicate output vectors and confirm recording rules run within the 90-second freshness window. |
| No topology snapshot for an outbound cluster | Check the agent version, enrollment status and namespace Role. Inspect agent debug logs for optional discovery failures. |
| No forecast proposal | Verify telemetry freshness, model coverage, backtest error, measured per-pod capacity and a startup duration. |
| Incomplete baseline or recovery evidence | Review whether the workload has actual HTTP, availability and pod-state telemetry covering the full window. |

Source behavior for range-query encoding and warnings is documented by the Prometheus HTTP API. [Prometheus range queries](https://prometheus.io/docs/prometheus/latest/querying/api/#range-queries)
