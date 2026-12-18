package io.tracepulse.core.model;

import java.time.Instant;
import java.util.Map;

/**
 * Snapshot of a Kubernetes workload (e.g. Deployment) discovered in a cluster.
 */
public record WorkloadSummary(
        String uid,
        String namespace,
        String name,
        String kind,
        int desiredReplicas,
        int readyReplicas,
        int availableReplicas,
        String image,
        Map<String, String> labels,
        Instant updatedAt
) {
}
