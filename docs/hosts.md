# Monitor Docker Compose and Linux services

## Guided setup

1. Open **Websites**, select **Monitor Docker Compose or Linux**, enter a server name and choose **Add server**. An administrator can also start from **Docker & Linux**.
2. Expand **Production checks** to see how the dashboard is served and whether registration or direct cluster access is open. Use an HTTPS dashboard address that the monitored machine can reach. A loopback address works only from the same machine.
3. Choose a public website, Compose project, systemd unit or local readiness address. Enter the actual target and select Linux Bash or Windows PowerShell. The agent needs Python 3.9 or later. The Linux command also uses curl, mktemp and sha256sum.
4. Copy the command to the target machine. It downloads a single Python archive from this dashboard, checks its SHA-256 digest and starts the agent in the foreground. When prompted, paste the separate server token. Keep a private copy before leaving this page.
5. Wait for a report. The page polls every ten seconds. Review any failed or unknown services below the guide. **Finish setup** hides the token. Closing the terminal stops monitoring. For unattended monitoring, configure a supervisor using the instructions below.

The generated command contains no token. It runs a single read-only target. If the download fails verification, refresh the dashboard to obtain the current digest and check that the web server serves `/tracepulse-host.pyz` from the matching frontend build. Do not bypass verification. If you lost a token, choose **Rotate token** to reconnect. This invalidates the old credential.

## Unattended monitoring

For a service manager, save the verified `tracepulse-host.pyz` archive to a permanent location readable by the agent account. Use the digest in the setup command to verify the copy. Configure your supervisor to inject `TRACEPULSE_AGENT_TOKEN` and run the agent with the same options. For example, a public probe can use the following process command.

```sh
python3 -I /opt/tracepulse/tracepulse-host.pyz --server https://monitor.example.org --host-id YOUR_SERVER_UUID --external site=https://events.example.org/readyz
```

Stop the foreground agent before starting the supervised copy. Verify that the last report keeps advancing after closing the terminal. Reinstall the archive when upgrading the agent. The digest checks the downloaded file against the dashboard build, so use a trusted dashboard.

## Manual setup from source

An organization administrator can open **Docker & Linux**, enter a server name and choose **Add server**. Save the token in a secret manager before dismissing it. Each server has its own token. Organization members can view the inventory.

Copy the entire `host-agent` directory to the machine that runs your applications. Keep `uptime.py` beside `tracepulse_host.py`. It uses Python 3.9+ and the standard library. Run the setup command from the dashboard, adjusting the script path and replacing the sample project or unit. Use a reachable HTTPS origin for TracePulse. HTTP is accepted only on loopback.

```sh
python3 host-agent/tracepulse_host.py --server https://monitor.example.org \
  --host-id YOUR_SERVER_UUID --compose campus --unit nginx.service
```

- Use `docker compose ls` to check project names. The agent uses the current Docker context. Docker daemon access is powerful. Use an existing authorized account and keep the socket private.
- Use `systemctl list-units --type=service` to find explicit service names. The agent runs `systemctl show` for each selected unit.
- Repeat either option to monitor more targets. Use one collector per server ID. Each report replaces its previous inventory, up to 200 entries and 32 distinct published port numbers per container. Removed containers disappear on the next report. A missing project or unit produces an UNKNOWN entry.
- Enter the token at the prompt. For unattended operation, inject `TRACEPULSE_AGENT_TOKEN` through a process supervisor's secret mechanism. Keep it out of command arguments. Use `--once` for a single report. An accepted report may include UNKNOWN entries.
- **Rotate token** clears the snapshot and revokes the previous token immediately. Restart the collector with the new token. **Remove** revokes access and deletes the inventory. Both operations leave the applications untouched.

## Interpreting reports

The agent waits 15 seconds between reports. The dashboard polls every 10 seconds. The server marks a report stale after 60 seconds. Check agent connectivity if the timestamp stops advancing. Only the latest report is stored.

RUNNING describes a process. HEALTHY reflects a configured Docker health check. Systemd services and containers without a health check show health unchecked. Published port numbers do not establish external reachability. A failed or missing inspection can produce UNKNOWN. Container restarts and systemd automatic restarts come from their respective runtime counters.

## Local HTTP checks

