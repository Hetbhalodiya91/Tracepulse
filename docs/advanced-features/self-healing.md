# Self-Healing recommendations

Organization administrators can save a workload-specific persistence threshold, an optional daily UTC maintenance window and a pause setting. Recovery evaluations inspect the last hour of crash-loop and readiness data. They require fresh evidence and continuous degradation at the selected resolution. Existing PostgreSQL health and controller or rollout findings can redirect the recommendation to the system that needs attention.

The dashboard shows evaluation history and supporting evidence. A direct Kubernetes registration can request and explicitly approve a controlled restart. Enable the server and Deployment settings below. Approval expires after five minutes. The controller permits one attempt per 30 minutes and two per day. It verifies the exact marked Kubernetes generation and the updated, available replicas. A timeout does not cause a second Kubernetes write.

For scheduled recovery, enable both server settings, authorize automatic restart in the workload recovery policy and add the explicit automatic annotation. The worker requires persistent crash-loop evidence with readiness loss. A pause, maintenance window, changed policy, another action, unhealthy PostgreSQL, external controller or inadequate availability can hold execution. Recovery notifications and outbound-agent execution remain open.

| Setting | Value |
| --- | --- |
| Server rollout authorization | TRACEPULSE_ROLLOUT_ACTIONS_ENABLED=true |
| Server automatic recovery authorization | TRACEPULSE_AUTOMATIC_RECOVERY_ENABLED=true |
| Deployment restart annotation | tracepulse.io/allow-restart=true |
| Deployment automatic restart annotation | tracepulse.io/allow-automatic-restart=true |
| Database independence when applicable | tracepulse.io/database-independent=true |

The workload needs a readiness probe and a rolling-update strategy with maxUnavailable set to zero. Grant the direct client explicit permission to patch that Deployment. Declare database independence only when recovery does not depend on the database.

Read and update configuration at `GET/PUT /api/v1/recovery-policies/{workloadId}`. Evaluate with `POST /api/v1/recovery-evaluations` and poll the returned job. [Historical telemetry setup](testing-and-validation.md)
