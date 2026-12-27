package io.tracepulse.server.intelligence;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.kubernetes.SchedulingCapacity;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.ScalingMode;
import io.tracepulse.core.model.WorkloadSummary;
import io.tracepulse.core.scaling.ScalingPolicy;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.repository.WorkloadRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.AuditService;
import io.tracepulse.server.service.ScalingPolicyStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

@Service
public class PredictivePolicies {
    private static final Logger log = LoggerFactory.getLogger(PredictivePolicies.class);
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final WorkloadRepository workloads;
    private final HistoricalMetrics telemetry;
    private final ScalingPolicyStore locks;
    private final AuditService audit;
    private final boolean analyticsEnabled;
    private final boolean automationEnabled;
    private final AtomicBoolean evaluating = new AtomicBoolean();
    private final RowMapper<Entry> row = (rs, n) -> {
        String result = rs.getString("result");
        return new Entry(rs.getString("workload_id"), rs.getString("version"), rs.getString("bound_uid"),
                decode(rs.getString("configuration"), Config.class), result == null ? null : decode(result, Summary.class));
    };

    PredictivePolicies(JdbcTemplate jdbc, ObjectMapper json, WorkloadRepository workloads, HistoricalMetrics telemetry,
                       ScalingPolicyStore locks, AuditService audit,
                       @Value("${tracepulse.intelligence.enabled:true}") boolean analyticsEnabled,
                       @Value("${tracepulse.intelligence.predictive-automation-enabled:false}") boolean automationEnabled) {
        this.jdbc = jdbc;
        this.json = json;
        this.workloads = workloads;
        this.telemetry = telemetry;
        this.locks = locks;
        this.audit = audit;
        this.analyticsEnabled = analyticsEnabled;
        this.automationEnabled = automationEnabled;
    }

    View get(String workloadId) {
        var entry = entry(workloadId);
        return entry == null ? new View(null, null, automationEnabled)
                : new View(entry.config(), entry.result(), automationEnabled);
    }

    @Transactional
    public View save(AuthenticatedUser user, String workloadId, Config config) {
        if (!"ADMIN".equals(user.role())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only administrators can save predictive policies");
        }
        var workload = workloads.findOwned(workloadId, user.organizationId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Workload not found"));
        config.validate();
        if (config.automatic() && !automationEnabled) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Predictive execution is disabled by the server administrator");
        }
        locks.lockCluster(workload.getClusterId());
        if (!config.enabled()) {
            jdbc.update("DELETE FROM predictive_policies WHERE workload_id=?", workloadId);
        } else {
            String payload = json.valueToTree(config).toString();
            String version = UUID.randomUUID().toString();
            Timestamp due = Timestamp.from(Instant.now());
            if (jdbc.update("""
                    UPDATE predictive_policies SET configuration=?, version=?, next_evaluation=?,
                        evaluated_at=NULL, result=NULL, bound_uid=NULL WHERE workload_id=?
                    """, payload, version, due, workloadId) == 0) {
                jdbc.update("INSERT INTO predictive_policies(workload_id,configuration,version,next_evaluation) VALUES (?,?,?,?)",
                        workloadId, payload, version, due);
            }
        }
        audit.record(user.organizationId(), user.email(), "PREDICTIVE_POLICY_CHANGED", "WORKLOAD", workloadId,
                !config.enabled() ? "Disabled" : config.automatic() ? "Automatic" : "Recommend");
        return get(workloadId);
    }

    public Integer guardedTarget(String workload, ClusterEntity cluster, WorkloadSummary actual, ScalingPolicy reactive,
                                 Object kubernetes) {
        if (!analyticsEnabled || !automationEnabled || reactive.mode() != ScalingMode.AUTOMATIC
                || cluster.getMode() != ClusterMode.KUBERNETES || cluster.getAgentUrl() != null
                || !(kubernetes instanceof Fabric8KubernetesClusterClient client)
                || actual.uid() == null || actual.desiredReplicas() != actual.readyReplicas()) {
            return null;
        }
        var saved = entry(workload);
        if (saved == null || !saved.config().automatic() || saved.result() == null
                || !actual.uid().equals(saved.boundUid()) || saved.result().proposal() == null) {
            return null;
        }
        Instant now = Instant.now();
        var proposal = saved.result().proposal();
        if (!proposal.validUntil().isAfter(now) || proposal.recommendedScaleAt().isAfter(now.plusSeconds(15))
                || proposal.requestedReplicas() <= actual.desiredReplicas()) {
            return null;
        }
        try {
            int slots = SchedulingCapacity.additionalReplicas(client.kubernetesClient(), actual.namespace(), actual.name(),
                    actual.uid(), actual.desiredReplicas());
            return slots == 0 ? null : Math.min(proposal.requestedReplicas(), actual.desiredReplicas() + slots);
        } catch (RuntimeException ex) {
            log.warn("Predictive capacity check unavailable for workload {} ({})", workload, ex.getClass().getSimpleName());
            return null;
        }
    }

