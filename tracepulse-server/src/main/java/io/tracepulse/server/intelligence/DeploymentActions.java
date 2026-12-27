package io.tracepulse.server.intelligence;

import io.fabric8.kubernetes.client.KubernetesClientException;
import io.tracepulse.agent.kubernetes.DeploymentRollouts;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.DatabaseHealth;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.AuditService;
import io.tracepulse.server.service.ClusterClientResolver;
import io.tracepulse.server.service.DatabaseIncidents;
import io.tracepulse.server.service.ScalingPolicyStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

import static io.tracepulse.server.intelligence.DeploymentActionStore.*;

@Service
class DeploymentActions {
    private static final Logger log = LoggerFactory.getLogger(DeploymentActions.class);
    private final DeploymentActionStore store;
    private final ScalingPolicyStore locks;
    private final AnalysisJobs jobs;
    private final InfrastructureSnapshots infrastructure;
    private final ClusterClientResolver clients;
    private final DatabaseIncidents database;
    private final RecoveryAdvisor recovery;
    private final ReleaseIntelligence releases;
    private final HistoricalMetrics telemetry;
    private final AuditService audit;
    private final TransactionTemplate transactions;
    private final boolean enabled;
    private final boolean automaticRecoveryEnabled;
    private final AtomicBoolean assessing = new AtomicBoolean();
    // Rotate through unresolved actions even when verification leaves their timestamps unchanged.
    private String lastPolledId = "";

    DeploymentActions(DeploymentActionStore store, ScalingPolicyStore locks, AnalysisJobs jobs,
                      InfrastructureSnapshots infrastructure, ClusterClientResolver clients, DatabaseIncidents database,
                      RecoveryAdvisor recovery, ReleaseIntelligence releases, HistoricalMetrics telemetry, AuditService audit, TransactionTemplate transactions,
                      @Value("${tracepulse.intelligence.rollouts-enabled:false}") boolean enabled,
                      @Value("${tracepulse.intelligence.automatic-recovery-enabled:false}") boolean automaticRecoveryEnabled) {
        this.store = store;
        this.locks = locks;
        this.jobs = jobs;
        this.infrastructure = infrastructure;
        this.clients = clients;
        this.database = database;
        this.recovery = recovery;
        this.releases = releases;
        this.telemetry = telemetry;
        this.audit = audit;
        this.transactions = transactions;
        this.enabled = enabled;
        this.automaticRecoveryEnabled = automaticRecoveryEnabled;
    }

    List<View> history(String organization, String workload) {
        jobs.ownedWorkload(organization, workload);
        return store.history(workload, organization).stream().map(Action::view).toList();
    }

    View request(AuthenticatedUser user, String workloadId, Request request) {
        requireAdmin(user);
        if (!enabled) {
            throw conflict("Deployment actions are disabled by the server administrator");
        }
        if (request.reason() == null || request.reason().isBlank() || request.reason().length() > 300
                || request.rollbackRevision() != null && request.rollbackRevision() < 1) {
            throw new IllegalArgumentException("Provide a reason of up to 300 characters and a positive rollback revision if applicable");
        }
        var workload = jobs.ownedWorkload(user.organizationId(), workloadId);
        var cluster = infrastructure.cluster(user.organizationId(), workload.getClusterId());
        var rollouts = rollouts(cluster);
        Long sourceRevision = null;
        if (request.rollbackRevision() != null) {
            var evaluated = releases.inspect(user.organizationId(), workload, 10, 5);
            if (!"REVIEW_SCHEMA_AND_OWNERSHIP".equals(evaluated.eligibility())
                    || !Objects.equals(request.rollbackRevision(), evaluated.lastKnownHealthyRevision())
                    || evaluated.release() == null || evaluated.release().revisions().stream()
                    .filter(io.tracepulse.core.model.InfrastructureSnapshot.Revision::current).noneMatch(revision ->
                            revision.createdAt() != null && revision.createdAt().isAfter(Instant.now().minusSeconds(1800)))) {
                throw conflict("Fresh release evidence does not support the requested rollback revision");
            }
            sourceRevision = evaluated.release().currentRevision();
        }
        Long evaluatedRevision = sourceRevision;
        return transactions.execute(tx -> {
            locks.lockCluster(cluster.getId());
            requireRecoveryWindow(workload.getId(), user.organizationId());
            if (store.hasOpen(workloadId) || store.cooldown(workloadId, Instant.now())) {
                throw conflict("A deployment action is already open, or the workload is in its rollout cooldown");
            }
            DeploymentRollouts.Candidate candidate;
            try {
                candidate = rollouts.inspect(workload.getNamespace(), workload.getName(), workload.getUid(),
                        request.rollbackRevision(), healthyDatabase(cluster), false);
            } catch (DeploymentRollouts.Held ex) {
                throw conflict(ex.getMessage());
            }
            if (request.rollbackRevision() != null && !Objects.equals(evaluatedRevision, candidate.revision())) {
                throw conflict("The release changed during assessment");
            }
            String id = UUID.randomUUID().toString();
            store.create(id, workloadId, workload.getUid(), candidate, request.rollbackRevision(), user.email(),
                    request.reason().trim(), Instant.now(), null);
            var saved = get(user.organizationId(), id);
            audit(saved, user.email(), Status.PENDING_APPROVAL, "Awaiting administrator approval");
            return saved.view();
        });
    }

