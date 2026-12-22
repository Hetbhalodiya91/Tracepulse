package io.tracepulse.agent.service;

import io.tracepulse.core.model.DatabaseHealth;
import io.tracepulse.core.model.DatabaseHealth.Finding;
import io.tracepulse.core.scaling.ConnectionBudget;
import org.slf4j.LoggerFactory;
import org.springframework.web.client.RestClientException;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;

public final class PostgresMonitor {
    private final String url;
    private final Properties connectionProperties;
    private final int headroom;
    private final PrometheusMetrics prometheus;
    private final String exporterInstance;

    public PostgresMonitor(String url, String user, String password, int headroom,
                           PrometheusMetrics prometheus, String exporterInstance) {
        this.url = url;
        this.headroom = Math.max(headroom, 0);
        this.prometheus = prometheus;
        this.exporterInstance = exporterInstance;
        connectionProperties = new Properties();
        if (!user.isBlank()) {
            connectionProperties.setProperty("user", user);
            connectionProperties.setProperty("password", password);
        }
        connectionProperties.setProperty("connectTimeout", "3");
        connectionProperties.setProperty("socketTimeout", "5");
    }

    public boolean configured() {
        return !url.isBlank();
    }

    public DatabaseHealth health() {
        if (!configured()) {
            return DatabaseHealth.unmeasured(DatabaseHealth.Status.UNCONFIGURED);
        }
        try {
            var snapshot = inspect();
            return new DatabaseHealth(snapshot.findings().isEmpty() ? DatabaseHealth.Status.HEALTHY : DatabaseHealth.Status.DEGRADED,
                    Instant.now(), snapshot.budget(), snapshot.findings(), snapshot.unavailableRules(), snapshot.activity());
        } catch (SQLException ex) {
            LoggerFactory.getLogger(PostgresMonitor.class).debug("PostgreSQL monitoring query failed ({})", ex.getSQLState());
            var finding = new Finding("DB-011", "PostgreSQL monitoring connection unavailable",
                    "Check database reachability, TLS configuration, and the monitoring account permissions.");
            return new DatabaseHealth(DatabaseHealth.Status.UNREACHABLE, Instant.now(), null, List.of(finding), List.of());
        }
    }

    public ConnectionBudget budget() throws SQLException {
        try (var connection = connect()) {
            return activity(connection).budget();
        }
    }

    public int replicaCap(int desired, int ready, int connectionsPerPod) throws SQLException {
        Activity activity;
        try (var connection = connect()) {
            activity = activity(connection);
        }
        var budget = activity.budget();
        if (budget.saturated() || activity.slowQueries() > 0 || activity.waitingOnLock() > 0
                || activity.longTransactions() > 0 || activity.idleTransactions() > 0) {
            return desired;
        }
        if (connectionsPerPod <= 0) {
            return Integer.MAX_VALUE;
        }
        return budget.replicaCap(desired, ready, connectionsPerPod);
    }

    public synchronized Snapshot inspect() throws SQLException {
        Instant now = Instant.now();
        List<Finding> findings = new ArrayList<>();
        List<String> unavailableRules = new ArrayList<>();
        ConnectionBudget budget;
        String databaseName;
        DatabaseHealth.Activity details;
        try (var connection = connect()) {
            databaseName = connection.getCatalog();
            Activity activity = activity(connection);
            budget = activity.budget();
            details = activity.details();
            add(findings, "DB-001", budget.saturated(), "Connection saturation",
                    "Review pool sizes and idle sessions. Reduce per-pod pools before adding replicas.");
            add(findings, "DB-002", activity.slowQueries() > 0, "Active queries older than 5 seconds",
                    "Inspect slow queries with EXPLAIN and check for missing indexes.");
            add(findings, "DB-003", activity.waitingOnLock() > 0, "Lock wait exceeds 5 seconds",
                    "Use pg_blocking_pids to identify blockers and shorten the blocking transactions.");
            add(findings, "DB-005", activity.longTransactions() > 0, "Transaction open for over 60 seconds",
                    "Find long-running transactions and move lengthy work outside transaction boundaries.");
            add(findings, "DB-006", activity.idleTransactions() > 0, "Idle transaction exceeds 30 seconds",
                    "Check application commit and rollback paths and configure idle_in_transaction_session_timeout.");
            add(findings, "DB-007", activity.idleConnections() >= Math.max(10, budget.usableConnections() * 0.5),
                    "Idle sessions occupy much of the connection budget",
                    "Lower minimum idle pool sizes or pool through PgBouncer.");
            try {
                add(findings, "DB-008", scalar(connection, """
                        SELECT CASE WHEN EXISTS (
                            SELECT FROM pg_stat_statements
                            WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
                              AND calls >= 5 AND mean_exec_time >= 500
                        ) THEN 1 ELSE 0 END
                        """) > 0, "Frequently executed SQL averages at least 500 ms",
                        "Rank statements by total execution time in pg_stat_statements and review their plans.");
            } catch (SQLException unavailable) {
                unavailableRules.add("DB-008");
            }
        }
        if (exporterInstance.isBlank()) {
            unavailableRules.addAll(List.of("DB-004", "DB-009", "DB-010"));
        } else {
            String labels = "{instance=" + PrometheusMetrics.label(exporterInstance)
                    + ",datname=" + PrometheusMetrics.label(databaseName) + "}";
            testExporter(findings, unavailableRules, now, "DB-004",
                    "sum(increase(pg_stat_database_deadlocks" + labels + "[5m]))", 1,
                    "Deadlocks observed in the last 5 minutes",
                    "Review deadlock logs and acquire locks in a consistent order.");
            testExporter(findings, unavailableRules, now, "DB-009",
                    "sum(rate(pg_stat_database_blks_read" + labels + "[5m])) / "
                            + "(sum(rate(pg_stat_database_blks_read" + labels + "[5m])) + "
                            + "sum(rate(pg_stat_database_blks_hit" + labels + "[5m])))", 0.10,
                    "Buffer cache miss ratio is at least 10%",
                    "Inspect sequential scans, indexes, working set size, and memory configuration.");
            testExporter(findings, unavailableRules, now, "DB-010",
                    "sum(increase(pg_stat_database_temp_bytes" + labels + "[5m]))", 64 * 1024 * 1024,
                    "Queries wrote at least 64 MiB of temporary data in 5 minutes",
                    "Inspect sorts and hash joins for disk spills before changing work_mem.");
        }
        return new Snapshot(budget, List.copyOf(findings), List.copyOf(unavailableRules), details);
    }

