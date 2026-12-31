# Resource Optimization

Select a Deployment and history covering peak demand. The analyzer compares CPU and memory usage per ready pod with current requests per desired pod. It calculates P95 and P99, adds the selected safety headroom and checks the observed peak. Critical workloads use at least 35% headroom. Downsizing is held when availability or guard telemetry is incomplete, pods are pending, throttling is observed for CPU or OOM history is present for memory.

Self-hosted cost estimates are optional. Enter average server watts and electricity tariff, hardware price and depreciation term, or recurring per-server operating cost. Avoidable electricity and operating cost appear only with an explicit server-retirement assumption. These are estimated monthly costs. Pod-hours and capacity comparisons for a replica policy are available in Scaling Time Machine.

The dashboard exports each workload report as JSON. A direct Kubernetes cluster can also display node allocatable CPU and memory, pod request totals, unassigned pods and possible CPU/memory fragmentation. The resource-fit check excludes scheduler constraints beyond the inventory it reports. Consolidation recommendations and rollout of resource changes remain manual.

Use `POST /api/v1/optimization/recommendations` to queue an analysis or `GET` to list prior runs. [Historical telemetry setup](testing-and-validation.md)
