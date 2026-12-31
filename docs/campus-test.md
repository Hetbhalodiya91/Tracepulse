# Campus Events and TracePulse test checklist

Open [Campus Events](http://127.0.0.1:18080/) and [TracePulse](http://127.0.0.1:5173/). Select **kind-campus-events → tracepulse-demo → campus-events**. The local TracePulse account, connection, policy and decision history are in memory until server shutdown. Campus registrations use separate PostgreSQL storage.

## Campus Events

| Test | What to do | Expected result |
|---|---|---|
| Catalog | Open the site and refresh during traffic. | Three workshops appear with dates and venues. [Catalog API](http://127.0.0.1:18080/api/events) returns HTTP 200 with IDs web, design and careers. |
| Workshop selection | Open a workshop, close the dialog and select another. | The form follows the selected workshop. Closing without submitting creates no registration. |
| Registration | Enter a name and a unique address such as student-0834@example.test. Confirm. | HTTP 201 and “Your registration is confirmed.” |
| Duplicate protection | Repeat the same event and email, changing email case. | HTTP 409 and “This email is already registered for the event.” |
| Multiple workshops | Use that address for another event. | HTTP 201 for the other workshop. |
| Validation | Try a blank name or malformed email. | The browser blocks submission or displays an error. Invalid fields sent directly to the API return 400. |
| API errors | POST to /api/registrations with a valid name and email and an unknown eventId. Then send malformed JSON or a non-JSON content type. | Expect 404, 400 and 415 respectively. Bodies over 4096 bytes with JSON content type return 413. |
| Health | Open [healthz](http://127.0.0.1:18080/healthz) and [readyz](http://127.0.0.1:18080/readyz). | HTTP 200 with alive and ready respectively. Readiness checks PostgreSQL. |
| Persistence | After a replica change, retry the first registration. | The duplicate still returns 409 because replicas share PostgreSQL. |

Use the browser Network panel to inspect HTTP status codes. Successful submissions save demo data. The load generator only reads the catalog.

## TracePulse dashboard

| Feature | What to do | Expected result |
|---|---|---|
| Sign-in and cluster | Sign in with the session account and select kind-campus-events. | Live Kubernetes connection shows CONNECTED. |
| Websites | Find the campus service and inspect routes. | Service and deployment details appear. Use host port 18080 even if Kubernetes displays NodePort 30080. |
| Overview | Check cluster and deployment totals. | Campus and monitoring workloads appear. Counts reflect the current cluster. |
| Workloads | Open campus-events and inspect pods, logs and replica counts. | Initially 3 desired and 3 ready. Earlier startup restarts may remain visible. Healthy pods can have empty logs. |
| Metrics | Watch CPU, memory, request rate and latency for two minutes. | Total catalog traffic averages about 8.33 requests/s. Scrape windows and manual requests cause variation. Missing telemetry may leave gaps. |
| Scaling Policies | Follow the exercise below. | Decision history shows current and desired replicas, evaluation time and action. Applied changes also produce scaling events. |
| Predictive Scaling | Choose a recent window, 15-minute horizon and measured per-pod capacity. | With enough history, see a forecast, error band and backtest. Sparse history or low confidence can prevent a proposal. |
| Scaling Time Machine | Replay a window containing ready and desired counts. Compare two CPU targets and export JSON. | A simulated decision timeline compares replica counts without changing Kubernetes. Missing history may block replay. |
| Self-Healing | Evaluate recent readiness and crash-loop evidence. | Healthy replicas should require no restart. Earlier failures can appear in history. Managed restarts require separate enablement and approval. |
| Deployment Intelligence | Inspect revisions and compare pre/post-release windows. | Shows release signals or insufficient baseline evidence. No rollback is required for this test. |
| Root Cause Analysis | Investigate the startup window around 08:30–08:33 IST on 19 December 2026. | Available evidence may show readiness failures or restarts. Missing historical samples can leave the cause inconclusive. |
| Service Topology | Select tracepulse-demo and inspect campus-events. | A Service selector links to the Deployment. Runtime dependency edges require tracing data. |
| Resource Optimization | Analyze a representative usage window and adjust headroom. | CPU and memory percentiles inform recommendations. Incomplete samples or health risks can block downsizing. |
| Incidents | Review active and resolved findings. Acknowledge a test incident if present. | Acknowledgement updates incident state. An empty list is valid. Database findings require database monitoring. |
| Alerts | Inspect delivery settings and history. | Delivery needs a configured destination and trigger. No external messages were enabled for this session. |
| Audit Logs | Filter for cluster and policy changes. | Look for the actor, action and time of recorded changes. |
| Docker & Linux | Check the host inventory. | Host monitoring requires a separate enrolled host agent. This direct Kubernetes connection alone does not populate it. |

## Scaling exercise

1. Start with **Monitor**, min 1, max 3, CPU 50%, scale-up 15 seconds, scale-down 120 seconds and two pod changes per minute. No request, memory or database target is configured. The first observed decision was STABILIZING with 3 current and 1 desired.
2. Choose **Recommend** and save. Under sustained low CPU, expect a recommendation toward 1 after stabilization. Actual replicas stay at 3. If CPU changes, check the latest desired count.
3. For a live test, choose **Automatic** and save. This changes the demo deployment. Wait through stabilization and the next evaluation. Under the same low CPU, expect a decrease toward 1. Check ready pods, scaling events and the catalog.
4. To test scale-up at the same traffic rate, set the per-pod request target to **3 requests/s** with max 3. Confirm live request metrics are available. At 8.33 requests/s, rounding 8.33 ÷ 3 up gives 3 replicas. Expect growth toward 3 after stabilization if no guard blocks it. At 3 already, no further increase is expected.
5. Select **Paused** and save. Verify policy-driven changes stop. For manual scaling, change 3 to 2 and back to 3 in Workloads, waiting for readiness each time. Leave monitoring services untouched.
6. Restore **Monitor**, clear the request target and keep the original settings. Verify 3 ready replicas and reload the website.

## Scaling Time Machine history

For a fresh Campus demo or a new TracePulse cluster registration, copy the live cluster UUID from the cluster API response. Run this helper from the TracePulse directory with that UUID.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File examples/sample-app/enable-campus-history.ps1 -ClusterId YOUR-CLUSTER-UUID
~~~

This updates the local kind-campus-events monitoring configuration. It allows the namespace metrics collector to list and watch Deployments, enables the Deployment collector and reloads Prometheus rules for the selected registration. Rerun it if the demo launcher replaces the monitoring configuration.

Each account can register the same cluster under a different UUID. The helper replaces the list of registrations receiving new Campus history. To keep a second authorized registration for the same deployment, include `-AdditionalClusterIds SECOND-CLUSTER-UUID` in the command. Verify the kubeconfig, context and Deployment UID match before including another registration. A new registration starts collecting history when its rules become active.

In [Prometheus](http://127.0.0.1:19097), check both `tracepulse:workload_desired_replicas` and `tracepulse:workload_ready_replicas` for the matching cluster UUID and campus-events workload. Choose **From** after both series begin and **Through** after at least one more sample. Use a 15-second resolution for a short test. Earlier gaps cannot be reconstructed from current replica counts.

## Deployment Intelligence

The comparison is centered on the current ReplicaSet creation time. A 30-minute window uses up to 30 minutes on each side of that time. Waiting today cannot restore missing data from yesterday's release. Scaling the replica count alone does not create a release.

1. Confirm that your registration has history and that the catalog is receiving steady traffic. Check that request rate, error ratio, latency and available replicas have values.
2. For a short demo, collect at least five complete one-minute samples under load before a planned rollout. Allow extra time for the two-minute rate calculation and scrape delays. A rolling restart exercises rollout behavior with the same application image.
3. Keep traffic steady for at least five complete one-minute samples after rollout. Select **Deployment Intelligence**, the Campus Events deployment, a 10-minute window and five minimum samples. Click **Assess release health**.
4. Compare the error ratio, p95 latency, CPU, memory and restarts. Each metric requires enough valid samples on both sides. Idle periods can leave latency and error ratio unavailable. A healthy baseline also needs a consecutive previous revision with sufficient availability and low error rates.
5. **Insufficient data** means the assessment lacks evidence. **Review other causes** can appear when traffic measurements are missing. Neither result alone supports a rollback.

## Load verification

The one-hour k6 run targets 30,000 catalog reads. From the TracePulse directory, inspect **tmp/campus-live/load.log** after completion for total requests, failed requests, checks and latency. Inspect **load.err** for warnings. To repeat after the current run ends, use PowerShell.

~~~powershell
k6 run --no-usage-report -e RATE=500 -e SECONDS=3600 .\tmp\campus-live\per-minute.js
~~~

This session script uses a one-minute time unit. The original Campus Event load.js uses seconds. Avoid overlapping runs because their rates add together.