Append one or more checks to your existing command. For example, use `--check campus=http://127.0.0.1:18181/readyz`. Select an unauthenticated, safe GET endpoint. Use a numeric loopback address, explicit port and simple path without a query string. The agent allows up to eight distinct names. It bypasses proxies, refuses redirects and uses a three-second socket timeout. Only HTTP 2xx counts as reachable. The agent sends the name, HTTP status (zero for no response), failure count and optional recovery target. Paths, response bodies and credentials stay local.

After three consecutive failures, **Docker & Linux** shows a downtime alert. **Audit Log** records WEBSITE_DOWN once and WEBSITE_RECOVERED on the next successful check. A stale report means current reachability is unknown. Removing a check or rotating the token clears its current state without recording a recovery. Keep check names stable.

## External HTTPS monitoring

Register a separate server for a probe outside your website's network. Copy the agent directory there and run the following command with your own addresses. No container or system service permissions are needed for this mode.

```sh
python3 host-agent/tracepulse_host.py --server https://monitor.example.org \
  --host-id YOUR_PROBE_UUID --external public=https://events.example.org/readyz
```

The agent resolves the hostname from its own network and verifies the TLS certificate and hostname. Use a direct 2xx endpoint with no credentials, query parameters or redirects. The agent reports zero for connection or TLS failures. External checks cannot trigger a restart. Run the command continuously for alerting. Repeated one-shot runs reset the agent's failure counter.

**Websites** summarizes reachable, warning, down and stale checks from all servers in your organization alongside the selected cluster's Kubernetes routes. Local and external checks count separately, even for the same application. Stale probes do not generate downtime notifications. A probe on the application host shares its network and failure modes.

## Website notifications

Both destinations are off by default. Configure the TracePulse server environment and restart it. Only new status transitions are queued.

- Set `TRACEPULSE_WEBSITE_EMAIL=true`, configure the server's `TRACEPULSE_SMTP_*` settings and `TRACEPULSE_DB_ALERT_FROM`, and add an enabled email channel in the dashboard. The server uses the affected organization's enabled channel recipients as BCC. Delivery is skipped if the list is empty.
- Set `TRACEPULSE_WEBSITE_WEBHOOK_HOST_ID` to the server ID shown under **Docker & Linux**. Store the HTTPS receiver address in `TRACEPULSE_WEBSITE_WEBHOOK_URL` as a secret. One host is supported per server installation. Direct loopback HTTP is available for local testing. Cluster webhook settings are independent.

The webhook receives JSON fields `type` (website.down or website.recovered), `hostId`, `server`, `check`, `scope` (HTTPS or LOCAL), `httpStatus`, and `occurredAt`. Return a 2xx response and deduplicate by the Idempotency-Key header. Delivery can repeat if the worker loses confirmation. Failed attempts retry after 15, 30, 60 and 120 seconds. Each channel preserves event order for a check. Check the audit log for WEBSITE_ALERT_SENT, WEBSITE_ALERT_SKIPPED or WEBSITE_ALERT_FAILED. Removing the server also removes pending deliveries.

## Optional local crash recovery

Monitoring is read-only by default. Only enable recovery for a service you own and an endpoint served by that same service. For example, append these options to the continuous agent command after verifying the exact container name and published port.

```sh
--compose campus --check web=http://127.0.0.1:18181/readyz --recover web=compose:campus-web-1
```

For systemd, use `--unit site.service --check site=http://127.0.0.1:8080/ready --recover site=systemd:site.service`. The account must already have permission to start that unit without a password. Prefer one recovery mechanism per service.

The agent needs a healthy check while the service is running, followed by three failures and a successful report to TracePulse. A gap over 60 seconds disarms recovery. The agent checks the target again before attempting a start. Docker requires the selected project, an exited container with a nonzero exit code and no runtime restart policy. Systemd requires a failed unit. A running, slow or unhealthy process is left alone.

The agent attempts one start per outage and requires a fresh healthy observation to rearm. A SQLite file at `~/.tracepulse-recovery.sqlite3` limits attempts to one per target per ten minutes for that account. Preserve this file and use one agent per target. Check agent stderr for attempted or skipped starts. A recovery is recorded only when HTTP succeeds. Disable recovery before maintenance because a forced stop can produce a nonzero exit code. The server has no command channel and cannot enable recovery remotely.

## Validation

Run `python -B -m unittest discover -s host-agent` from the repository root. After packaging the Java server, run `npm --prefix tracepulse-web run test:e2e -- hosts.spec.ts --workers=1`. Set `TRACEPULSE_TEST_PROJECT` to include a live Compose project with healthy web and db containers using default Compose names. Set `PYTHON` to the interpreter executable if needed.
