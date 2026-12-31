# TracePulse QA report

Run date **12 December 2026 (IST)**. Source revision `77f7a7c`.

## Environment and setup

| Component | Tested version or configuration |
| --- | --- |
| Build host | Windows 11 x64, Oracle JDK 21.0.8, Maven 3.9.11, Node.js 22.14.0, npm 11.11.0 |
| Application | Spring Boot 3.4.4 server and agent JARs, Vite 6.4.6 dashboard, Chrome 159 headless with an isolated profile |
| Kubernetes | kind 0.33.0 with Kubernetes v1.37.0 on Docker Desktop 29.1.2, separate QA kubeconfig |
| Workload | Repository sample `tracepulse-demo/ecommerce-api`, NGINX 1.27 Alpine, two desired and ready replicas at baseline |
| Services | PostgreSQL 16.15 for metadata and agent database monitoring, Prometheus v3.2.1 for the workload sample, Mailpit for SMTP |

The audit used loopback-bound services, a dedicated kind cluster, a fresh PostgreSQL database, and a temporary test account. The host agent connected using the QA kubeconfig. Kubernetes RBAC manifests were applied. The host-agent run used the kind kubeconfig's permissions, so the Helm service account's permissions were outside its coverage.

Prometheus evaluated a recording rule once per second with the following input. Both modes read the same series through the agent's normal Prometheus client. Kubernetes ran the real sample Deployment and applied its replica changes independently of the metric fixture.

```yaml
groups:
- name: tracepulse-qa
  rules:
  - record: tracepulse:workload_cpu_percent
    expr: vector(90)
    labels:
      cluster: tracepulse-qa-77f7a7c
      namespace: tracepulse-demo
      workload: ecommerce-api
```

## Execution method

1. Build the repository, start the local services, apply the CRD and RBAC, and wait for the sample Deployment to be ready.
2. Register the workspace in the dashboard, enroll the outbound agent, and verify its Lease, heartbeat, and CPU sample.
3. Configure **Recommend**, preview and save the policy, and verify the control-plane decision history, custom resource status, scaling events, and Kubernetes replica counts.
4. Change only the operating mode to **Automatic**. Verify the preview, save, and verify the agent decision, Kubernetes Deployment, and scaling event.
5. Check invalid policy inputs, authentication, alternate cluster behavior, and service connectivity.

The policy used a **70% CPU target**, **2–3 replicas**, **0-second** stabilization windows in both directions, and a **2-pod-per-minute** change limit. Traffic and memory targets were unset. The connections-per-pod setting was zero. The common starting value of two replicas and 90% CPU produced a per-metric target of `ceil(2 × 90 / 70) = 3`.

## Observed mode results

| Check | Recommended Mode | Automatic Agent Mode |
| --- | --- | --- |
| Status | **PASS** | **PASS** |
| Saved configuration | Browser saved `RECOMMEND` with HTTP 200. The operator observed custom-resource generation 1. | Browser saved `AUTOMATIC` with HTTP 200. The operator observed generation 2. |
| Preview and agent decision | Preview returned `RECOMMEND` for 2 → 3. The operator reported `RECOMMEND` for the same target. | Preview returned `SCALE` for 2 → 3. The operator applied 2 → 3 and retained it as `lastAppliedDecision`. A later evaluation returned `HOLD` at the configured maximum of three. |
| Kubernetes Deployment | **2 desired, 2 ready, 2 available** | **3 desired, 3 ready, 3 available** |
| Scaling history | Zero scaling events | One 2 → 3 `AUTOMATIC` event with reason `TracePulse agent` |
| Save acknowledgement to agent decision timestamp | **12.89 s** | **12.36 s** |
| Save acknowledgement to first observed control-plane history | **28.02 s** | **27.82 s** |
| Execution errors | None in the successful run | None in the successful run |

Timing starts when Chrome received the policy save response. The agent timestamp comes from `GET /api/v1/scaling-policies/{workloadId}/decisions`. The history measurement stops when the QA client first receives the matching decision from that endpoint, polled at roughly 400 ms intervals. The outbound agent's sync interval stayed at 15 seconds. The observation includes sync scheduling and polling. Kubernetes was already at three ready replicas when checked after the Automatic decision arrived, about 28.53 s after acknowledgement.

The server and agent both returned HTTP 200 with actuator health `UP`. The dashboard returned HTTP 200. PostgreSQL applied Flyway migrations 1–4, Prometheus returned the expected labeled value, and Kubernetes reported an acquired `tracepulse-scaler` Lease. The dashboard ran with zero uncaught browser exceptions during the captured workflow.

[Runtime terminal evidence and app output](evidence/runtime.txt)

## Additional workflow checks

| Check | Observed result |
| --- | --- |
| Workspace registration and agent enrollment | Browser registration and cluster registration succeeded. The workspace included the seeded simulator. The cluster-scoped token enrolled the agent and the control plane reported `CONNECTED`. |
| Invalid policy bounds | `minReplicas=4` and `maxReplicas=3` returned HTTP 400. |
| Missing metric targets | Preview with all targets unset returned HTTP 400 with `Configure at least one metric target`. |
| Fractional replica count | `maxReplicas=3.5` returned HTTP 400. |
| Unauthenticated policy list | Returned HTTP 401. |
| Manual scaling on the outbound cluster | Returned HTTP 409 with instructions to use an agent-managed scaling policy. |
| Simulator metric handling | Preview returned `METRICS_UNAVAILABLE` and held the simulated Deployment at its current replica count. |
| Agent PostgreSQL health | Reported `HEALTHY`, 82 usable connections, 10 connected clients, and no findings. Exporter-backed rules DB-004, DB-009, and DB-010 were unavailable in the test Prometheus configuration. |
| SMTP | The test endpoint returned HTTP 200 and Mailpit received the TracePulse test message. |

