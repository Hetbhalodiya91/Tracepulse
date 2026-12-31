# Private Kubernetes deployment

## Prepare the control plane

Set `TRACEPULSE_CORS_ORIGINS` to the exact HTTPS dashboard origin when TLS terminates before the server, for example `https://dashboard.example.org`. Production allows no cross-origin browser access by default. Set HSTS at the HTTPS ingress. Keep the API private and strip untrusted forwarding headers there.

Login and registration share an NGINX limit of 30 requests per minute per peer with a burst of 10. Each API replica also caps these requests at 60 per minute per peer. Operators behind the same proxy can share a quota. Apply client-specific limits at the ingress. Sessions expire after one hour by default. The browser stores the signed credential in a Secure, HttpOnly, SameSite=Strict session cookie. Only non-secret session metadata is held in tab storage. Signing in again in the same browser replaces its cookie. Other tabs with an older session ID must sign in again. The local and dev profiles allow HTTP for loopback testing only.

## Account security

- Generate a separate 32-byte random encryption key (for example, `openssl rand -base64 32`) and store it as `TRACEPULSE_MFA_KEY` in the server Secret. Back it up separately from PostgreSQL, share it across replicas and retain it during upgrades. Changing or losing it prevents authentication with existing authenticator codes. Persistent installations without a key cannot enroll authenticators. The in-memory local database uses an ephemeral key.
- Open **Security** to pair an authenticator using the setup key. Store the single-use recovery code privately before confirming. Wait for a new six-digit code after confirmation. Using the recovery code with the password resets the authenticator and ends existing sessions. Set up a new authenticator immediately afterward.
- Administrators can add accounts with a new email address. Deliver the initial password through a secure channel and have the member change it under **Security**. Viewers have read access to monitoring data. Operators can also acknowledge incidents, preview policies and scale deployments. Administrators manage membership, integrations, pod logs, automation and audit logs.
- The V14 migration introduces server-side sessions. Earlier credentials require a new login. Browser logout revokes the active session. API integrations can send their bearer credential to `POST /api/v1/auth/logout`. Role changes revoke the affected member's sessions. Active metrics streams are rechecked every five seconds. After restoring a database backup, rotate the JWT signing key before reconnecting users.
- For HTTPS with cert-manager, enable `web.ingress.enabled`, set `web.ingress.host`, `web.ingress.className`, `web.ingress.tlsSecret` and `web.ingress.clusterIssuer` to your installed ingress and ClusterIssuer. Without a ClusterIssuer, supply an existing TLS Secret. Verify certificate renewal and redirection at your ingress before public access.

## Deployment steps

1. Run `mvn -B verify`, `npm --prefix tracepulse-web ci` and `npm --prefix tracepulse-web run build`. Run `python deploy/verify-production.py` with Docker and Java 21 available. This creates a temporary PostgreSQL 16 container on loopback, checks the packaged API, enrolls a host, verifies a live readiness report and restores the test inventory from backup. The test uses the packaged agent when available and falls back to the Python source for backend-only builds. Check for `using tracepulse-host.pyz` in release verification output.
2. Build the three Docker targets described in the README. Push versioned images to your registry and set the Helm image values to the published digests. Review CPU and memory settings against measured load.
3. Provision persistent PostgreSQL and a dedicated database owner with permission to run Flyway migrations in that database. Set `TRACEPULSE_DB_URL`, `TRACEPULSE_DB_USER` and `TRACEPULSE_DB_PASSWORD` in the Secret selected by `server.existingSecret`. Configure certificate verification for remote database connections.
4. Generate a private `TRACEPULSE_JWT_SECRET` using `openssl rand -hex 32`. Generate a separate `TRACEPULSE_REGISTRATION_CODE` the same way. Store both in the server Secret. Keep them out of Helm values, source control and command history. Changing the signing key invalidates all existing sessions.
5. Leave Spring profiles unset. The dev and local profiles allow open registration and direct Kubernetes access, and generate a new signing key on each restart unless one is supplied. Never use the test profile for deployment.
6. Install the chart with `agent.enabled=false` for a centralized control plane. Expose only the dashboard through your HTTPS ingress, restrict ingress to trusted operators, and rate-limit login and registration. Keep the server Service private. Check the liveness and readiness probes. API documentation and metrics require authentication.
7. Create the initial account using the registration code. Each registration creates a separate administrator workspace with simulated workloads. Remove the code from the Secret and restart the server Deployment. Verify that `GET /api/v1/auth/options` reports registration disabled and that the original account can sign in. The code is reusable until removed.

## Production Helm profile

