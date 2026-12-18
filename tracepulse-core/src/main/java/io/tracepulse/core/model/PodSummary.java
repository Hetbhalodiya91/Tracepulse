package io.tracepulse.core.model;

/**
 * Snapshot of an individual pod belonging to a workload.
 */
public record PodSummary(
        String name,
        String namespace,
        String phase,
        boolean ready,
        int restarts,
        String nodeName,
        String podIp
) {
}
