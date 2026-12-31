# TracePulse storage and recovery

## Windows workstation

The migrated installation uses PostgreSQL 16 on loopback port 15433, container tp-storage-postgres, volume tp-storage-pg16. Start Docker Desktop before the Windows launcher. A marker at %LOCALAPPDATA%\TracePulse\storage\primary.ready selects this database. Explicit TRACEPULSE_DB_URL settings take priority. Without the marker the launcher expects a configured PostgreSQL URL or the Compose database on 5433. It will not switch to an empty memory database if PostgreSQL is unavailable.

The original H2 file is a point-in-time rollback copy. Do not run both servers against the same clusters. The -Persistent switch selects H2 and can upgrade the H2 schema. The -InMemory switch is disposable. Avoid applying either switch during normal operation.

The local import uses deploy/ImportLocal.java with the server test classpath, an offline temporary copy of H2 and an empty local PostgreSQL database. It applies Flyway migrations, takes destination table locks and transfers rows in foreign-key order within one transaction. It excludes historical login sessions and backup completion markers. Do not reimport over a populated database.

Credentials and the MFA key in the storage folder are Windows user-bound encrypted XML. The age recovery identity is a separate private file, recovery.agekey, protected by the folder ACL. Preserve a secure offline recovery copy of this identity and the MFA key separately from archives. Windows credential files alone are not portable to another user or machine. Never commit them.

## Backup and verification

The tp-storage-backup container streams a new encrypted backup on startup and every 24 hours while Docker runs. It keeps daily archives for about 30 days and one per UTC month for about a year under %LOCALAPPDATA%\TracePulse\backups. It uses a read role with permission to insert a completion record. No private recovery identity is mounted in the backup worker. Both database and backup containers use Docker's unless-stopped policy.

The Windows task TracePulse Local Backup Verification runs Sundays at 10:00 local time under the signed-in user. It runs a protected copy of deploy/verify-local-backup.ps1. The test decrypts into an isolated temporary PostgreSQL instance with no network, verifies membership and workload relationships, and records success in %LOCALAPPDATA%\TracePulse\last-verified.txt. The restore test uses 2 GiB of temporary storage. Increase this limit as the database grows. If updating the script, replace the installed copy in the storage folder too.

The workstation is a single failure domain. Transfer encrypted backups to approved offsite storage and keep recovery credentials separately. For Kubernetes, configure the encrypted backup image and credentials in the production chart. Review docs/operations-windows.md. Never point the restore test at a live database.

## Monitoring and retention

Administrators can open Storage health. A missing report means the registered host has no current snapshot. Check its agent and credentials. DB-011 indicates a failed monitoring connection. Restore connectivity to the configured target and let a successful observation resolve the incident. Do not delete unresolved incidents to clear warnings.

The archive captures the latest sample per workload every 30 seconds by default (TRACEPULSE_METRICS_ARCHIVE_MS). Intermediate live stream frames stay in memory. A crash may lose readings since the last flush. Automation uses live readings only. The history API merges recent persisted samples with the live buffer. Hourly averages are stored separately in metric_hours. Cleanup runs hourly.

| Spring property | Days |
| --- | ---: |
| tracepulse.retention.raw-days | 30 |
| tracepulse.retention.hourly-days | 365 |
| tracepulse.retention.decisions-days | 90 |
| tracepulse.retention.incidents-days | 365 after resolution |
| tracepulse.retention.audit-days | 365 |

Use positive retention periods and review audit requirements before rollout. Host inventory represents the latest report. Dashboard theme, sidebar, chart layout, thresholds and custom presets are synchronized by user and workspace. Drafts stay in the tab. Old device-wide preferences are not assigned to accounts automatically.

## Campus monitoring on this workstation

Run start-local.bat -MonitorOnly with Docker Desktop and the kind-campus-events cluster running. This leaves the stored policies intact and skips server-side automatic scaling reconciliation for this run. The regular start-local.bat command enables reconciliation. Do not run two launchers at once.

The supervised processes bind to loopback. Ports 25431 through 25435 map to events, attendees, checkins, tickets and notifications respectively. Port 19097 forwards Prometheus. The launcher reads the Campus database password from the Kubernetes Secret at startup and opens read-only PostgreSQL sessions. Restart the launcher after credential changes. The Campus cluster ID and Python path are in the protected storage folder. The production-web registration reports dashboard and API readiness from this workstation every 15 seconds. The stored host credential is bound to the current Windows account. If you rotate the token from the dashboard, replace the local credential as well.

## Google Drive offsite setup

Open Connect-Google-Drive.bat once and authorize the intended Google account in the browser. TracePulse uses rclone with drive.file access. It copies only named age-encrypted database archives to TracePulse-encrypted and checks the copies. Neither the private identity nor the Windows credentials are part of the upload. The OAuth configuration is private and belongs in the protected storage folder.

After the first verified upload the script registers TracePulse Encrypted Google Drive Copy at 19:00 local time with missed-run recovery. Check %LOCALAPPDATA%\TracePulse\last-drive-check.txt for the last successful remote check. The copy job never deletes remote archives. Monitor quota and manage remote retention separately. The -TestLocal option on deploy/google-drive.ps1 checks file selection, copying and verification without authorizing or uploading anything.
