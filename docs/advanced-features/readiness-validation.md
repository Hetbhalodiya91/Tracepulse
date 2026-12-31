# TracePulse live readiness validation

Validation used dedicated kind clusters, PostgreSQL 16 containers and loopback endpoints. The existing development dashboard and other clusters were outside the test mutation scope. The test clients used generated credentials. The primary cluster ran two instrumented HTTP services and an OpenTelemetry Collector. Prometheus scrapes workload HTTP counters and histograms, Kubernetes state and kubelet cAdvisor data. The secondary agent used a namespace-scoped service account and an enrolled cluster token.

| Check | Observed result |
| --- | --- |
| Container runtime and cluster isolation | Docker Desktop and two Kubernetes v1.37 kind clusters started successfully. |
| Runtime dependency discovery | TracePulse showed a configured topology and an observed checkout-to-inventory edge from paired real OTLP spans. One measured sample reported 1.65 traced requests per second with p95 latency about 19 ms. |
| Scaling Time Machine | A replay with real Prometheus telemetry processed 16 usable samples. It modeled two scale-ups, one scale-down and a peak of three replicas. |
| Workload and cluster optimization | Measured CPU and memory produced workload recommendations. The live capacity API listed the Kubernetes node's allocatable resources, actual pod requests and assigned pod counts. |
| Predictive execution | The direct reconciler applied a measured forecast input from two to three replicas. The CPU-only calculation called for one replica. The scaling event recorded forecast input. |
| Controlled restart | A direct request and approval rolled the inventory Deployment. Kubernetes reported two updated and available replicas for the marked generation. A concurrent request and a retry during cooldown were held. |
| Automatic recovery | A per-pod failure marker caused repeated real process exits and readiness loss. The scheduled recovery worker used persistent readiness loss and intermittent crash-backoff evidence, applied the authorized restart and verified two available replicas. |
| Approved rollback | A deliberately slower, error-producing checkout release generated measured HTTP errors. TracePulse selected revision 1, the administrator approved it, and the executor restored the healthy template. The action finished with two available replicas and healthy HTTP samples. |
| Secondary cluster reactive scaling | The namespace leader applied a workload decision from two to three replicas under recorded CPU load, using the enrolled outbound agent. |
| Agent network interruption | An explicit loopback proxy interruption blocked agent sync. The secondary operator used its cached policy to restore three ready replicas and sent a fresh heartbeat after the connection recovered. |
| PostgreSQL guard and alert | A real slow query in the isolated workload database produced DB-002 and blocked scale-up at two replicas. The secondary agent scaled to three after recovery. Mailpit received the database incident email. |
| Packaged Helm install | The server and web images ran in Kubernetes alongside PostgreSQL with a bound persistent volume. After re-importing single-platform images and retrying Helm, HTTP readiness passed and the NGINX proxy handled registration and authenticated inventory reads. |
| Browser and backend tests | The intelligence Playwright flow and Maven verification passed. A separate browser check displayed actual node capacity and the observed OpenTelemetry edge through the live dashboard. The 32 Java tests cover tenant isolation, capacity guards, scheduled forecast authorization, intermittent backoff and forecast continuity after collection gaps. The primary metadata database applied Flyway migrations through V10. |

The host clock paused or jumped during several runs. Prometheus showed actual collection gaps and the Java operator lost leadership during a long host interruption. One rollback client exceeded its polling window. The persisted action and Kubernetes rollout were verified after the control plane restarted. The lab waits for measured coverage and retains action state across restarts.

This run used generated traffic with real requests, spans, counters, PostgreSQL queries and Kubernetes API writes. Validation still needs the intended production network, managed database, ingress and cluster topology. Forecast, restart and rollback execution currently require direct Kubernetes registrations.

For setup and supported modes, use the [live readiness lab](../../examples/readiness/README.md). Resource version checks and rollout verification follow the Kubernetes API and Deployment contracts. [Kubernetes API concepts](https://kubernetes.io/docs/reference/using-api/api-concepts/) [Kubernetes Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)
