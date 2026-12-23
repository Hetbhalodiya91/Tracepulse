package io.tracepulse.server.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.core.scaling.ScalingPolicy;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public class ScalingPolicyStore {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final RowMapper<Stored> row;

    public ScalingPolicyStore(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
        row = (result, index) -> new Stored(result.getString("workload_id"),
                decode(result.getString("configuration"), ScalingPolicy.class),
                decode(result.getString("evaluation_state"), ScalingEngine.State.class),
                result.getTimestamp("updated_at").toInstant(),
                result.getString("policy_window") == null ? null : decode(result.getString("policy_window"), Window.class));
    }

    public Optional<Stored> find(String workloadId) {
        return jdbc.query("SELECT * FROM scaling_policies WHERE workload_id = ?", row, workloadId).stream().findFirst();
    }

    public List<Stored> list(String organization) {
        return jdbc.query("""
                SELECT p.* FROM scaling_policies p JOIN workloads w ON w.id = p.workload_id
                JOIN clusters c ON c.id = w.cluster_id WHERE c.organization_id = ? ORDER BY p.updated_at DESC
                """, row, organization);
    }

    public List<String> workloadIds() {
        return jdbc.queryForList("SELECT workload_id FROM scaling_policies", String.class);
    }

    public List<io.tracepulse.core.model.AgentPolicySync.Policy> agentPolicies(String clusterId) {
        return jdbc.query("""
                SELECT p.workload_id, w.namespace, w.name, p.configuration FROM scaling_policies p
                JOIN workloads w ON w.id = p.workload_id WHERE w.cluster_id = ?
                """, (result, index) -> new io.tracepulse.core.model.AgentPolicySync.Policy(result.getString(1),
                result.getString(2), result.getString(3), decode(result.getString(4), ScalingPolicy.class)), clusterId);
    }

    public boolean hasDecisionAtOrAfter(String workloadId, Instant evaluatedAt) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM scaling_decisions WHERE workload_id = ? AND evaluated_at >= ?)
                """, Boolean.class, workloadId, Timestamp.from(evaluatedAt)));
    }

    public void lockCluster(String clusterId) {
        jdbc.queryForObject("SELECT id FROM clusters WHERE id = ? FOR UPDATE", String.class, clusterId);
    }

    public Stored save(String workloadId, ScalingPolicy policy) {
        Instant now = Instant.now();
        var previous = find(workloadId);
        // Policy edits restart stabilization, but preserve the rolling rate limit.
        var state = new ScalingEngine.State(null, null, 0, previous
                .map(Stored::state).map(ScalingEngine.State::changes).orElse(List.of()));
        String config = encode(policy);
        String evaluationState = encode(state);
        if (previous.isPresent()) {
            jdbc.update("""
                    UPDATE scaling_policies SET configuration = ?, evaluation_state = ?, updated_at = ?
                    WHERE workload_id = ?
                    """, config, evaluationState, Timestamp.from(now), workloadId);
        } else {
            jdbc.update("""
                    INSERT INTO scaling_policies (workload_id, configuration, evaluation_state, updated_at)
                    VALUES (?, ?, ?, ?)
                    """, workloadId, config, evaluationState, Timestamp.from(now));
        }
        return new Stored(workloadId, policy, state, now, previous.map(Stored::window).orElse(null));
    }

    public void remove(String workloadId) {
        jdbc.update("DELETE FROM scaling_policies WHERE workload_id = ?", workloadId);
    }

    public void record(String workloadId, ScalingEngine.Decision decision, ScalingEngine.State state) {
        jdbc.update("UPDATE scaling_policies SET evaluation_state = ? WHERE workload_id = ?", encode(state), workloadId);
        jdbc.update("INSERT INTO scaling_decisions (id, workload_id, evaluation, evaluated_at) VALUES (?, ?, ?, ?)",
                UUID.randomUUID().toString(), workloadId, encode(decision), Timestamp.from(decision.evaluatedAt()));
    }

    public List<ScalingEngine.Decision> decisions(String workloadId) {
        return recentDecisions(workloadId, 100);
    }

    public Optional<ScalingEngine.Decision> latestDecision(String workloadId) {
        return recentDecisions(workloadId, 1).stream().findFirst();
    }

    private List<ScalingEngine.Decision> recentDecisions(String workloadId, int limit) {
        return jdbc.query("""
                SELECT evaluation FROM scaling_decisions WHERE workload_id = ?
                ORDER BY evaluated_at DESC LIMIT ?
                """, (result, index) -> decode(result.getString(1), ScalingEngine.Decision.class), workloadId, limit);
    }

    private String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Could not serialize scaling data", ex);
        }
    }

    private <T> T decode(String value, Class<T> type) {
        try {
            return json.readValue(value, type);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Could not read scaling data", ex);
        }
    }

    public record Stored(String workloadId, ScalingPolicy policy, ScalingEngine.State state, Instant updatedAt, Window window) {}

    public record Window(Instant start, Instant end, Integer minimum) {
        public ScalingPolicy apply(ScalingPolicy policy, Instant now) {
            if (now.isBefore(start) || !now.isBefore(end)) return policy;
            return new ScalingPolicy(minimum == null ? io.tracepulse.core.model.ScalingMode.PAUSED : policy.mode(),
                    minimum == null ? policy.minReplicas() : Math.max(policy.minReplicas(), Math.min(minimum, policy.maxReplicas())),
                    policy.maxReplicas(), policy.targetCpuPercent(), policy.targetRequestsPerSecondPerPod(),
                    policy.targetMemoryBytesPerPod(), policy.scaleUpStabilizationSeconds(),
                    policy.scaleDownStabilizationSeconds(), policy.maxPodsPerMinute(), policy.connectionsPerPod());
        }
    }

    public void setWindow(String id, Window window) {
        jdbc.update("UPDATE scaling_policies SET policy_window = ? WHERE workload_id = ?",
                window == null ? null : encode(window), id);
    }
}
