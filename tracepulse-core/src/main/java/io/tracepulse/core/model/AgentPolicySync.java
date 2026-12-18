package io.tracepulse.core.model;

import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.core.scaling.ScalingPolicy;

import java.util.List;

public final class AgentPolicySync {
    private AgentPolicySync() {}

    public record Report(AgentHeartbeatPayload heartbeat, List<DeploymentMetrics> metrics, List<Decision> decisions,
                         DatabaseHealth databaseHealth, InfrastructureSnapshot infrastructure) {
        public Report(AgentHeartbeatPayload heartbeat, List<DeploymentMetrics> metrics, List<Decision> decisions,
                      DatabaseHealth databaseHealth) {
            this(heartbeat, metrics, decisions, databaseHealth, null);
        }
    }

    public record Decision(String workloadId, ScalingEngine.Decision evaluation) {}

    public record Policy(String workloadId, String namespace, String deploymentName, ScalingPolicy configuration) {}
}
