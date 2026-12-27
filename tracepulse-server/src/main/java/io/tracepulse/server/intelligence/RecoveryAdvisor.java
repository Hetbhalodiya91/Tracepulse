package io.tracepulse.server.intelligence;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.tracepulse.core.model.DatabaseHealth;
import io.tracepulse.server.domain.WorkloadEntity;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.AuditService;
import io.tracepulse.server.service.DatabaseIncidents;
import io.tracepulse.server.service.ScalingPolicyStore;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.EnumSet;
import java.util.List;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;

@Service
class RecoveryAdvisor {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final ScalingPolicyStore coordination;
    private final AuditService audit;
    private final DatabaseIncidents incidents;

    RecoveryAdvisor(JdbcTemplate jdbc, ObjectMapper json, ScalingPolicyStore coordination, AuditService audit,
                    DatabaseIncidents incidents) {
        this.jdbc = jdbc;
        this.json = json;
        this.coordination = coordination;
        this.audit = audit;
        this.incidents = incidents;
    }

    Stored policy(WorkloadEntity workload) {
        return jdbc.query("SELECT configuration, updated_at FROM recovery_policies WHERE workload_id = ?", (rs, row) -> {
            try {
                return new Stored(json.readValue(rs.getString(1), Policy.class), rs.getTimestamp(2).toInstant());
            } catch (com.fasterxml.jackson.core.JsonProcessingException ex) {
                throw new IllegalStateException("Recovery policy could not be read", ex);
            }
        }, workload.getId()).stream().findFirst().orElse(new Stored(new Policy(false, 300, null, null), null));
    }

    @Transactional
    public Stored save(AuthenticatedUser user, WorkloadEntity workload, Policy policy) {
        if (!"ADMIN".equals(user.role())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only organization administrators can update recovery policies");
        }
        policy.validate();
        coordination.lockCluster(workload.getClusterId());
        Instant now = Instant.now();
        String encoded = json.valueToTree(policy).toString();
        Timestamp next = policy.automaticRestart() && !policy.paused() ? Timestamp.from(now) : null;
        if (jdbc.update("UPDATE recovery_policies SET configuration = ?, updated_at = ?, next_assessment = ? WHERE workload_id = ?",
                encoded, Timestamp.from(now), next, workload.getId()) == 0) {
            jdbc.update("INSERT INTO recovery_policies (workload_id, configuration, updated_at, next_assessment) VALUES (?, ?, ?, ?)",
                    workload.getId(), encoded, Timestamp.from(now), next);
        }
        audit.record(user.organizationId(), user.email(), "RECOVERY_POLICY_SAVED", "WORKLOAD", workload.getId(),
                policy.paused() ? "Recovery paused" : policy.automaticRestart() ? "Guarded automatic restart authorized"
                        : "Recovery recommendation policy updated");
        return new Stored(policy, now);
    }

    List<Assessment> due(Instant now) {
        return jdbc.query("""
                SELECT p.workload_id,c.organization_id,p.updated_at FROM recovery_policies p
                JOIN workloads w ON p.workload_id=w.id JOIN clusters c ON c.id=w.cluster_id
                WHERE p.next_assessment <= ? AND c.mode='KUBERNETES' AND c.agent_url IS NULL
                ORDER BY p.next_assessment LIMIT 8
                """, (rs, index) -> new Assessment(rs.getString(1), rs.getString(2), rs.getTimestamp(3).toInstant()),
                Timestamp.from(now));
    }

    boolean claim(Assessment due, Instant now) {
        return jdbc.update("""
                UPDATE recovery_policies SET next_assessment=? WHERE workload_id=? AND updated_at=? AND next_assessment<=?
                """, Timestamp.from(now.plusSeconds(60)), due.workload(), Timestamp.from(due.policyVersion()), Timestamp.from(now)) == 1;
    }

    record Assessment(String workload, String organization, Instant policyVersion) {}

    Result evaluate(String organization, WorkloadEntity workload, HistoricalMetrics history,
                    HistoricalMetrics.Window window, Instant now) {
        var policy = policy(workload);
        if (policy.configuration().paused() || policy.configuration().inMaintenance(now)) {
            return new Result("PAUSED", "Recovery recommendations are paused or the workload is in a maintenance window.",
                    policy, List.of(), null);
        }
        var samples = history.read(workload, window, EnumSet.of(READY_REPLICAS, DESIRED_REPLICAS, CRASH_LOOP_PODS,
                POD_RESTARTS, CONTROLLER_CONFLICT, DB_SATURATED, ROLLOUT_FAILED, REQUESTS_PER_SECOND, P95_LATENCY_MS));
        return assess(policy, samples, incidents.health(organization, workload.getClusterId()), now);
    }

