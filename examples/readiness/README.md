# TracePulse live readiness lab

Run on an isolated machine or use two dedicated kind clusters. These scripts deliberately introduce a release regression, a crash loop and a PostgreSQL slow query. Mutation scripts target only the dedicated context, workload and local API.

1. Create kind clusters named tracepulse-readiness and tracepulse-readiness-secondary using separate kubeconfig files. Build TracePulse with Maven and the dashboard with npm.
2. Start the primary workloads with start-workloads.ps1. Launch a control plane on loopback port 18088 with a disposable PostgreSQL instance, and point both Prometheus settings at loopback port 19091. Enable direct registrations and the specific rollout, recovery and forecasting opt-ins being tested.
3. Run verify.mjs in register mode with the primary kubeconfig and a local state file. Use its cluster UUID for start-monitoring.ps1, then forward the isolated Prometheus Service to port 19091. Keep the local state file private because it contains generated credentials.
4. Run the analytics mode after measured traffic and replica observations accumulate. Run restart, auto-recovery and release-drill for the action workflows. Apply recovery-workload.yaml to the primary cluster before auto-recovery. The predictive test needs enough historical observations to backtest a 15-minute horizon. A real telemetry pause prevents actuation until fresh samples return.
5. Apply the sample Kubernetes resources to the secondary cluster. Use prepare-agent to create a namespace-scoped credential and enroll the cluster, run the agent with the local control-plane URL, and forward the secondary Prometheus instance to port 19092. The agent-policy and agent-guard modes exercise reactive scaling with measured CPU. The database guard test uses the isolated telemetry_test PostgreSQL container and a loopback Mailpit inbox.
6. Build the package images, load them into the secondary cluster and run install-package.ps1 to exercise Helm with persistent PostgreSQL metadata and HTTP probes.

The workload fixture counts actual requests, measures duration and emits paired OTLP spans for real service calls. The traffic generator controls request arrival rate. The lab captures workload counters and traces from running services.
