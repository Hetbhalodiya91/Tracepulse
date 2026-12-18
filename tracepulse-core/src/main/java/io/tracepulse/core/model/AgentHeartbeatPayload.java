package io.tracepulse.core.model;

import java.time.Instant;
import java.util.List;

/**
 * Heartbeat and workload discovery payload sent by tracepulse-agent to tracepulse-server.
 */
public record AgentHeartbeatPayload(
        String agentId,
        String clusterName,
        ClusterMode mode,
        ClusterStatus status,
        String kubernetesVersion,
        List<WorkloadSummary> workloads,
        Instant reportedAt
) {
}
