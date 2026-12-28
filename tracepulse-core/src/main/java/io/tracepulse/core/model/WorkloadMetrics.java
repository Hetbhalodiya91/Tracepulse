package io.tracepulse.core.model;

import java.time.Instant;

public record WorkloadMetrics(
        Instant timestamp, Double cpuPercent, Double memoryBytes,
        Double requestsPerSecond, Double p95LatencyMs, int desiredReplicas, int readyReplicas,
        Instant lastRequestCompletedAt, Instant requestScrapedAt, Instant cpuScrapedAt, Instant memoryScrapedAt
) {
    public WorkloadMetrics(Instant timestamp, Double cpuPercent, Double memoryBytes, Double requestsPerSecond,
                           Double p95LatencyMs, int desiredReplicas, int readyReplicas) {
        this(timestamp, cpuPercent, memoryBytes, requestsPerSecond, p95LatencyMs, desiredReplicas, readyReplicas,
                null, null, null, null);
    }
    public static WorkloadMetrics unavailable(Instant timestamp, int desired, int ready) {
        return new WorkloadMetrics(timestamp, null, null, null, null, desired, ready);
    }
}
