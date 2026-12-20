package io.tracepulse.server.service;

import io.tracepulse.core.model.AgentPolicySync;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.ClusterStatus;
import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.server.domain.ScalingEventEntity;
import io.tracepulse.server.intelligence.InfrastructureSnapshots;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.repository.ScalingEventRepository;
import io.tracepulse.server.repository.WorkloadRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;

@Service
public class AgentSyncService {
    private final SecureRandom random = new SecureRandom();
    private final ClusterRepository clusters;
    private final WorkloadRepository workloads;
    private final ClusterWorkloadService inventory;
    private final ScalingPolicyStore policies;
    private final LiveMetricsService metrics;
    private final ScalingEventRepository events;
    private final AuditService audit;
    private final DatabaseIncidents database;
    private final InfrastructureSnapshots infrastructure;

    public AgentSyncService(ClusterRepository clusters, WorkloadRepository workloads, ClusterWorkloadService inventory,
                            ScalingPolicyStore policies, LiveMetricsService metrics, ScalingEventRepository events,
                            AuditService audit, DatabaseIncidents database, InfrastructureSnapshots infrastructure) {
        this.clusters = clusters;
        this.workloads = workloads;
        this.inventory = inventory;
        this.policies = policies;
        this.metrics = metrics;
        this.events = events;
        this.audit = audit;
        this.database = database;
        this.infrastructure = infrastructure;
    }

    @Transactional
    public Enrollment rotateToken(AuthenticatedUser actor, String id) {
        if (!"ADMIN".equals(actor.role())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only organization administrators can enroll agents");
        }
        var cluster = clusters.findForUpdate(id).filter(match -> match.getOrganizationId().equals(actor.organizationId()))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster not found"));
        if (cluster.getMode() != ClusterMode.AGENT) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Select outbound agent mode when registering the cluster");
        }
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        cluster.setAgentTokenHash(hash(token));
        audit.record(actor.organizationId(), actor.email(), "AGENT_TOKEN_ROTATED", "CLUSTER", id, "Agent token issued");
        return new Enrollment(id, token);
    }

    @Transactional
    public List<AgentPolicySync.Policy> sync(String id, String token, AgentPolicySync.Report report) {
        var cluster = clusters.findForUpdate(id).orElseThrow(AgentSyncService::unauthorized);
        if (cluster.getMode() != ClusterMode.AGENT || token == null || cluster.getAgentTokenHash() == null
                || !MessageDigest.isEqual(cluster.getAgentTokenHash().getBytes(StandardCharsets.US_ASCII),
                hash(token).getBytes(StandardCharsets.US_ASCII))) {
            throw unauthorized();
        }
        if (report.heartbeat() == null || report.heartbeat().mode() != ClusterMode.KUBERNETES
                || report.heartbeat().status() == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A Kubernetes agent report is required");
        }
        inventory.ingestAgentHeartbeat(cluster, report.heartbeat());
        if (report.decisions() != null) {
            report.decisions().forEach(decision -> recordDecision(id, decision));
        }
        if (report.heartbeat().status() == ClusterStatus.CONNECTED && report.metrics() != null) {
            metrics.acceptMetrics(cluster, report.metrics());
        }
        if (report.heartbeat().status() == ClusterStatus.CONNECTED) {
            infrastructure.accept(id, report.infrastructure());
        }
        if (report.databaseHealth() != null) {
            database.acceptHealth(id, report.databaseHealth());
        }
        return policies.agentPolicies(id);
    }

    private void recordDecision(String clusterId, AgentPolicySync.Decision report) {
        var decision = report.evaluation();
        if (decision == null || decision.evaluatedAt() == null || decision.evaluatedAt().isAfter(Instant.now().plusSeconds(60))) {
            return;
        }
        var workload = workloads.findById(report.workloadId()).orElse(null);
        if (workload == null || !clusterId.equals(workload.getClusterId()) || policies.find(workload.getId()).isEmpty()
                || policies.hasDecisionAtOrAfter(workload.getId(), decision.evaluatedAt())) {
            return;
        }
        policies.record(workload.getId(), decision, ScalingEngine.State.empty());
        if ("APPLIED".equals(decision.action())) {
            events.save(new ScalingEventEntity(workload.getId(), clusterId, workload.getNamespace(), workload.getName(),
                    decision.currentReplicas(), decision.desiredReplicas(), "AUTOMATIC", "TracePulse agent", null));
        }
    }

    private static ResponseStatusException unauthorized() {
        return new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid cluster agent credentials");
    }

    private static String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    public record Enrollment(String clusterId, String token) {}
}
