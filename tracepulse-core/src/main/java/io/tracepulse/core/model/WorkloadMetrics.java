package io.tracepulse.core.model;

import java.time.Instant;

public record WorkloadMetrics(
        Instant timestamp, Double cpuPercent, Double memoryBytes,
        Double requestsPerSecond, Double p95LatencyMs, int desiredReplicas, int readyReplicas
) {
    public static WorkloadMetrics unavailable(Instant timestamp, int desired, int ready) {
        return new WorkloadMetrics(timestamp, null, null, null, null, desired, ready);
    }
}
