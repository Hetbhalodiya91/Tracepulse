package io.tracepulse.server.intelligence;

import io.tracepulse.agent.kubernetes.DeploymentRollouts;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;

@Repository
public class DeploymentActionStore {
    private static final String SELECT = """
            SELECT a.*, c.organization_id, w.cluster_id, w.namespace, w.name AS deployment_name
            FROM deployment_actions a JOIN workloads w ON a.workload_id=w.id JOIN clusters c ON w.cluster_id=c.id
            """;
    private static final String ACTIVE = "('PENDING_APPROVAL','APPROVED','DISPATCHING','VERIFYING')";
    private static final RowMapper<Action> ROW = (rs, n) -> {
        Timestamp dispatched = rs.getTimestamp("dispatched_at");
        Timestamp automatic = rs.getTimestamp("automatic_authorization_at");
        return new Action(rs.getString("id"), rs.getString("workload_id"), rs.getString("organization_id"),
                rs.getString("cluster_id"), rs.getString("namespace"), rs.getString("deployment_name"),
                rs.getString("workload_uid"), rs.getLong("deployment_generation"),
                rs.getObject("source_revision", Long.class), rs.getObject("rollback_revision", Long.class),
                Status.valueOf(rs.getString("status")), rs.getString("request_reason"), rs.getString("requested_by"),
                rs.getString("approved_by"), rs.getString("detail"), rs.getTimestamp("requested_at").toInstant(),
                rs.getTimestamp("updated_at").toInstant(), dispatched == null ? null : dispatched.toInstant(),
                automatic == null ? null : automatic.toInstant());
    };

    private final JdbcTemplate jdbc;

    DeploymentActionStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    void create(String id, String workload, String uid, DeploymentRollouts.Candidate source, Long targetRevision,
                String user, String reason, Instant now, Instant automaticAuthorization) {
        jdbc.update("""
                INSERT INTO deployment_actions(id,workload_id,workload_uid,deployment_generation,source_revision,rollback_revision,
                    status,request_reason,requested_by,detail,requested_at,updated_at,approved_by,automatic_authorization_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """, id, workload, uid, source.generation(), source.revision(), targetRevision,
                automaticAuthorization == null ? Status.PENDING_APPROVAL.name() : Status.APPROVED.name(), reason, user,
                automaticAuthorization == null ? "Awaiting administrator approval" : "Authorized by workload recovery policy",
                Timestamp.from(now), Timestamp.from(now), automaticAuthorization == null ? null : "recovery policy",
                automaticAuthorization == null ? null : Timestamp.from(automaticAuthorization));
    }

    Optional<Action> owned(String id, String organization) {
        return jdbc.query(SELECT + " WHERE a.id=? AND c.organization_id=?", ROW, id, organization).stream().findFirst();
    }

    List<Action> history(String workload, String organization) {
        return jdbc.query(SELECT + " WHERE a.workload_id=? AND c.organization_id=? ORDER BY a.requested_at DESC LIMIT 50",
                ROW, workload, organization);
    }

    List<Action> pendingWork(String afterId) {
        return jdbc.query(SELECT + """
                 WHERE a.status IN ('APPROVED','DISPATCHING','VERIFYING')
                 OR (a.status='PENDING_APPROVAL' AND a.requested_at < ?)
                 ORDER BY CASE WHEN a.id > ? THEN 0 ELSE 1 END, a.id LIMIT 24
                """, ROW, Timestamp.from(Instant.now().minusSeconds(300)), afterId);
    }

    boolean hasOpen(String workload) {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM deployment_actions WHERE workload_id=? "
                + "AND status IN " + ACTIVE + ")", Boolean.class, workload));
    }

    public boolean blocksScaling(String workload) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM deployment_actions WHERE workload_id=?
                    AND status IN ('APPROVED','DISPATCHING','VERIFYING'))
                """, Boolean.class, workload));
    }

    boolean cooldown(String workload, Instant now) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM deployment_actions WHERE workload_id=? AND dispatched_at >= ?)
                OR (SELECT COUNT(*) FROM deployment_actions WHERE workload_id=? AND dispatched_at >= ?) >= 2
                """, Boolean.class, workload, Timestamp.from(now.minusSeconds(1800)), workload,
                Timestamp.from(now.minusSeconds(86400))));
    }

    boolean transition(Action action, Status next, String detail, String approver, Instant now) {
        return jdbc.update("""
                UPDATE deployment_actions SET status=?, detail=?, updated_at=?, approved_by=COALESCE(?,approved_by),
                  dispatched_at=COALESCE(?,dispatched_at) WHERE id=? AND status=?
                """, next.name(), detail, Timestamp.from(now), approver,
                next == Status.DISPATCHING ? Timestamp.from(now) : null, action.id(), action.status().name()) == 1;
    }

    enum Status { PENDING_APPROVAL, APPROVED, DISPATCHING, VERIFYING, SUCCEEDED, FAILED, HELD, REJECTED, CANCELLED }

    record Action(String id, String workloadId, String organization, String clusterId, String namespace,
                  String deployment, String uid, long generation, Long sourceRevision, Long rollbackRevision,
                  Status status, String reason, String requestedBy, String approvedBy, String detail,
                  Instant requestedAt, Instant updatedAt, Instant dispatchedAt, Instant automaticAuthorizationAt) {
        DeploymentRollouts.Candidate source() {
            return new DeploymentRollouts.Candidate(generation, sourceRevision);
        }

        View view() {
            return new View(id, workloadId, rollbackRevision == null ? "RESTART" : "ROLLBACK", sourceRevision,
                    rollbackRevision, status, reason, requestedBy, approvedBy, detail, requestedAt, updatedAt);
        }
    }

    record View(String id, String workloadId, String type, Long sourceRevision, Long rollbackRevision, Status status,
                String reason, String requestedBy, String approvedBy, String detail, Instant requestedAt, Instant updatedAt) {}
}
