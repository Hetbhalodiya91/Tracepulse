# TracePulse local validation

Tests on 22 December 2026 used a Windows host and the local Campus Events kind cluster. Treat timings as single runs on that host.

## Collection and display

The server profile sampled the collection and Prometheus query paths during a 30-second run. Fresh cached queries now bypass the map update lock. Chart sampling starts above 600 points and keeps extrema and missing-data boundaries. Replica charts and CSV downloads retain the original points. Neither change increases the frequency of upstream scrapes.

The simulated cluster provides replica counts only. Choose the Kubernetes cluster for live resource readings. Database activity appears under Incidents for the cluster registered with the monitor. Deadlocks and cache hits cover the period since PostgreSQL statistics reset. Resource signals with explicit scrape timestamps over 60 seconds old or more than five seconds ahead are excluded from reactive scaling.

## Repeatable checks

* Run Maven package with a disposable PostgreSQL database named `incident_qa`, user `postgres`, and `shared_preload_libraries=pg_stat_statements`. Set `TP_INCIDENT_TEST_PORT` and `TP_INCIDENT_TEST_PASSWORD` for that process only. These tests create lock contention and reset statistics. Never use a shared database.
* After packaging, run `python deploy/verify-production.py` with Docker and the project JDK. The isolated run completed 600 reads at 220.9 requests/s with 16 workers and 130.8 ms p95. Standby takeover took 19.5 seconds. Session continuity, backup restoration and stale administrator token rejection passed.
* In the Campus project run `k6 run --quiet -e TARGET=all -e RATE=10 -e SECONDS=30 load.js`. The gateway fanned out to four services. All 301 requests and all database count checks passed with zero dropped iterations. Median latency was 9.8 ms and p95 was 32.62 ms. This measures the Campus endpoint, not dashboard rendering.
* With the local launcher supervising the demo, interrupt only its Prometheus port-forward and measure time until the replacement answers the readiness probe. Recovery took 8.18 seconds before the change and 0.99 seconds afterward. This measures tunnel readiness. The next metric also depends on collection and scrape cadence.

## Deployment boundaries

The production Helm overlay requires a separate Kubernetes host per server replica. Ensure sufficient schedulable hosts before upgrading. A single-node demo uses the default values. Supply site-specific image digests, Secret names, TLS, database connectivity and storage before deployment. The local takeover test uses separate JVMs on one machine and does not test loss of a physical host.

## Follow-up checks on 22 December 2026

### Live Campus metrics

Overview updates the CPU card and charts together at most every 250 ms during continuous streaming. Browsers that report long tasks can temporarily slow this to 500 ms for three seconds after a stall. Expand Metric sources to check the current interval. Resource lists refresh values every 500 ms and rank workloads every two seconds. The workload inspector, selected topology deployment and scaling editor use live samples after loading history. Panels in the same tab share one stream per session and cluster.

The dashboard requests incremental updates after a full snapshot. When readings are unchanged, the stream sends a heartbeat every two seconds. A heartbeat confirms connectivity and does not guarantee a new source reading. The collector caches workload inventory for 500 ms. Large streams can use a Web Worker for decoding and aggregation. These intervals are scheduling limits, not measured end-to-end latency.

The CPU card, sparkline and comparison lines use the mean of available readings over the preceding five seconds. A missing CPU reading clears that average until data resumes. The card also shows the latest unsmoothed reading. The warning banner checks individual workloads for peaks across the last five seconds, including readings between refreshes. Scaling uses the backend samples and each policy's stabilization settings independently of the chart.

The local monitor enables the fast path for `kind-campus-events` using `TRACEPULSE_FAST_METRICS_CLUSTER`. Campus exposes cgroup v2 CPU time and working set at /metrics. Prometheus scrapes ready application pods every 250 ms. The local TracePulse collector checks Prometheus every 125 ms with a 90 ms query cache. That allows two opportunities per scrape to pick up a change. It increases local query volume and does not double the source sampling rate. CPU uses a rolling two-second rate divided by requested cores, so usage above 100% is possible. Request rate and latency use the same two-second window. These shorter windows also affect scaling signals. Memory uses current usage less inactive file cache. The normal Kubernetes recording rules remain the fallback when container data is missing.

To run the live collector test, first request /api/services on the demo gateway to initialize the request counters. Set `TP_CHECK_CAMPUS=true` and `TRACEPULSE_FAST_METRICS_CLUSTER=kind-campus-events` in the Maven test process with the demo Prometheus forward on port 19097. The test compares the source timestamps for all five services across two collections.

* The first 100 requests/s run overwhelmed the 250m CPU gateway and was stopped when readiness failed. The demo now allows 1500m CPU at the gateway and 750m per downstream service. The sampled trace rate is 2%. With these combined changes, the repeat run completed 12,000 gateway requests in 120 seconds, with no failures or dropped iterations. The p95 was 16.13 ms and p99 was 48.62 ms. This test does not isolate the effect of each change.
* From CampusEventRegistration, use `kubernetes/enable-demo-tracing.ps1 -Image <loaded-image>` after loading the current Campus image into kind. Run `kubernetes/verify-demo-tracing.ps1` to generate a sampled request and query Jaeger v3 by trace ID. The live check found all five applications and four SQL spans. The gateway summary route does not query its own database.
* After the local collector changed to a 250 ms polling interval and 500 ms query cache, `kubernetes/verify-endurance.ps1 -Rate 75 -WindowSeconds 30 -Windows 3` passed 6,752 requests. The script defaults to twelve five-minute windows. The short run does not establish hour-long stability.
* A disposable two-node kind cluster ran the packaged server on both nodes against a separate PostgreSQL pod. After stopping the worker hosting the active server, the remaining node became the sole ready Service endpoint. The initial check timed out on stale container status. The EndpointSlice check and Service readiness request passed. No precise takeover time was obtained. Both nodes shared a single Docker host.
