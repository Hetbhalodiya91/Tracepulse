# Deployment Intelligence

Select a Deployment and an evaluation window with enough application samples to assess release health. The service enumerates bounded ReplicaSet history using Deployment owner UID and the Kubernetes revision annotation. Current ReplicaSet creation time anchors a pre/post comparison of HTTP errors, latency, CPU, memory, restarts, readiness and availability.

The dashboard flags regression signals and shows a previous baseline revision only when contiguous revision history and stable availability and application error evidence support it. A cluster database incident, a material traffic change or external dependency errors can hold a recommendation. Labels and owner references indicate recognized GitOps or external ownership. ReplicaSet creation time can differ from the time a previously seen revision became active, so confirm the release timestamp from deployment records in that situation.

Direct Kubernetes registrations can request and approve a rollback when TRACEPULSE_ROLLOUT_ACTIONS_ENABLED=true. The target must be the preceding verified baseline candidate and appear in the Deployment's schema-compatible list, for example tracepulse.io/rollback-compatible-revisions: "1,3". The approval is bound to the original Deployment UID and generation. Reviewed actions expire after five minutes.

The executor rechecks ownership, health and compatibility before a resource-version-guarded template update. It verifies the exact marked rollout generation and waits for updated and available replicas plus three healthy HTTP samples. It requires measured traffic before claiming recovery. Approvals, outcomes and holds are recorded in audit history. Agent-side rollback and notifications for rollback failures remain open.

Use `GET /api/v1/workloads/{id}/release-health?windowMinutes=30&minimumSamples=8`. [Historical telemetry setup](testing-and-validation.md)
