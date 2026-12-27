package io.tracepulse.server.intelligence;

import io.tracepulse.server.intelligence.HistoricalMetrics.Sample;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;
import static org.assertj.core.api.Assertions.assertThat;

class ResourceOptimizationTest {
    @Test
    void respectsPeakUsageAndHoldsMemoryDownsizingAfterOom() {
        var result = ResourceOptimization.evaluate(samples(true), new ResourceOptimization.Options(25, false, 1, null));
        assertThat(result.cpu().requested()).isEqualTo(2.0);
        assertThat(result.cpu().recommendedMinimum()).isEqualTo(1.0);
        assertThat(result.cpu().recommendedMaximum()).isEqualTo(1.25);
        assertThat(result.cpu().status()).isEqualTo("OVERPROVISIONED");
        assertThat(result.memory().recommendedMinimum()).isEqualTo(1000.0);
        assertThat(result.memory().status()).isEqualTo("DOWNSIZING_HELD");
    }

    @Test
    void modelsOnlyExplicitlyRetiredServerCosts() {
        var cost = new ResourceOptimization.Cost("USD", 100.0, 0.2, 2400.0, 24, 20.0, 2, 1);
        cost.validate();
        var result = ResourceOptimization.evaluate(samples(false), new ResourceOptimization.Options(25, false, 1, cost));
        assertThat(result.cost().monthlyDepreciation()).isEqualTo(200);
        assertThat(result.cost().monthlyElectricity()).isCloseTo(29.2, org.assertj.core.data.Offset.offset(0.0001));
        assertThat(result.cost().avoidableMonthlyCost()).isEqualTo(34.6);
    }

    @Test
    void missingResourceHistoryHasNoRecommendation() {
        var result = ResourceOptimization.evaluate(List.of(new Sample(Instant.EPOCH, Map.of())),
                new ResourceOptimization.Options(25, false, 1, null));
        assertThat(result.cpu().status()).isEqualTo("INSUFFICIENT_DATA");
        assertThat(result.memory().recommendedMinimum()).isNull();
    }

    private List<Sample> samples(boolean oom) {
        return IntStream.range(0, 20).mapToObj(i -> new Sample(Instant.EPOCH.plusSeconds(i * 60L), Map.of(
                READY_REPLICAS, 2.0, DESIRED_REPLICAS, 2.0, CPU_USAGE_CORES, i == 19 ? 2.0 : 1.0,
                CPU_REQUEST_CORES, 4.0, MEMORY_BYTES, 400.0, MEMORY_REQUEST_BYTES, 2000.0,
                CPU_THROTTLE_RATIO, 0.0, OOM_EVENTS, oom && i == 10 ? 1.0 : 0.0))).toList();
    }
}