    @Scheduled(fixedDelayString = "${tracepulse.intelligence.predictive-poll-ms:5000}")
    void evaluateDue() {
        if (analyticsEnabled && evaluating.compareAndSet(false, true)) {
            Thread.startVirtualThread(() -> {
                try {
                    var now = Instant.now().truncatedTo(ChronoUnit.SECONDS);
                    var entries = jdbc.query("SELECT * FROM predictive_policies WHERE next_evaluation <= ? ORDER BY next_evaluation LIMIT 8",
                            row, Timestamp.from(now));
                    for (var entry : entries) {
                        evaluate(entry, now);
                    }
                } catch (RuntimeException ex) {
                    log.warn("Predictive policy worker deferred ({})", ex.getClass().getSimpleName());
                } finally {
                    evaluating.set(false);
                }
            });
        }
    }

    private void evaluate(Entry entry, Instant now) {
        int claimed = jdbc.update("""
                UPDATE predictive_policies SET next_evaluation=? WHERE workload_id=? AND version=? AND next_evaluation<=?
                """, Timestamp.from(now.plusSeconds(60)), entry.workload(), entry.version(), Timestamp.from(now));
        if (claimed == 0) {
            return;
        }
        var workload = workloads.findById(entry.workload()).orElse(null);
        if (workload == null) {
            return;
        }
        Summary result;
        try {
            Config config = entry.config();
            var window = new HistoricalMetrics.Window(now.minusSeconds(config.historyMinutes() * 60L), now, config.stepSeconds());
            var samples = telemetry.read(workload, window, ForecastAnalysis.SIGNALS);
            var evaluated = ForecastAnalysis.evaluate(samples, config.stepSeconds(), config.options(), Instant.now());
            result = new Summary(evaluated.status(), evaluated.explanation(), evaluated.proposal(), now);
        } catch (RuntimeException ex) {
            log.warn("Scheduled forecast unavailable for workload {} ({})", entry.workload(), ex.getClass().getSimpleName());
            result = new Summary("UNAVAILABLE", "Forecast data could not be read", null, now);
        }
        jdbc.update("""
                UPDATE predictive_policies SET evaluated_at=?,result=?,bound_uid=? WHERE workload_id=? AND version=?
                  AND (evaluated_at IS NULL OR evaluated_at < ?)
                """, Timestamp.from(now), json.valueToTree(result).toString(), workload.getUid(), entry.workload(),
                entry.version(), Timestamp.from(now));
    }

    private Entry entry(String workload) {
        return jdbc.query("SELECT * FROM predictive_policies WHERE workload_id=?", row, workload).stream().findFirst().orElse(null);
    }

    private <T> T decode(String encoded, Class<T> type) {
        try {
            return json.readValue(encoded, type);
        } catch (com.fasterxml.jackson.core.JsonProcessingException ex) {
            throw new IllegalStateException("Predictive policy could not be read", ex);
        }
    }

    public record Config(boolean enabled, boolean automatic, int historyMinutes, int stepSeconds, ForecastAnalysis.Options options) {
        void validate() {
            if (!enabled) {
                return;
            }
            if (stepSeconds < 15 || stepSeconds > 900 || options == null || historyMinutes > 28 * 1440 || historyMinutes < 30
                    || historyMinutes * 60 % stepSeconds != 0 || historyMinutes * 60 / stepSeconds >= 2017) {
                throw new IllegalArgumentException("Choose a 30 minute to 28 day history window and an aligned 15 to 900 second step");
            }
            options.validate(stepSeconds);
            if (historyMinutes * 60L < options.horizonMinutes() * 60L + 24L * stepSeconds) {
                throw new IllegalArgumentException("Forecast history must cover the horizon plus 24 observations");
            }
        }
    }

    record Summary(String status, String explanation, ForecastAnalysis.Proposal proposal, Instant evaluatedAt) {}
    record View(Config configuration, Summary latest, boolean automationEnabled) {}
    private record Entry(String workload, String version, String boundUid, Config config, Summary result) {}
}