Use deploy/helm/production.yaml as the first values override for a centralized API with a standby, two web pods, TLS ingress and scheduled backups. Supply site-specific values in a second file. Build the encrypted backup image with `docker build -t tracepulse-backup:local deploy/backup`. Set server.image, backup.image and web.image to published image digests, server.existingSecret and backup.existingSecret to Secret names, and web.ingress.host and web.ingress.tlsSecret to the dashboard hostname and certificate Secret. Choose the storage class and capacity for the backup volume. To use an existing claim clear backup.storageSize and set backup.existingClaim.

Preview the release before installation.

```sh
helm template tracepulse deploy/helm/tracepulse -f deploy/helm/production.yaml -f site.yaml
```

See [standby and recovery](#standby-and-recovery) for rollout and readiness behavior.

## Connect a workload

Register an outbound agent, issue its token and place the token, cluster ID and HTTPS server URL in the agent Secret. Install the CRD and deploy the chart in the target namespace with `server.enabled=false`, `web.enabled=false` and `agent.existingSecret` set. Check the last report, replica counts, metrics and database capacity before enabling scaling.

Start in Recommend mode. Simulate a traffic spike, missing metrics and a database incident on a staging workload. Verify that low demand cannot reduce capacity while replicas are unready. Confirm alerts reach their destination. Test an agent disconnect and reconnect. An outbound operator can continue enforcing its last synchronized policies during an outage.

Restart, rollback and predictive execution currently require direct Kubernetes access. Keep them disabled on a shared server. Direct registration permits users to select server-side Kubernetes credentials or an agent URL. Disabling new direct registrations does not revoke existing connections. Audit those connections separately.

## Recovery rehearsal

Before upgrades, take a PostgreSQL backup and record the current image digests, chart values and Secret versions. Keep encrypted backups outside the cluster. Test restoration to a separate database with `pg_restore --exit-on-error`. Verify organization membership, policies and action history before reconnecting agents. Isolate the restored control plane from live clusters until the old instance is stopped. Check for outstanding approvals, cached policies and active rollouts before resuming automation.

Validate ingress certificates, database failover, backup retention and recovery time in the intended environment before routing production traffic.

## Standby and recovery

Set server.replicas to 2 for active/standby operation. Both pods must connect directly to the same writable PostgreSQL database with the same credentials, JWT secret and MFA key. Use TRACEPULSE_DB_URL, TRACEPULSE_DB_USER and TRACEPULSE_DB_PASSWORD. Session pooling is required. Transaction pooling and multi-primary databases are unsupported. Do not run another standalone instance against the same database. The chart automatically enables TRACEPULSE_HA_ENABLED for multiple replicas.

Only the holder of a PostgreSQL session advisory lock starts Spring, background jobs and API traffic. Standby liveness returns 200 and readiness returns 503. Expect one ready server endpoint and one unready standby. Do not use Helm --wait or --atomic for this mode because a standby intentionally remains unready. Verify both liveness probes and exactly one ready endpoint. Server and agent upgrades use Recreate, so schedule a maintenance window. Separate hosts and a highly available database are required for host fault tolerance.

On termination the standby polls every two seconds and starts the application after the lock is released. Recovery includes database failure detection, application startup and Service routing. History held in memory starts empty. The active process halts if its leadership connection fails. This is crash recovery, not fencing for network partitions. Reconcile any in-flight scaling or deployment changes after failover. Never assume exactly-once external delivery.

The dashboard serves /status without login. Its /status/ready check exposes only control-plane availability under the default health configuration. Keep actuator details hidden. This page is unavailable when the web tier itself is down. Use independent monitoring for that failure.

## Release checks

After building the server and dashboard, run python deploy/verify-production.py for isolated database restore, authenticated read load and process takeover. TP_LOAD_REQUESTS and TP_LOAD_WORKERS default to 600 and 16. Run python deploy/verify-images.py to build all three Docker targets and test the NGINX dashboard and Java API with temporary PostgreSQL. These checks use disposable resources. Review the [backup storage and schedule](operations-windows.md#helm-deployment) before enabling the job.
## Verify routing after deployment or failover

Use the production values overlay with immutable image digests and distinct application and backup Secrets. Check the server route with the following read-only command, substituting your deployment values. The caller needs EndpointSlice list and Service proxy access.

```powershell
./deploy/verify-leader.ps1 -Kubeconfig $config -Context $context -Namespace $namespace -Release $release
```

After a controlled failover drill, add `-ExpectedNode $standbyNode`. The command waits for one routable server and a successful readiness response. It does not trigger a failover.
