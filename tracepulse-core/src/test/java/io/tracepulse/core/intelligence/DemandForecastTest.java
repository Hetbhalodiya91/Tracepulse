package io.tracepulse.core.intelligence;

import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.stream.IntStream;

import static io.tracepulse.core.intelligence.DemandForecast.Method.*;
import static org.junit.jupiter.api.Assertions.*;

class DemandForecastTest {
    private static final Instant START = Instant.parse("2026-03-01T00:00:00Z");

    @Test
    void forecastResumesAfterACollectionGapOnceRecentCoverageIsSufficient() {
        var early = new DemandForecast.Observation(START, 500);
        var resumed = java.util.stream.Stream.concat(java.util.stream.Stream.of(early),
                IntStream.range(0, 12).mapToObj(i -> new DemandForecast.Observation(START.plusSeconds(3600 + i * 60L), 50)))
                .toList();
        Instant now = resumed.getLast().at();
        assertTrue(DemandForecast.project(resumed.subList(0, 11), now.minusSeconds(120), now, 60, EXPONENTIAL).isEmpty());
        assertEquals(50, DemandForecast.project(resumed, now, now.plusSeconds(900), 60, EXPONENTIAL).orElseThrow());
    }

    @Test
    void statisticalProvidersExcludeSamplesAfterForecastOrigin() {
        var baseline = IntStream.rangeClosed(0, 29).mapToObj(i -> new DemandForecast.Observation(START.plusSeconds(i * 60L), 100 + i)).toList();
        var withFuture = java.util.stream.Stream.concat(baseline.stream(),
                java.util.stream.Stream.of(new DemandForecast.Observation(START.plusSeconds(1800), 10000))).toList();
        var origin = START.plusSeconds(1740);
        var target = origin.plusSeconds(900);
        for (var provider : List.of(MOVING_AVERAGE, EXPONENTIAL, TREND)) {
            assertEquals(DemandForecast.project(baseline, origin, target, 60, provider),
                    DemandForecast.project(withFuture, origin, target, 60, provider));
        }
        assertEquals(144, DemandForecast.project(baseline, origin, target, 60, TREND).orElseThrow(), 0.001);
        assertTrue(DemandForecast.project(baseline, origin.plusSeconds(600), target, 60, EXPONENTIAL).isEmpty());
    }

    @Test
    void forecastsSeasonalSpikeAndReportsOutOfSampleError() {
        var history = IntStream.range(0, 7 * 24 * 4).mapToObj(i ->
                new DemandForecast.Observation(START.plusSeconds(i * 900L), i % 96 == 0 ? 120 : 40)).toList();
        var origin = history.getLast().at();
        assertEquals(120, DemandForecast.project(history, origin, origin.plusSeconds(900), 900, SEASONAL).orElseThrow());
        var accuracy = DemandForecast.backtest(history, 900, 900, SEASONAL);
        assertTrue(accuracy.reliable());
        assertEquals(0.0, accuracy.meanAbsoluteError());
        assertTrue(DemandForecast.project(history.subList(0, 24), history.get(23).at(), history.get(24).at(), 900, SEASONAL).isEmpty());
    }
}
