# TracePulse requirements comparison

This comparison uses the product choices and stable-release scope on pages 17–41 of the requirements PDF. The earlier pages discuss alternatives. Predictive ML, automatic SQL optimization, physical server provisioning, database autoscaling, NoSQL, and vertical pod autoscaling are outside the first release.

| Requirement | Implementation and local verification |
| --- | --- |
| Spring Boot and React dashboard with JWT authentication | The dashboard, API, PostgreSQL metadata store, and Flyway migrations run locally. The dashboard API authenticated a demo account and connected to a live kind cluster. |
| Kubernetes discovery and manual scaling | The dashboard API discovered `ecommerce-api` on Kubernetes v1.37 and changed its replicas from 2 to 3 and back to 2. |
| Rule-based autoscaling and custom controller | The agent supports Monitor, Recommend, Automatic, and Paused policies. A live Prometheus sample produced a recommendation, and the agent applied the scale-up through the Kubernetes scale subresource after the database recovered. The local operator acquired its namespace Lease. |
| Real-time observability and decision history | The dashboard displays workload samples over SSE and stores scaling decisions and actions. Live CPU and memory were verified in kind. Request rate and p95 latency charts rely on application instrumentation. The Nginx sample supplies CPU and memory only. |
| PostgreSQL monitoring and scale-up protection | The dashboard exposes the latest available connection budget and incidents. A live slow-query incident blocked a scale-up at 2 replicas. The controller raised the workload to 3 replicas after recovery, and Mailpit received the alert. |
| Notifications | SMTP delivery was verified through Mailpit. Configuration supports Slack and generic HTTPS webhooks scoped to a cluster, with delivery tracking and independent retries. Delivery to external destinations remains unverified. |
| Standalone and centralized deployment | Docker images and a Helm chart cover the server, dashboard, and agent. The outbound agent uses a cluster-scoped token and stores its last synchronized policies as Kubernetes resources. The kind operator continued to evaluate its stored policy during a control-plane shutdown. The integration suite verifies token isolation across registrations. |
| Load testing | The included k6 scenario sent 1,861 requests to the local sample with no failed checks. This was a sample-workload test with 10 virtual users for 30 seconds. |

## Remaining stable-release gaps

- Independent live clusters, production HTTPS ingress, and the complete installation and recovery cycle still need validation in the deployment environment.
- Each agent monitors one configured PostgreSQL connection. The proposed database-target registration API, workload-to-database bindings, and full CPU, disk, application pool, replication, and dependency correlation rules are still incomplete.
- Pending-pod capacity diagnostics, capacity-limit alerts, OIDC, and a full production security and backup/restore exercise remain open.
