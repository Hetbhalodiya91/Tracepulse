# Root Cause Analysis

Select a workload and observation window, enter impact thresholds, and run an investigation. The rule catalog covers CPU saturation or throttling, OOM, pod scheduling and crash loops, PostgreSQL connection and lock pressure, database activity and I/O, rollout failures, and network or external dependency errors.

Rules require temporal overlap with application errors, slow requests or reduced readiness. A hypothesis includes its rule code, severity, evidence score, timestamped supporting and contradictory samples, and remediation. Missing samples are excluded. Related PostgreSQL incidents are selected from the existing incident store by cluster and time window. The incident's scope is cluster-wide. Confirm a workload-to-database binding before assigning a cause.

Investigations and evidence are persisted as analysis jobs for seven days. Existing PostgreSQL incidents retain their existing notification routes. Automatic investigation triggers, cross-workload dependency correlation and new notification routes for hypotheses are pending.

The API uses `POST /api/v1/investigations` and the common list, status and results endpoints. [Telemetry setup](testing-and-validation.md)