## Screenshot evidence

Seven 1440 × 850 PNGs show the running dashboard in an isolated Chrome profile.

| Stage | Evidence |
| --- | --- |
| Dashboard startup | [Sign-in page](screenshots/recommended-mode/01-dashboard-startup.png) |
| Recommend configuration | [Policy fields and 2 → 3 preview](screenshots/recommended-mode/02-recommend-configuration.png) |
| Recommend result | [Recorded recommendation](screenshots/recommended-mode/03-recommend-decision-history.png) |
| Automatic configuration | [2 → 3 preview before saving](screenshots/automatic-agent-mode/01-automatic-preview.png) |
| Automatic decision | [Applied decision and subsequent hold](screenshots/automatic-agent-mode/02-applied-decision-history.png) |
| Automatic rollout | [Three desired and ready replicas](screenshots/automatic-agent-mode/03-deployment-three-ready.png) |
| Automatic history | [Scaling event attributed to the agent](screenshots/automatic-agent-mode/04-scaling-event.png) |

## Automated testing

| Suite | Result | Coverage |
| --- | ---: | --- |
| Fabric8 Kubernetes adapter | 3 passed | Version response compatibility, discovery, scale subresource, and HPA targeting |
| Simulated Kubernetes adapter | 2 passed | Discovery, scaling, and rejection of an unknown deployment |
| Scaling engine | 2 passed | Missing samples, metric formulas, stabilization, rate limit, and connection budget |
| Workload metrics collector | 1 passed | Scoped Prometheus vectors and handling of missing values |
| Spring Boot / MockMvc integration | 3 passed | Registration, discovery, manual scaling and audit, database budget, and outbound enrollment and report scoping |
| Frontend | Build passed | TypeScript project compilation and Vite production bundle |
| Deployment configuration | Passed | Docker Compose configuration and Helm lint using placeholder Secret names |
| Sample workload k6 scenario | Passed | 10 virtual users for 30 seconds, 1,894 HTTP 200 checks, zero failures, 17.01 ms client-observed p95 through the port forward |

The Java reactor completed in **40.303 s** with **11 passed, zero failures, zero errors, and zero skipped**. Vite emitted a **781.11 kB** JavaScript bundle (**227.15 kB** gzip) and reported **11.29 s** for bundling. The frontend repository defines build scripts and has no automated test script. The k6 run exercised the workload's HTTP endpoint. Policy decisions used the recording-rule fixture described above.

- [Build and test output excerpts](evidence/build-and-tests.txt)
- [k6 terminal output](evidence/k6-sample-workload.txt)

## Findings and follow-up

| Finding | Effect and disposition |
| --- | --- |
| Windows sandbox denied access to dependency paths during the initial Maven and Vite attempts. | Running the build commands with access to the installed local tools and caches succeeded. Git ownership checks used a per-command workspace exception. |
| `kind load docker-image` failed for the NGINX image with a missing digest during the containerd import. | Applying the sample manifest let the kind node pull the pinned image and the Deployment rolled out. |
| The first QA harness expected HTTP 201 when the cluster registration endpoint returns HTTP 200. | The assertion was corrected to match the implementation. |
| An earlier browser pass timed out waiting for the policy editor after selecting the enrolled cluster without refreshing the inventory. | The successful pass registered the cluster from the dashboard and explicitly selected **Refresh Discovery** after the agent's first report. |
| The live preview still showed `SCALE` at 2 → 3 when Recent decisions already showed `APPLIED` and `HOLD`. | The preview and decision lists poll separately. The captured history, scaling event, and Kubernetes status confirmed the applied change and the final 3/3 replica count. |
| Flyway warned that H2 2.3.232 exceeds its tested range for this version. | The H2 integration tests and all four migrations passed. The end-to-end run used PostgreSQL. |
| Vite warned that the compiled JavaScript chunk exceeded 500 kB. | The build and tested browser flows ran. Bundle size remains a performance concern to measure separately. |
| The build warned about a Fabric8 `Config.fromKubeconfig` overload marked for removal. Agent startup warned about the `v1alpha1` resource and the reconciler configuration lookup. | The operator acquired its Lease, recorded decisions, and scaled the Deployment. The compile and API version warnings remain compatibility items. |

Audit scope covered a single kind cluster and its sample Deployment. Production HTTPS ingress, a full Helm install, multi-cluster operation, dashboard behavior during an outage, and external Slack or generic webhook delivery were outside this run. The audit used a fixed input, so the timing results characterize this run's sync and reconciliation schedule. The [earlier requirements comparison](requirements-status.md) summarizes a separate validation and the remaining product gaps.

### Follow-up on local session recovery

A browser session saved before the in-memory H2 database restarted could still authenticate after restart. When that session tried to register a cluster, the server attempted to reference an organization missing from the new database and returned HTTP 500. A direct Kubernetes CLI check confirmed that the intended cluster was reachable and `tracepulse-demo/ecommerce-api` was 3/3 ready.

The authentication filter now checks the saved session's organization membership. A missing membership returns HTTP 401 on protected requests, which triggers the dashboard's existing sign-in recovery. The follow-up Maven run passed all 12 tests, including the new regression test. A live retest confirmed HTTP 401 for the previous run's session and HTTP 200 for a fresh account registering `kind-tracepulse-local`. TracePulse discovered 18 deployments, including `ecommerce-api` at 3/3 ready.
