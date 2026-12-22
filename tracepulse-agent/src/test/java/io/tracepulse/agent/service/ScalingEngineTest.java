package io.tracepulse.agent.service;

import io.tracepulse.core.model.ScalingMode;
import io.tracepulse.core.model.WorkloadMetrics;
import io.tracepulse.core.scaling.ConnectionBudget;
import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.core.scaling.ScalingPolicy;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

class ScalingEngineTest {
    @Test
    void freshEnvelopeCannotHideExpiredOrFutureCpu() {
        var now = Instant.now();
        var policy = new ScalingPolicy(ScalingMode.AUTOMATIC, 1, 8, 60.0, null, null, 0, 0, 4, 0);
        for (var at : java.util.List.of(now.minusSeconds(61), now.plusSeconds(6))) {
            var sample = new WorkloadMetrics(now, 99.0, null, null, null, 4, 4, null, null, at, null);
            var decision = ScalingEngine.evaluate(policy, sample, 4, ScalingEngine.State.empty(), now, null, false).decision();
            assertThat(decision.action()).isEqualTo("METRICS_UNAVAILABLE");
            assertThat(decision.desiredReplicas()).isEqualTo(4);
        }
    }

    @Test
    void invalidSignalsCannotReduceCapacityEvenAboveTheMaximum() {
        var now = Instant.now();
        var policy = new ScalingPolicy(ScalingMode.AUTOMATIC, 1, 3, 60.0, 50.0, 1000L, 0, 0, 4, 0);
        for (double bad : new double[]{Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY, -1}) {
            for (var sample : java.util.List.of(
                    new WorkloadMetrics(now, bad, 0.0, 0.0, null, 4, 4),
                    new WorkloadMetrics(now, 0.0, bad, 0.0, null, 4, 4),
                    new WorkloadMetrics(now, 0.0, 0.0, bad, null, 4, 4))) {
                var decision = ScalingEngine.evaluate(policy, sample, 4, ScalingEngine.State.empty(), now, null, false).decision();
                assertThat(decision.action()).isEqualTo("METRICS_UNAVAILABLE");
                assertThat(decision.desiredReplicas()).isEqualTo(4);
            }
        }
    }

    @Test
    void readinessLossResetsScaleDownStabilizationButAllowsScaleUp() {
        var now = Instant.now();
        var policy = new ScalingPolicy(ScalingMode.AUTOMATIC, 1, 8, 60.0, null, null, 0, 30, 4, 0);
        var low = new WorkloadMetrics(now, 0.0, null, null, null, 4, 4);
        var pending = ScalingEngine.evaluate(policy, low, 4, ScalingEngine.State.empty(), now, null, false);
        var impaired = new WorkloadMetrics(now.plusSeconds(30), 0.0, null, null, null, 4, 2);
        var held = ScalingEngine.evaluate(policy, impaired, 4, pending.state(), impaired.timestamp(), null, false);
        assertThat(held.decision().action()).isEqualTo("REPLICAS_NOT_READY");
        assertThat(held.decision().desiredReplicas()).isEqualTo(4);
        assertThat(ScalingEngine.evaluate(policy, low, 4, held.state(), now.plusSeconds(31), null, false)
                .decision().action()).isEqualTo("STABILIZING");
        var high = new WorkloadMetrics(now.plusSeconds(31), 90.0, null, null, null, 4, 2);
        assertThat(ScalingEngine.evaluate(policy, high, 4, held.state(), high.timestamp(), null, false)
                .decision().desiredReplicas()).isEqualTo(6);
    }

    @Test
    void holdsWhenAllMetricsAreMissingEvenBelowTheConfiguredMinimum() {
        var policy = new ScalingPolicy(ScalingMode.AUTOMATIC, 3, 5, 70.0, null, null, 0, 0, 2, 0);
        var decision = ScalingEngine.evaluate(policy, null, 2, ScalingEngine.State.empty(), Instant.now(), null, false).decision();

        assertThat(decision.action()).isEqualTo("METRICS_UNAVAILABLE");
        assertThat(decision.desiredReplicas()).isEqualTo(2);
    }

    @Test
    void appliesMetricFormulasAndEnforcesStabilizationRateAndDatabaseLimits() {
        var now = Instant.parse("2026-05-01T08:00:00Z");
        var policy = new ScalingPolicy(ScalingMode.AUTOMATIC, 1, 20, 60.0, 50.0, 1000L, 15, 60, 2, 5);
        var data = new WorkloadMetrics(now, 90.0, 3500.0, 310.0, null, 4, 4);
        var start = ScalingEngine.evaluate(policy, data, 4, ScalingEngine.State.empty(), now, null, false);
        assertThat(start.decision().action()).isEqualTo("STABILIZING");
        assertThat(start.decision().cpuReplicas()).isEqualTo(6);
        assertThat(start.decision().trafficReplicas()).isEqualTo(7);
        assertThat(start.decision().memoryReplicas()).isEqualTo(4);
        var scale = ScalingEngine.evaluate(policy, data, 4, start.state(), now.plusSeconds(15), null, false);
        assertThat(scale.decision().action()).isEqualTo("SCALE");
        assertThat(scale.decision().desiredReplicas()).isEqualTo(6);
        var high = new WorkloadMetrics(now, 90.0, 7000.0, 400.0, null, 6, 6);
        var state = ScalingEngine.evaluate(policy, high, 6, scale.afterScale(), now.plusSeconds(30), null, false).state();
        var limited = ScalingEngine.evaluate(policy, high, 6, state, now.plusSeconds(45), null, false);
        assertThat(limited.decision().action()).isEqualTo("RATE_LIMITED");
        assertThat(limited.decision().desiredReplicas()).isEqualTo(6);

        int cap = new ConnectionBudget(80, 80, true).replicaCap(6, 5);
        var blocked = ScalingEngine.evaluate(policy, high, 6, state, now.plusSeconds(45), cap, false);
        assertThat(blocked.decision().action()).isEqualTo("DATABASE_CAP");
        var unavailable = new WorkloadMetrics(now, 6.0, 1000.0, null, null, 6, 6);
        assertThat(ScalingEngine.evaluate(policy, unavailable, 6, state, now.plusSeconds(45), null, false)
                .decision().action()).isEqualTo("METRICS_UNAVAILABLE");
    }
}
