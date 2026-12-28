package io.tracepulse.server;

import io.tracepulse.agent.service.PostgresMonitor;
import io.tracepulse.agent.service.PrometheusMetrics;
import io.tracepulse.core.model.DatabaseHealth;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.web.client.RestClientException;

import java.sql.Connection;
import java.sql.DriverManager;
import java.util.ArrayList;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

// Use a fresh, disposable localhost PostgreSQL with shared_preload_libraries=pg_stat_statements.
@EnabledIfEnvironmentVariable(named="TP_INCIDENT_TEST_PORT", matches="[0-9]+")
class IncidentRulesPostgresTest {
    private final String url = "jdbc:postgresql://127.0.0.1:" + System.getenv("TP_INCIDENT_TEST_PORT") + "/incident_qa";
    private final String password = System.getenv("TP_INCIDENT_TEST_PASSWORD");
    private Connection open() throws Exception { return DriverManager.getConnection(url, "postgres", password); }
    private PostgresMonitor monitor(int reserve) { return new PostgresMonitor(url, "postgres", password, reserve, null, ""); }

    @Test
    void idleAndSaturationLimits() throws Exception {
        var connections = new ArrayList<Connection>();
        try {
            int limit;
            try (var c = open(); var s = c.createStatement(); var rs = s.executeQuery(
                    "select current_setting('max_connections')::int-current_setting('superuser_reserved_connections')::int")) {
                rs.next();
                limit = rs.getInt(1);
            }
            for (int i=0; i<9; i++) connections.add(open());
            var activity = monitor(0).health().activity();
            assertThat(activity).isNotNull();
            assertThat(activity.idle()).isGreaterThanOrEqualTo(9);
            assertThat(activity.deadlocks()).isGreaterThanOrEqualTo(0);
            assertThat(monitor(limit-18).health().findings()).extracting("code").doesNotContain("DB-007");
            connections.add(open());
            assertThat(monitor(limit-21).health().findings()).extracting("code").doesNotContain("DB-007");
            assertThat(monitor(limit-20).health().findings()).extracting("code").contains("DB-007");
            assertThat(monitor(limit-11).health().findings()).extracting("code").doesNotContain("DB-001");
            assertThat(monitor(limit-10).health().findings()).extracting("code").contains("DB-001");
            assertThat(monitor(limit-10).replicaCap(2,2,0)).isEqualTo(2);
        } finally {
            for (var c : connections) c.close();
        }
    }

    @Test
    void concurrentLockWaitAndIdleTransactionRecover() throws Exception {
        var m = monitor(5);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor();
             var blocker = open(); var waiter = open();
             var first = blocker.createStatement(); var second = waiter.createStatement()) {
            blocker.setAutoCommit(false);
            first.execute("select pg_advisory_xact_lock(50100)");
            second.setQueryTimeout(165);
            var waiting = pool.submit(() -> second.execute("select pg_advisory_xact_lock(50100)"));
            var start = System.nanoTime();
            assertThat(sample(m,start,7).findings()).extracting("code").contains("DB-002","DB-003").doesNotContain("DB-005","DB-006");
            assertThat(m.replicaCap(3,3,0)).isEqualTo(3);
            assertThat(sample(m,start,32).findings()).extracting("code").contains("DB-006").doesNotContain("DB-005");
            assertThat(sample(m,start,62).findings()).extracting("code").contains("DB-002","DB-003","DB-005","DB-006");
            blocker.rollback();
            assertThat(waiting.get(10, TimeUnit.SECONDS)).isTrue();
        }
        assertThat(sample(m,System.nanoTime(),1).findings()).extracting("code").doesNotContain("DB-002","DB-003","DB-005","DB-006");
    }

    private DatabaseHealth sample(PostgresMonitor monitor, long start, int seconds) throws InterruptedException {
        long target = start + TimeUnit.SECONDS.toNanos(seconds);
        TimeUnit.NANOSECONDS.sleep(target - System.nanoTime());
        DatabaseHealth result = monitor.health();
        while (result.status() == DatabaseHealth.Status.UNREACHABLE &&
                System.nanoTime() - target < TimeUnit.SECONDS.toNanos(15)) {
            Thread.sleep(1000);
            result = monitor.health();
        }
        assertThat(result.status()).isNotEqualTo(DatabaseHealth.Status.UNREACHABLE);
        return result;
    }

    @Test
    void slowStatementNeedsFiveCalls() throws Exception {
        try (var c = open(); var s = c.createStatement()) {
            s.execute("create extension if not exists pg_stat_statements");
            s.execute("select pg_stat_statements_reset()");
            for (int i=0;i<4;i++) s.execute("select pg_sleep(0.55)");
            assertThat(monitor(5).health().findings()).extracting("code").doesNotContain("DB-008");
            s.execute("select pg_sleep(0.55)");
            assertThat(monitor(5).health().findings()).extracting("code").contains("DB-008");
        }
    }

    @Test
    void exporterThresholdsAndMissingData() {
        var prom = mock(PrometheusMetrics.class);
        var m = new PostgresMonitor(url,"postgres",password,5,prom,"qa");
        var label = Map.of("instance","qa");
        when(prom.query(anyString(),any())).thenReturn(Map.of(label,0.99),Map.of(label,0.099),
                Map.of(label,67108863d),Map.of(label,1d),Map.of(label,0.10),Map.of(label,67108864d));
        assertThat(m.health().findings()).extracting("code").doesNotContain("DB-004","DB-009","DB-010","DB-011");
        assertThat(m.health().findings()).extracting("code").contains("DB-004","DB-009","DB-010");
        when(prom.query(anyString(),any())).thenReturn(Map.of()).thenThrow(new RestClientException("offline"));
        assertThat(m.health().unavailableRules()).contains("DB-004","DB-009","DB-010");
    }

    @Test
    void unreachableAndUnconfiguredAreDistinct() {
        var offline = new PostgresMonitor("jdbc:postgresql://127.0.0.1:1/incident_qa","", "", 5,null,"").health();
        assertThat(offline.status()).isEqualTo(DatabaseHealth.Status.UNREACHABLE);
        assertThat(offline.findings()).extracting("code").containsExactly("DB-011");
        assertThat(new PostgresMonitor("","","",5,null,"").health().status()).isEqualTo(DatabaseHealth.Status.UNCONFIGURED);
    }
}
