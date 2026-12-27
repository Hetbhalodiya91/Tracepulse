package io.tracepulse.server.intelligence;

import io.tracepulse.core.model.DatabaseHealth;
import io.tracepulse.core.model.InfrastructureSnapshot;
import io.tracepulse.server.intelligence.HistoricalMetrics.Sample;
import io.tracepulse.server.service.DatabaseIncidents;
import io.tracepulse.server.domain.WorkloadEntity;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.time.LocalTime;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class OperationalIntelligenceTest {
    private static final Instant START = Instant.parse("2026-03-01T00:00:00Z");

    @Test
    void checksIncidentOverlapAtExactReleaseTimeEvenWhenTelemetryUsesMinuteBuckets() {
        var snapshots = mock(InfrastructureSnapshots.class);
        var incidents = mock(DatabaseIncidents.class);
        var workload = mock(WorkloadEntity.class);
        when(workload.getName()).thenReturn("app");
        when(workload.getClusterId()).thenReturn("cluster");
        when(workload.getUid()).thenReturn("uid");
        var now = Instant.now();
        var created = now.truncatedTo(java.time.temporal.ChronoUnit.MINUTES).minusSeconds(63);
        var current = new InfrastructureSnapshot.Revision(2, created, true, List.of("app:v2"));
        var release = new InfrastructureSnapshot.Release("app", "uid", 2L, false, false, false, List.of(current));
        when(snapshots.read(null, null)).thenReturn(new InfrastructureSnapshot("test", now, List.of(), List.of(), List.of(release)));
        new ReleaseIntelligence(snapshots, mock(HistoricalMetrics.class), incidents).inspect("org", workload, 10, 5);
        verify(incidents).overlapping(eq("org"), eq("cluster"), eq(created), any(Instant.class));
    }

    @Test
    void ranksDatabasePressureWithoutAttributingLowCpu() {
        var samples = IntStream.range(0, 5).mapToObj(i -> new Sample(START.plusSeconds(i * 60L), Map.of(
                P95_LATENCY_MS, 2400.0, CPU_PERCENT, 38.0, CPU_THROTTLE_RATIO, 0.0,
                USABLE_CONNECTIONS, 100.0, CONNECTED_CLIENTS, 94.0, DB_LOCKS, 12.0))).toList();
        var result = RootCauseAnalysis.evaluate(samples, new RootCauseAnalysis.Options(85, .05, 900, .85, 3), List.of());
        assertThat(result.hypotheses()).extracting(RootCauseAnalysis.Hypothesis::rule).containsExactly("DB-CONN");
        assertThat(result.hypotheses().getFirst().supporting()).hasSize(5);
    }

    @Test
    void escalatesPersistentCrashLoopsAndHoldsWhenDatabaseIsDegraded() {
        var samples = IntStream.rangeClosed(0, 6).mapToObj(i -> new Sample(START.plusSeconds(i * 60L), Map.of(
                READY_REPLICAS, 1.0, DESIRED_REPLICAS, 2.0, CRASH_LOOP_PODS, 1.0))).toList();
        var policy = new RecoveryAdvisor.Stored(new RecoveryAdvisor.Policy(false, 300, null, null), START);
        var now = samples.getLast().timestamp();
        assertThat(RecoveryAdvisor.assess(policy, samples, DatabaseHealth.unmeasured(DatabaseHealth.Status.DEGRADED), now).status())
                .isEqualTo("ESCALATE_DATABASE");
        assertThat(RecoveryAdvisor.assess(policy, samples, DatabaseHealth.unmeasured(DatabaseHealth.Status.HEALTHY), now).status())
                .isEqualTo("ESCALATE_PERSISTENT_FAILURE");
        assertThat(RecoveryAdvisor.assess(policy, samples, DatabaseHealth.unmeasured(DatabaseHealth.Status.HEALTHY),
                now.plusSeconds(91)).status()).isEqualTo("TELEMETRY_UNAVAILABLE");
        var overnightPause = new RecoveryAdvisor.Policy(false, 300, LocalTime.of(23, 30), LocalTime.of(0, 30));
        assertThat(overnightPause.inMaintenance(now)).isTrue();
        assertThat(overnightPause.inMaintenance(now.plusSeconds(3600))).isFalse();
    }

    @Test
    void recoveryRecognizesIntermittentBackoffDuringContinuousReadinessLoss() {
        var samples = IntStream.rangeClosed(0, 4).mapToObj(i -> new Sample(START.plusSeconds(i * 30L), Map.of(
                READY_REPLICAS, 1.0, DESIRED_REPLICAS, 2.0, CRASH_LOOP_PODS, i % 2 == 0 ? 0.0 : 1.0,
                POD_RESTARTS, 3.0))).toList();
        var policy = new RecoveryAdvisor.Stored(new RecoveryAdvisor.Policy(false, 60, null, null), START);
        assertThat(RecoveryAdvisor.assess(policy, samples, DatabaseHealth.unmeasured(DatabaseHealth.Status.HEALTHY),
                samples.getLast().timestamp()).status()).isEqualTo("ESCALATE_PERSISTENT_FAILURE");
    }

    @Test
    void flagsReleaseRegressionAndChecksCompetingDatabaseEvidence() {
        var old = new InfrastructureSnapshot.Revision(1, START.minusSeconds(6000), false, List.of("app:v1"));
        var current = new InfrastructureSnapshot.Revision(2, START, true, List.of("app:v2"));
        var release = new InfrastructureSnapshot.Release("app", "uid", 2L, false, false, false, List.of(current, old));
        var source = IntStream.range(-10, 10).mapToObj(i -> new Sample(START.plusSeconds(i * 60L), Map.of(
                ERROR_RATIO, i < 0 ? .005 : .09, P95_LATENCY_MS, i < 0 ? 300.0 : 1500.0, REQUESTS_PER_SECOND, 80.0,
                DESIRED_REPLICAS, 2.0, AVAILABLE_REPLICAS, 2.0))).toList();
        var compared = ReleaseIntelligence.compare(START, release, current, source, List.of(), 10, 8);
        assertThat(compared.status()).isEqualTo("REGRESSION_SIGNAL");
        assertThat(compared.lastKnownHealthyRevision()).isEqualTo(1L);
        assertThat(compared.eligibility()).isEqualTo("REVIEW_SCHEMA_AND_OWNERSHIP");
        var incident = new DatabaseIncidents.Incident("incident", "cluster", "DB-001", "Pressure", "Inspect connections",
                START, START, null, null, null, 1);
        assertThat(ReleaseIntelligence.compare(START, release, current, source, List.of(incident), 10, 8).eligibility())
                .isEqualTo("REVIEW_OTHER_CAUSES");
    }
}