    @Scheduled(fixedDelayString = "${tracepulse.intelligence.automatic-recovery-poll-ms:10000}")
    void assessRecoveries() {
        if (enabled && automaticRecoveryEnabled && assessing.compareAndSet(false, true)) {
            Thread.startVirtualThread(() -> {
                try {
                    Instant now = Instant.now().truncatedTo(ChronoUnit.SECONDS);
                    for (var due : recovery.due(now)) {
                        try {
                            if (recovery.claim(due, now)) {
                                assessRecovery(due, now);
                            }
                        } catch (DeploymentRollouts.Held | ResponseStatusException ex) {
                            log.debug("Automatic recovery held for workload {} ({})", due.workload(), ex.getMessage());
                        } catch (RuntimeException ex) {
                            log.warn("Automatic recovery assessment unavailable for workload {} ({})",
                                    due.workload(), ex.getClass().getSimpleName());
                        }
                    }
                } finally {
                    assessing.set(false);
                }
            });
        }
    }

    private void assessRecovery(RecoveryAdvisor.Assessment due, Instant now) {
        var workload = jobs.ownedWorkload(due.organization(), due.workload());
        if (store.hasOpen(due.workload()) || store.cooldown(due.workload(), now)) {
            return;
        }
        var window = new HistoricalMetrics.Window(now.minusSeconds(3600), now, 30);
        var result = recovery.evaluate(due.organization(), workload, telemetry, window, now);
        if (!"ESCALATE_PERSISTENT_FAILURE".equals(result.status())) {
            return;
        }
        transactions.executeWithoutResult(tx -> {
            locks.lockCluster(workload.getClusterId());
            var policy = recovery.policy(workload);
            if (!policy.configuration().automaticRestart() || !due.policyVersion().equals(policy.updatedAt())
                    || store.hasOpen(due.workload()) || store.cooldown(due.workload(), Instant.now())) {
                return;
            }
            requireRecoveryWindow(due.workload(), due.organization());
            var cluster = infrastructure.cluster(due.organization(), workload.getClusterId());
            var candidate = rollouts(cluster).inspect(workload.getNamespace(), workload.getName(), workload.getUid(),
                    null, healthyDatabase(cluster), true);
            String id = UUID.randomUUID().toString();
            String reason = "Persistent readiness loss and crash loops met the authorized recovery rule";
            store.create(id, due.workload(), workload.getUid(), candidate, null, "system", reason, Instant.now(), policy.updatedAt());
            audit(get(due.organization(), id), "system", Status.APPROVED, reason);
        });
    }

