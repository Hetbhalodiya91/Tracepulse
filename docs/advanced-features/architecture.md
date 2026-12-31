# Intelligence architecture

```mermaid
flowchart LR
    UI[TracePulse dashboard] --> API[Authenticated v1 API]
    API --> Inventory[Organization-scoped inventory]
    API --> Jobs[(PostgreSQL analysis jobs)]
    Jobs --> Worker[Analysis worker]
    Worker --> Prometheus[Operator-configured Prometheus]
    Worker --> Engine[Shared scaling engine for replay]
    Worker --> Jobs
    Policy[Existing scaling policy] --> Direct[Direct and simulated scheduler]
    Policy --> Agent[Outbound agent operator]
    Direct --> Scale[Kubernetes scale subresource]
    Agent --> Scale
```

The analysis worker reads telemetry and inventory. Analysis results are independent of Kubernetes writes. The historical metric namespace uses `cluster="<TracePulse cluster UUID>"` so identically named registrations cannot see one another's data. Operators must assign that label at a trusted collection boundary.

Restart and rollback execution require a durable action state, an append-only transition history and the same writer coordination as scaling. The direct connection's cluster lock covers server replicas only. Outbound execution, if enabled, has to acquire and verify ownership in the agent that reconciles the workload. Missing controller, compatibility or recovery evidence must hold execution.
