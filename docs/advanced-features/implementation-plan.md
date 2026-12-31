# TracePulse infrastructure intelligence implementation plan

## Repository findings

| Area | Existing entry points and integration |
| --- | --- |
| Scaling | `tracepulse-core` owns `ScalingEngine`, policy validation and `ConnectionBudget`. The server scheduler owns direct and simulated reconciliation. The outbound operator owns agent reconciliation using synchronized TracePulseScaler resources and a namespace Lease. |
| Workload inventory | `ClusterWorkloadService` looks up organization-owned clusters and workloads. `ClusterClientResolver` selects Fabric8, the outbound/remote integration or the existing simulator. Kubernetes writes currently use Deployments' scale subresource. |
| Coordination | Server-side manual scaling, reconciliation and policy writes serialize using the cluster database row. The outbound operator owns its writes locally. A control-plane lock alone cannot coordinate with that operator. |
| Metrics and PostgreSQL | `PrometheusMetrics` and `WorkloadMetricsCollector` read instant vectors. The live metrics service publishes SSE and keeps 120 points in memory. `DatabaseIncidents` and the agent's `PostgresMonitor` expose live health and connection budgets. A restart can erase live history, and current samples cannot reconstruct historical database health. |
| API and authorization | The server uses versioned Spring MVC endpoints, springdoc, JWT authentication backed by current membership, a common error handler and organization-scoped inventory. Existing cluster display names are unsuitable as cross-tenant telemetry identifiers. |
| Persistence, incidents and notifications | Flyway migrations V1–V4 create inventory, scaling decision history, incident delivery state and agent enrollment. Existing incidents are PostgreSQL rule incidents, with delivery retries and audit records. |
| Dashboard | React 19, TypeScript, TanStack Query, Recharts and Lucide. The dashboard uses internal navigation, cluster selection and a shared authenticated API client. |
| Packaging and tests | Maven reactor, Vite, Docker Compose, Helm and namespace-scoped Kubernetes RBAC. Java suites use JUnit, a Fabric8 mock server and Spring MockMvc with H2 PostgreSQL compatibility mode. |

## Phases and dependencies

1. Establish a clean baseline against the current working tree and document ownership and integration contracts.
2. Add fixed, tenant-scoped PromQL range templates and bounded persistent analytics jobs. Reuse the existing audit service and define coordination requirements for exposure of mutating actions.
3. Replay policies through the production scaling engine with a virtual clock and explicit CPU, memory and database models. Produce percentile-based resource recommendations with optional cost assumptions.
4. Forecast traffic with explainable providers and point-in-time backtesting. Feed fresh, validated scale-up proposals into the existing preview path before considering live policy use.
5. Build topology from Kubernetes references and service-graph telemetry. Keep discovery sources explicit and scope each read to the selected cluster and namespace.
6. Rank diagnostic hypotheses, store evidence and correlate existing incidents without treating correlated metrics as confirmed causation.
7. Add durable restart proposals and approval handling. Require coordination with the current writer, ownership checks, idempotency, cooldowns and verification before enabling execution.
8. Add release regression detection and validated rollback targets. Gate rollback eligibility on GitOps, schema compatibility, previous revision health and observed workload identity.
9. Verify normal entry points, failure handling, tenant isolation, packaging and the dashboard. Record any environmental limitations and unfinished safety gates.

Historical analysis must use the internal cluster ID and fixed metric names. An operator-configured Prometheus endpoint serves all analysis requests. New APIs accept inventory IDs and typed parameters, with no user-supplied URLs or PromQL. Analysis results have bounded retention and carry evidence or an explicit availability status.
