package io.tracepulse.server.intelligence;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
class AnalysisJobStore {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final RowMapper<Job> row = (rs, n) -> new Job(rs.getString("id"), rs.getString("organization_id"),
            rs.getString("cluster_id"), rs.getString("workload_id"), Kind.valueOf(rs.getString("kind")),
            Status.valueOf(rs.getString("status")), parse(rs.getString("configuration")), parse(rs.getString("result")),
            rs.getString("failure"), rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("updated_at").toInstant());

    AnalysisJobStore(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    private static final String SELECT = """
            SELECT j.*, w.cluster_id FROM intelligence_jobs j JOIN workloads w ON w.id = j.workload_id
            """;

    Job insert(String organization, String workload, Kind kind, Object configuration, Instant now) {
        String id = UUID.randomUUID().toString();
        jdbc.update("""
                INSERT INTO intelligence_jobs (id, organization_id, workload_id, kind, status, configuration,
                    created_at, updated_at) VALUES (?, ?, ?, ?, 'QUEUED', ?, ?, ?)
                """, id, organization, workload, kind.name(), json.valueToTree(configuration).toString(),
                Timestamp.from(now), Timestamp.from(now));
        return find(organization, id, kind).orElseThrow();
    }

    Optional<Job> find(String organization, String id, Kind kind) {
        return jdbc.query(SELECT + " WHERE j.organization_id = ? AND j.id = ? AND j.kind = ?",
                row, organization, id, kind.name()).stream().findFirst();
    }

    List<Job> list(String organization, String workload, Kind kind, int limit, int offset) {
        return jdbc.query(SELECT + """
                 WHERE j.organization_id = ? AND j.workload_id = ? AND j.kind = ?
                 ORDER BY j.created_at DESC, j.id DESC LIMIT ? OFFSET ?
                """, row, organization, workload, kind.name(), limit, offset);
    }

    boolean activeLimitReached(String organization, Instant minuteAgo) {
        Integer jobs = jdbc.queryForObject("""
                SELECT COUNT(*) FROM intelligence_jobs WHERE organization_id = ?
                AND (status IN ('QUEUED', 'RUNNING') OR created_at >= ?)
                """, Integer.class, organization, Timestamp.from(minuteAgo));
        return jobs != null && jobs >= 8;
    }

    void lockOrganization(String organization) {
        jdbc.queryForObject("SELECT id FROM organizations WHERE id = ? FOR UPDATE", String.class, organization);
    }

    List<Job> queued(int limit) {
        return jdbc.query(SELECT + " WHERE j.status = 'QUEUED' ORDER BY j.created_at, j.id LIMIT ?", row, limit);
    }

    boolean claim(String id, Instant now) {
        return jdbc.update("""
                UPDATE intelligence_jobs SET status = 'RUNNING', updated_at = ? WHERE id = ? AND status = 'QUEUED'
                """, Timestamp.from(now), id) == 1;
    }

    void finish(String id, Object result, String failure, Instant now) {
        jdbc.update("""
                UPDATE intelligence_jobs SET status = ?, result = ?, failure = ?, updated_at = ?
                WHERE id = ? AND status = 'RUNNING'
                """, failure == null ? Status.COMPLETE.name() : Status.FAILED.name(),
                result == null ? null : json.valueToTree(result).toString(), failure, Timestamp.from(now), id);
    }

    void expire(Instant now) {
        jdbc.update("""
                UPDATE intelligence_jobs SET status = 'FAILED', failure = 'Analysis worker timed out', updated_at = ?
                WHERE status = 'RUNNING' AND updated_at < ?
                """, Timestamp.from(now), Timestamp.from(now.minusSeconds(300)));
        jdbc.update("""
                UPDATE intelligence_jobs SET status = 'FAILED', failure = 'Analysis queue timed out', updated_at = ?
                WHERE status = 'QUEUED' AND created_at < ?
                """, Timestamp.from(now), Timestamp.from(now.minusSeconds(1800)));
        jdbc.update("""
                DELETE FROM intelligence_jobs WHERE status IN ('COMPLETE', 'FAILED') AND updated_at < ?
                """, Timestamp.from(now.minusSeconds(7 * 86400L)));
    }

    private JsonNode parse(String value) {
        try {
            return value == null ? null : json.readTree(value);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Persisted analysis could not be read", ex);
        }
    }

    enum Kind { SIMULATION, OPTIMIZATION, FORECAST, INVESTIGATION, RECOVERY }

    enum Status { QUEUED, RUNNING, COMPLETE, FAILED }

    record Job(String id, String organizationId, String clusterId, String workloadId, Kind kind,
               Status status, JsonNode configuration, JsonNode result, String failure, Instant createdAt, Instant updatedAt) {
        Info info() {
            return new Info(id, clusterId, workloadId, kind, status, configuration, failure, createdAt, updatedAt);
        }
    }

    record Info(String id, String clusterId, String workloadId, Kind kind, Status status,
                JsonNode configuration, String failure, Instant createdAt, Instant updatedAt) {}
}
