package io.tracepulse.core.model;

import java.time.Instant;

/**
 * Outcome of executing a workload scale operation against Kubernetes or the simulator.
 */
public record ScaleResult(
        String namespace,
        String workloadName,
        int previousReplicas,
        int desiredReplicas,
        int readyReplicas,
        boolean success,
        String message,
        Instant executedAt
) {
}
