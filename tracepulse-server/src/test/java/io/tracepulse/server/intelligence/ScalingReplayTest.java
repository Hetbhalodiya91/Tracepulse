package io.tracepulse.server.intelligence;

import io.tracepulse.core.model.ScalingMode;
import io.tracepulse.core.scaling.ScalingPolicy;
import io.tracepulse.server.intelligence.HistoricalMetrics.Sample;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;
import static org.assertj.core.api.Assertions.assertThat;

class ScalingReplayTest {
    private final Instant start = Instant.parse("2026-01-01T09:00:00Z");

    @Test
    void modelsCpuOnReadyCapacityAndAppliesStartupAndRateLimit() {
        var samples = List.of(sample(0), sample(15), sample(30), sample(45), sample(60));
        var result = ScalingReplay.run(samples, 15, scenario(0, 30));
        assertThat(result.status()).isEqualTo("ESTIMATED");
        assertThat(result.timeline()).extracting(ScalingReplay.Frame::simulatedReplicas).containsExactly(3, 3, 3, 3, 4);
        assertThat(result.timeline()).extracting(ScalingReplay.Frame::simulatedReadyReplicas).containsExactly(2, 2, 3, 3, 3);
        assertThat(result.timeline().get(2).modeledCpuPercent()).isEqualTo(80.0);
        assertThat(result.timeline().get(1).decision().action()).isEqualTo("RATE_LIMITED");
        assertThat(result.summary().observedPodHours()).isEqualTo(2 / 60.0);
    }

    @Test
    void historicalDatabasePressureAndControllerConflictsHoldScaleUp() {
        var result = ScalingReplay.run(List.of(sample(0), new Sample(start.plusSeconds(15), Map.of(
                DESIRED_REPLICAS, 2.0, READY_REPLICAS, 2.0, CPU_PERCENT, 120.0, CONTROLLER_CONFLICT, 1.0)),
                new Sample(start.plusSeconds(30), Map.of(DESIRED_REPLICAS, 2.0, READY_REPLICAS, 2.0,
                        CPU_PERCENT, 120.0, USABLE_CONNECTIONS, 80.0, CONNECTED_CLIENTS, 79.0, DB_SATURATED, 1.0))),
                15, scenario(10, 30));
        assertThat(result.timeline()).extracting(frame -> frame.decision().action())
                .containsExactly("DATABASE_CAP", "CONTROLLER_CONFLICT", "DATABASE_CAP");
        assertThat(result.summary().databaseGuardPeriods()).isEqualTo(2);
    }

    @Test
    void missingInitialObservationDoesNotBorrowFromFutureSamples() {
        var result = ScalingReplay.run(List.of(new Sample(start, Map.of()), sample(15)), 15, scenario(0, 0));
        assertThat(result.status()).isEqualTo("UNAVAILABLE");
        assertThat(result.timeline()).isEmpty();
    }

    private Sample sample(int offset) {
        return new Sample(start.plusSeconds(offset), Map.of(DESIRED_REPLICAS, 2.0, READY_REPLICAS, 2.0, CPU_PERCENT, 120.0));
    }

    private ScalingReplay.Scenario scenario(int connections, int startup) {
        return new ScalingReplay.Scenario("Replay", new ScalingPolicy(ScalingMode.AUTOMATIC, 1, 8,
                70.0, null, null, 0, 0, 1, connections), startup, null);
    }
}