    static Result assess(Stored stored, List<HistoricalMetrics.Sample> samples, DatabaseHealth db, Instant now) {
        var current = samples.getLast();
        if (current.timestamp().isBefore(now.minusSeconds(90)) || current.value(READY_REPLICAS) == null
                || current.value(DESIRED_REPLICAS) == null || current.value(CRASH_LOOP_PODS) == null) {
            return new Result("TELEMETRY_UNAVAILABLE", "Recent readiness and crash-loop evidence is required.", stored, samples, db.status().name());
        }
        Instant first = current.timestamp();
        int crashObservations = 0;
        boolean restarted = false;
        for (var sample : samples.reversed()) {
            if (!readinessLoss(sample)) {
                break;
            }
            first = sample.timestamp();
            if (sample.value(CRASH_LOOP_PODS) != null && sample.value(CRASH_LOOP_PODS) > 0) {
                crashObservations++;
            }
            if (sample.value(POD_RESTARTS) != null && sample.value(POD_RESTARTS) > 0) {
                restarted = true;
            }
        }
        if (first.plusSeconds(stored.configuration().persistentSeconds()).isAfter(current.timestamp())
                || crashObservations == 0 || (crashObservations < 2 && !restarted)) {
            return new Result("OBSERVING", "The workload has no persistent crash loop with reduced readiness in the selected window.",
                    stored, samples, db.status().name());
        }
        if (db.status() == DatabaseHealth.Status.DEGRADED || db.status() == DatabaseHealth.Status.UNREACHABLE
                || Double.valueOf(1).equals(current.value(DB_SATURATED))) {
            return new Result("ESCALATE_DATABASE", "Inspect the database incident before restarting application pods.",
                    stored, samples, db.status().name());
        }
        if (Double.valueOf(1).equals(current.value(CONTROLLER_CONFLICT)) || Double.valueOf(1).equals(current.value(ROLLOUT_FAILED))) {
            return new Result("ESCALATE_CONTROLLER", "Review the active controller or rollout failure before considering a restart.",
                    stored, samples, db.status().name());
        }
        return new Result("ESCALATE_PERSISTENT_FAILURE",
                "The crash loop persisted beyond the configured threshold. Review pod events and evaluate a controlled restart with the workload owner.",
                stored, samples, db.status().name());
    }

    private static boolean readinessLoss(HistoricalMetrics.Sample sample) {
        var ready = sample.value(READY_REPLICAS);
        var desired = sample.value(DESIRED_REPLICAS);
        return ready != null && desired != null && ready < desired;
    }

    public record Policy(boolean paused, int persistentSeconds, LocalTime maintenanceStartUtc, LocalTime maintenanceEndUtc,
                         boolean automaticRestart) {
        Policy(boolean paused, int persistentSeconds, LocalTime maintenanceStartUtc, LocalTime maintenanceEndUtc) {
            this(paused, persistentSeconds, maintenanceStartUtc, maintenanceEndUtc, false);
        }
        void validate() {
            if (persistentSeconds < 60 || persistentSeconds > 3600
                    || (maintenanceStartUtc == null) != (maintenanceEndUtc == null)
                    || maintenanceStartUtc != null && maintenanceStartUtc.equals(maintenanceEndUtc)) {
                throw new IllegalArgumentException("Set failure persistence from 60 to 3600 seconds and a valid optional UTC maintenance window");
            }
        }

        boolean inMaintenance(Instant now) {
            if (maintenanceStartUtc == null) {
                return false;
            }
            LocalTime time = now.atOffset(ZoneOffset.UTC).toLocalTime();
            boolean afterStart = !time.isBefore(maintenanceStartUtc);
            boolean beforeEnd = time.isBefore(maintenanceEndUtc);
            return maintenanceStartUtc.isBefore(maintenanceEndUtc) ? afterStart && beforeEnd : afterStart || beforeEnd;
        }
    }

    public record Stored(Policy configuration, Instant updatedAt) {}
    public record Result(String status, String recommendation, Stored policy, List<HistoricalMetrics.Sample> timeline,
                         String databaseStatus) {}
}