    View decide(AuthenticatedUser user, String id, Status decision) {
        requireAdmin(user);
        var action = get(user.organizationId(), id);
        return transactions.execute(tx -> {
            locks.lockCluster(action.clusterId());
            var actual = get(user.organizationId(), id);
            if (actual.status() == decision) {
                return actual.view();
            }
            boolean cancelApproved = decision == Status.CANCELLED && actual.status() == Status.APPROVED;
            if (!cancelApproved && actual.status() != Status.PENDING_APPROVAL) {
                throw conflict("The action is no longer awaiting a decision");
            }
            if (decision == Status.APPROVED) {
                if (!enabled || expired(actual)) {
                    throw conflict("The approval window is closed");
                }
                requireRecoveryWindow(actual.workloadId(), user.organizationId());
            }
            move(actual, decision, "Administrator " + decision.name().toLowerCase(java.util.Locale.ROOT),
                    user.email(), decision == Status.APPROVED ? user.email() : null);
            return get(user.organizationId(), id).view();
        });
    }

    @Scheduled(fixedDelayString = "${tracepulse.intelligence.rollout-interval-ms:5000}")
    void reconcile() {
        for (var action : store.pendingWork(lastPolledId)) {
            lastPolledId = action.id();
            try {
                reconcile(action);
            } catch (RuntimeException ex) {
                log.warn("Deployment action {} reconciliation deferred ({})", action.id(), ex.getClass().getSimpleName());
            }
        }
    }

    private void reconcile(Action action) {
        if (action.status() == Status.PENDING_APPROVAL || action.status() == Status.APPROVED && (!enabled || expired(action))) {
            transactions.executeWithoutResult(tx -> {
                locks.lockCluster(action.clusterId());
                move(action, Status.HELD, "The approval window expired or deployment actions are disabled", "system", null);
            });
            return;
        }
        if (action.status() == Status.APPROVED) {
            Boolean claimed = transactions.execute(tx -> {
                locks.lockCluster(action.clusterId());
                return move(action, Status.DISPATCHING, "Kubernetes mutation claimed once", "system", null);
            });
            if (Boolean.TRUE.equals(claimed)) {
                dispatch(action);
            }
        } else {
            verify(action);
        }
    }

    private void dispatch(Action action) {
        transactions.executeWithoutResult(tx -> {
            locks.lockCluster(action.clusterId());
            var claimed = get(action.organization(), action.id());
            if (claimed.status() != Status.DISPATCHING || claimed.updatedAt().isBefore(Instant.now().minusSeconds(20))) {
                return;
            }
            var cluster = infrastructure.cluster(action.organization(), action.clusterId());
            try {
                if (expired(claimed)) {
                    throw conflict("The approval window expired before dispatch");
                }
                requireRecoveryWindow(action.workloadId(), action.organization());
                boolean automatic = claimed.automaticAuthorizationAt() != null;
                if (automatic) {
                    var policy = recovery.policy(jobs.ownedWorkload(action.organization(), action.workloadId()));
                    if (!automaticRecoveryEnabled || !policy.configuration().automaticRestart()
                            || !claimed.automaticAuthorizationAt().equals(policy.updatedAt())) {
                        throw conflict("The recovery authorization changed before dispatch");
                    }
                }
                rollouts(cluster).apply(action.namespace(), action.deployment(), action.uid(), action.source(),
                        action.id(), action.rollbackRevision(), healthyDatabase(cluster), automatic);
                move(claimed, Status.VERIFYING, "Kubernetes accepted the template update", "system", null);
            } catch (DeploymentRollouts.Held | ResponseStatusException ex) {
                String detail = ex instanceof ResponseStatusException response ? response.getReason() : ex.getMessage();
                move(claimed, Status.HELD, detail, "system", null);
            } catch (KubernetesClientException ex) {
                if (ex.getCode() == 403 || ex.getCode() == 409 || ex.getCode() == 422) {
                    move(claimed, Status.HELD, "Kubernetes rejected the guarded template update", "system", null);
                } else {
                    move(claimed, Status.VERIFYING, "Kubernetes response uncertain. Verifying without a second write", "system", null);
                }
            }
        });
    }

