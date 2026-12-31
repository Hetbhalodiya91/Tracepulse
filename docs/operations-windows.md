# TracePulse operating notes

## Workloads and monitoring

Workloads and incidents display 20 rows per page. Search and sorting use the full API response. Ordinary pod queries cover the current page. Filtering or sorting by restart count needs pod data for every candidate. Bulk operations include selections from other pages.

Overview shows a cluster switcher with last contact and unresolved incidents for workspaces with multiple clusters. Administrators can use Deployment logs for direct Kubernetes registrations. The explorer reads one selected pod at a time. It does not archive logs.

Set the Spring property tracepulse.metrics.history-limit to retain 1–3600 samples per workload. The default is 120. Memory use increases with the number of workloads and samples. The live buffer resets on restart. The latest sample per workload is also archived every 30 seconds. Cluster charts keep the latest 120 snapshots. Workload charts combine retained samples and live data. The comparison line uses recorded readings at or up to five seconds before the requested prior time. Gaps indicate missing readings.

## Policy windows

An administrator can save one window per server-managed policy under Scaling Policies. The browser converts local times to UTC. The window starts inclusively and ends exclusively. Changes take effect on evaluation. A temporary minimum keeps the policy mode, current bounds, stabilization, database checks and rate limits. Maintenance pauses automatic scaling. Manual actions, recovery and external Kubernetes controllers operate independently. Removing the window restores normal evaluation. Deleting the policy also deletes its window. Agent-managed policies do not support these windows.

## Helm deployment

The chart defaults to two web replicas with preferred distribution across hosts and a disruption budget. The agent runs once per registration. For active/standby operation set server.replicas to 2 and follow the [failover instructions](production.md#standby-and-recovery).

Scheduled PostgreSQL backups are off by default. Configure these values to enable them in a release with persistent storage.

```yaml
backup:
  enabled: true
  existingSecret: tracepulse-backup-db
  existingClaim: tracepulse-backups
  schedule: "15 2 * * *"
  retentionDays: 30
  monthlyRetentionDays: 365
```

To provision a new claim instead, omit existingClaim and set backup.storageSize (for example 20Gi) and optionally backup.storageClass. The chart keeps the provisioned claim on uninstall. Reuse it with existingClaim when reinstalling.

Build the backup image from deploy/backup and supply its digest as backup.image. Use a dedicated Kubernetes Secret with PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE and AGE_RECIPIENT (public age recipient only). Use a reader with access to all application tables and INSERT on storage_backups. Configure verified TLS and a dedicated claim writable by UID 70. Never mount the private age identity in the backup worker.

The job streams the custom PostgreSQL dump into age, retains the first completed dump each UTC month, and records completion in storage_backups. Copy archives and recovery credentials to separate protected locations. Test decryption and pg_restore regularly in isolation. Backup completion alone does not confirm recoverability.