    private Connection connect() throws SQLException {
        if (!configured()) {
            throw new SQLException("PostgreSQL monitoring is not configured");
        }
        return DriverManager.getConnection(url, connectionProperties);
    }

    private Activity activity(Connection connection) throws SQLException {
        try (var statement = connection.createStatement();
             var row = statement.executeQuery("""
                     SELECT current_setting('max_connections')::int
                            - current_setting('superuser_reserved_connections')::int
                            - coalesce(current_setting('reserved_connections', true)::int, 0),
                            count(*),
                            count(*) FILTER (WHERE datname = current_database() AND state = 'active'
                                             AND now() - query_start > interval '5 seconds'),
                            count(*) FILTER (WHERE datname = current_database() AND wait_event_type = 'Lock'
                                             AND now() - query_start > interval '5 seconds'),
                            count(*) FILTER (WHERE datname = current_database() AND now() - xact_start > interval '60 seconds'),
                            count(*) FILTER (WHERE datname = current_database() AND state LIKE 'idle in transaction%'
                                             AND now() - state_change > interval '30 seconds'),
                            count(*) FILTER (WHERE state = 'idle'),
                            count(*) FILTER (WHERE datname = current_database() AND state = 'active'),
                            count(*) FILTER (WHERE datname = current_database() AND state = 'idle'),
                            (SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()),
                            (SELECT 100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0)
                               FROM pg_stat_database WHERE datname = current_database())
                     FROM pg_stat_activity
                     WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()
                     """)) {
            row.next();
            int limit = row.getInt(1);
            int usable = Math.max(0, limit - Math.max(headroom, (int) Math.ceil(limit * 0.15)));
            int connected = row.getInt(2);
            return new Activity(new ConnectionBudget(usable, connected, connected >= usable),
                    row.getLong(3), row.getLong(4), row.getLong(5), row.getLong(6), row.getLong(7),
                    new DatabaseHealth.Activity(row.getLong(8), row.getLong(9), row.getLong(3), row.getLong(4),
                            row.getLong(5), row.getLong(6), row.getLong(10), row.getObject(11) == null ? null : row.getDouble(11)));
        }
    }

    private static long scalar(Connection connection, String sql) throws SQLException {
        try (var statement = connection.createStatement(); var row = statement.executeQuery(sql)) {
            row.next();
            return row.getLong(1);
        }
    }

    private void testExporter(List<Finding> findings, List<String> unavailable, Instant now, String code,
                              String expression, double threshold, String summary, String recommendation) {
        try {
            var results = prometheus.query(expression, now);
            if (results.isEmpty()) {
                unavailable.add(code);
                return;
            }
            add(findings, code, results.values().stream().anyMatch(value -> value >= threshold), summary, recommendation);
        } catch (RestClientException ex) {
            unavailable.add(code);
        }
    }

    private static void add(List<Finding> findings, String code, boolean matched, String summary, String recommendation) {
        if (matched) {
            findings.add(new Finding(code, summary, recommendation));
        }
    }

    private record Activity(ConnectionBudget budget, long slowQueries, long waitingOnLock,
                            long longTransactions, long idleTransactions, long idleConnections, DatabaseHealth.Activity details) {}
    public record Snapshot(ConnectionBudget budget, List<Finding> findings, List<String> unavailableRules,
                           DatabaseHealth.Activity activity) {}
}
