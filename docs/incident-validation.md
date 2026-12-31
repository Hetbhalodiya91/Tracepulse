# PostgreSQL incident validation

19 December 2026 · Campus Events · local TracePulse

**Final run passed** with 5 PostgreSQL tests, 7 incident lifecycle tests and 1 Playwright browser test. No backend tests were skipped. The first run returned DB-011 instead of DB-006 at the idle check. The test now retries only unreachable samples for up to 15 seconds at each checkpoint, without changing production timeouts or retrying a wrong finding. This verifies eventual detection. It does not guarantee uninterrupted monitoring.

The [lifecycle tests](../tracepulse-server/src/test/java/io/tracepulse/server/service/IncidentLifecycleTest.java) use H2 in PostgreSQL mode with the incident table and delivery migrations. They check concurrent reports and acknowledgements, recurrence counters, acknowledgement reset, partial and absent telemetry, outage recovery, stale heartbeats, scale-up safeguards and organization isolation. Mock mail and local HTTP receivers verify channel-specific retries after HTTP 503, idempotency keys and duplicate suppression. No external delivery was tested.

The browser run created two isolated test accounts in the local in-memory server. It used synthetic agent reports. Live SMTP, Slack, exporter collection, long-duration fault tolerance and every possible event ordering remain outside this test run. The current incident table keeps one row per cluster and rule. Recurrence updates the same row and resets its start time, so the list does not preserve a separate timeline for every occurrence.

## Live observations

Select **Campus DB Monitor** in **Incidents**. The health card follows the selected registration. Incident rows cover the whole workspace. The original direct Kubernetes registration has no database monitor.

| Evidence | Observation |
|---|---|
| DB-002 | The earlier 45-second sleep opened a slow-query incident. It resolved after the query ended. Acknowledgement is recorded separately. |
| DB-011 | The third occurrence opened at 11:03:37 IST and resolved at 11:04:04 IST. The monitor recovered without intervention. A failed monitoring check alone cannot establish a database outage. |
| Connection budget | At 11:05 IST the monitor reported healthy, with 10 connected clients and 82 usable connections. The application readiness endpoint responded and PostgreSQL was ready. |
| Partial coverage | DB-008 requires accessible pg_stat_statements. DB-004, DB-009 and DB-010 require exporter metrics. All four were listed as unavailable in the Campus health response. Healthy refers only to available checks. |

## Rule tests

The [rule tests](../tracepulse-server/src/test/java/io/tracepulse/server/IncidentRulesPostgresTest.java) use a disposable PostgreSQL 16 database. No connection exhaustion, deadlocks or heavy disk writes were induced on Campus.

| Rule | Input and expected result |
|---|---|
| DB-001 | Hold 10 clients. A budget of 11 remains below saturation. A budget of 10 triggers saturation and prevents scale-up. |
| DB-002, DB-003 | An active query waiting for an advisory lock passes five seconds. Both findings appear. |
| DB-004 | Simulated exporter count 0.99 stays below threshold. A count of 1 triggers. |
| DB-005, DB-006 | Keep a transaction idle for over 30 seconds and then over 60 seconds. Check each transition and clear the findings with rollback. |
| DB-007 | Nine idle clients stay below the minimum. Ten clients with a budget of 21 stay below half. Ten with a budget of 20 trigger. |
| DB-008 | Four calls averaging over 500 ms stay below the count threshold. Five trigger. |
| DB-009 | Simulated miss ratios 9.9% and 10% fall on opposite sides of the threshold. |
| DB-010 | Simulated writes one byte below 64 MiB and exactly 64 MiB fall on opposite sides of the threshold. |
| DB-011 | An unreachable loopback port produces an incident. A blank URL gives UNCONFIGURED. |

## Dashboard and API

The [Playwright test](../tracepulse-web/e2e/incidents.spec.ts) uses two temporary test workspaces and submits controlled agent reports through the real sync API. It checks the empty list, waiting status, polling, unavailable checks, open and resolved badges, acknowledgement, duplicate reports and recurrence. Anonymous requests are rejected. Another organization cannot read the health card or acknowledge the incident, and sees an empty list.

## How to rerun

Run from the repository root using Java 21, Maven, Docker and PowerShell. Use a dedicated empty test container. The rule tests enable and reset statement statistics **only in this disposable instance**. Without the port environment variable the PostgreSQL suite is skipped.

~~~powershell
$env:POSTGRES_PASSWORD = [guid]::NewGuid().ToString('N')
$container = docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD -e POSTGRES_DB=incident_qa postgres:16-alpine -c shared_preload_libraries=pg_stat_statements -c max_connections=30
if ($LASTEXITCODE) { throw 'Could not launch test PostgreSQL' }
try {
    $env:TP_INCIDENT_TEST_PORT = (docker port $container 5432).Split(':')[-1]
    $env:TP_INCIDENT_TEST_PASSWORD = $env:POSTGRES_PASSWORD
    $deadline = (Get-Date).AddMinutes(2)
    do {
        if ((Get-Date) -gt $deadline) { throw 'Database startup timed out' }
        Start-Sleep -Seconds 2
        docker exec $container pg_isready -h 127.0.0.1 -U postgres -d incident_qa
    } while ($LASTEXITCODE)
    mvn.cmd -pl tracepulse-server -am test '-Dtest=IncidentRulesPostgresTest,IncidentLifecycleTest' '-Dsurefire.failIfNoSpecifiedTests=false'
    if ($LASTEXITCODE) { throw 'Check the Maven test reports' }
} finally {
    docker stop $container
    Remove-Item Env:TP_INCIDENT_TEST_PORT, Env:TP_INCIDENT_TEST_PASSWORD, Env:POSTGRES_PASSWORD
}
~~~

Run the browser test with the project's local test server configuration from **tracepulse-web** using `npm.cmd run test:e2e -- incidents.spec.ts`. The validation run used the existing local Vite server with separate test accounts. Use a local server without external alert delivery.