    private void verify(Action action) {
        if (action.status() == Status.DISPATCHING && action.updatedAt().isAfter(Instant.now().minusSeconds(25))) {
            return;
        }
        transactions.executeWithoutResult(tx -> {
            locks.lockCluster(action.clusterId());
            if (action.dispatchedAt().isBefore(Instant.now().minusSeconds(600))) {
                move(action, Status.FAILED, "Timed out waiting for the marked rollout to become available", "system", null);
                return;
            }
            var cluster = infrastructure.cluster(action.organization(), action.clusterId());
            try {
                var state = rollouts(cluster).observe(action.namespace(), action.deployment(), action.uid(), action.generation(), action.id());
                if (state.failed()) {
                    move(action, Status.FAILED, "Kubernetes reported rollout failure or the rollout was superseded", "system", null);
                } else if (state.available() && (action.rollbackRevision() == null || healthyTraffic(action))) {
                    String detail = "Verified " + state.ready() + " updated and available replicas";
                    move(action, Status.SUCCEEDED, action.rollbackRevision() == null ? detail : detail + " and healthy HTTP traffic",
                            "system", null);
                }
            } catch (DeploymentRollouts.Held ex) {
                move(action, Status.FAILED, ex.getMessage(), "system", null);
            }
        });
    }

    private boolean healthyTraffic(Action action) {
        Instant end = Instant.now().truncatedTo(ChronoUnit.SECONDS);
        Instant start = end.minusSeconds(90);
        if (start.isBefore(action.dispatchedAt())) {
            return false;
        }
        var workload = jobs.ownedWorkload(action.organization(), action.workloadId());
        var requests = HistoricalMetrics.Signal.REQUESTS_PER_SECOND;
        var errors = HistoricalMetrics.Signal.ERROR_RATIO;
        var samples = telemetry.read(workload, new HistoricalMetrics.Window(start, end, 30), Set.of(requests, errors));
        return samples.subList(samples.size() - 3, samples.size()).stream().allMatch(point ->
                point.value(requests) != null && point.value(requests) > 0
                        && point.value(errors) != null && point.value(errors) < 0.02);
    }

    private void requireRecoveryWindow(String workload, String organization) {
        var config = recovery.policy(jobs.ownedWorkload(organization, workload)).configuration();
        if (config.paused() || config.inMaintenance(Instant.now())) {
            throw conflict("Workload recovery is paused or in a maintenance window");
        }
    }

    private boolean healthyDatabase(ClusterEntity cluster) {
        var health = database.health(cluster.getOrganizationId(), cluster.getId());
        if (health.status() == DatabaseHealth.Status.UNCONFIGURED) {
            return false;
        }
        if (health.status() != DatabaseHealth.Status.HEALTHY || health.observedAt() == null
                || health.observedAt().isBefore(Instant.now().minusSeconds(90))) {
            throw conflict("Deployment actions require fresh healthy database telemetry");
        }
        return true;
    }

    private DeploymentRollouts rollouts(ClusterEntity cluster) {
        if (cluster.getMode() != ClusterMode.KUBERNETES || cluster.getAgentUrl() != null
                || !(clients.resolve(cluster) instanceof Fabric8KubernetesClusterClient client)) {
            throw conflict("Deployment actions require a direct Kubernetes registration");
        }
        return new DeploymentRollouts(client);
    }

    private Action get(String organization, String id) {
        return store.owned(id, organization).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Action not found"));
    }

    private boolean move(Action action, Status state, String detail, String actor, String approver) {
        if (!store.transition(action, state, detail, approver, Instant.now())) {
            return false;
        }
        audit(action, actor, state, detail);
        return true;
    }

    private void audit(Action action, String actor, Status state, String detail) {
        audit.record(action.organization(), actor, "DEPLOYMENT_ACTION_" + state.name(), "DEPLOYMENT_ACTION",
                action.id(), action.workloadId() + " " + detail);
    }

    private static boolean expired(Action action) {
        return !action.requestedAt().plusSeconds(300).isAfter(Instant.now());
    }

    private static void requireAdmin(AuthenticatedUser user) {
        if (!"ADMIN".equals(user.role())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only organization administrators can authorize deployment actions");
        }
    }

    private static ResponseStatusException conflict(String message) {
        return new ResponseStatusException(HttpStatus.CONFLICT, message);
    }

    record Request(String reason, Long rollbackRevision) {}
}
