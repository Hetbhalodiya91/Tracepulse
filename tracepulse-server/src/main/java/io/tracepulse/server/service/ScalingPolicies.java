package io.tracepulse.server.service;

import io.tracepulse.agent.kubernetes.KubernetesClusterClient;
import io.tracepulse.core.model.ScalingMode;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.WorkloadSummary;
import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.core.scaling.ScalingPolicy;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.domain.ScalingEventEntity;
import io.tracepulse.server.domain.WorkloadEntity;
import io.tracepulse.server.intelligence.DeploymentActionStore;
import io.tracepulse.server.intelligence.PredictivePolicies;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.repository.ScalingEventRepository;
import io.tracepulse.server.repository.WorkloadRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.List;

@Service
public class ScalingPolicies {
    private static final Logger log = LoggerFactory.getLogger(ScalingPolicies.class);
    private final ScalingPolicyStore store;
    private final LiveMetricsService metrics;
    private final ClusterWorkloadService inventory;
    private final ClusterRepository clusters;
    private final WorkloadRepository workloads;
    private final ClusterClientResolver clients;
    private final DatabaseIncidents database;
    private final ScalingEventRepository scalingEvents;
    private final AuditService audit;
    private final TransactionTemplate transactions;
    private final DeploymentActionStore deploymentActions;
    private final PredictivePolicies predictions;

    public ScalingPolicies(ScalingPolicyStore store, LiveMetricsService metrics, ClusterWorkloadService inventory,
                           ClusterRepository clusters, WorkloadRepository workloads, ClusterClientResolver clients,
                           DatabaseIncidents database, ScalingEventRepository scalingEvents, AuditService audit,
                           TransactionTemplate transactions, DeploymentActionStore deploymentActions, PredictivePolicies predictions) {
        this.store = store;
        this.metrics = metrics;
        this.inventory = inventory;
        this.clusters = clusters;
        this.workloads = workloads;
        this.clients = clients;
        this.database = database;
        this.scalingEvents = scalingEvents;
        this.audit = audit;
        this.transactions = transactions;
        this.deploymentActions = deploymentActions;
        this.predictions = predictions;
    }

    public List<ScalingPolicyStore.Stored> list(String organization) {
        return store.list(organization);
    }

    public ScalingPolicyStore.Stored save(AuthenticatedUser actor, String id, ScalingPolicy policy) {
        policy.validate();
        var target = inventory.getOwnedWorkload(actor.organizationId(), id);
        return transactions.execute(transaction -> {
            store.lockCluster(target.getClusterId());
            var saved = store.save(id, policy);
            audit.record(actor.organizationId(), actor.email(), "SCALING_POLICY_SAVED", "WORKLOAD", id, policy.mode().name());
            return saved;
        });
    }

    public void schedule(AuthenticatedUser actor, String id, ScalingPolicyStore.Window window) {
        var target = inventory.getOwnedWorkload(actor.organizationId(), id);
        var cluster = inventory.getCluster(actor.organizationId(), target.getClusterId());
        if (cluster.getMode() == ClusterMode.AGENT) throw new IllegalArgumentException("Agent policies run locally");
        transactions.executeWithoutResult(tx -> {
            store.lockCluster(cluster.getId());
            var policy = store.find(id).orElseThrow(() -> new IllegalArgumentException("Save a policy first")).policy();
            if (window != null) {
                if (window.start() == null || window.end() == null || !window.end().isAfter(window.start())
                        || !window.end().isAfter(Instant.now())) throw new IllegalArgumentException("Invalid policy window");
                if (window.minimum() != null && (window.minimum() < policy.minReplicas()
                        || window.minimum() > policy.maxReplicas())) throw new IllegalArgumentException("Minimum outside policy bounds");
            }
            store.setWindow(id, window);
            audit.record(actor.organizationId(), actor.email(), "SCALING_WINDOW_CHANGED", "WORKLOAD", id,
                    window == null ? "Cancelled" : window.toString());
        });
    }

    public void remove(AuthenticatedUser actor, String id) {
        var target = inventory.getOwnedWorkload(actor.organizationId(), id);
        transactions.executeWithoutResult(transaction -> {
            store.lockCluster(target.getClusterId());
            store.remove(id);
            audit.record(actor.organizationId(), actor.email(), "SCALING_POLICY_REMOVED", "WORKLOAD", id, "Policy removed");
        });
    }

    public List<ScalingEngine.Decision> decisions(String organization, String id) {
        inventory.getOwnedWorkload(organization, id);
        return store.decisions(id);
    }

    public ScalingEngine.Decision preview(String organization, String id, ScalingPolicy policy) {
        return preview(organization, id, policy, null);
    }

    public ScalingEngine.Decision previewForecast(String organization, String id, ScalingPolicy policy, Integer predicted) {
        policy.validate();
        var recommendation = policy.mode() == ScalingMode.AUTOMATIC
                ? new ScalingPolicy(ScalingMode.RECOMMEND, policy.minReplicas(), policy.maxReplicas(),
                policy.targetCpuPercent(), policy.targetRequestsPerSecondPerPod(), policy.targetMemoryBytesPerPod(),
                policy.scaleUpStabilizationSeconds(), policy.scaleDownStabilizationSeconds(),
                policy.maxPodsPerMinute(), policy.connectionsPerPod())
                : policy;
        return preview(organization, id, recommendation, predicted);
    }

    private ScalingEngine.Decision preview(String organization, String id, ScalingPolicy policy, Integer predicted) {
        policy.validate();
        var target = inventory.getOwnedWorkload(organization, id);
        var cluster = inventory.getCluster(organization, target.getClusterId());
        if (cluster.getMode() == ClusterMode.AGENT) {
            var sample = metrics.latest(id);
            Instant now = Instant.now();
            if (sample != null && sample.timestamp().isBefore(now.minusSeconds(60))) {
                sample = null;
            }
            Integer cap = database.agentPreviewCap(organization, cluster.getId(), target.getDesiredReplicas(),
                    target.getReadyReplicas(), policy.connectionsPerPod());
            boolean conflictingController = store.latestDecision(id)
                    .filter(decision -> "CONTROLLER_CONFLICT".equals(decision.action()))
                    .filter(decision -> !decision.evaluatedAt().isBefore(now.minusSeconds(60)))
                    .isPresent();
            return ScalingEngine.evaluate(policy, sample, target.getDesiredReplicas(), ScalingEngine.State.empty(),
                    now, cap, conflictingController, predicted).decision();
        }
        var actual = clients.resolve(cluster).deployment(target.getNamespace(), target.getName())
                .orElseThrow(() -> new IllegalArgumentException("Deployment no longer exists"));
        var stored = store.find(id);
        var state = stored.map(saved -> saved.policy().equals(policy) ? saved.state()
                : new ScalingEngine.State(null, null, 0, saved.state().changes())).orElseGet(ScalingEngine.State::empty);
        var effective = stored.map(ScalingPolicyStore.Stored::window).map(w -> w.apply(policy, Instant.now())).orElse(policy);
        return evaluate(cluster, target, actual, effective, state, predicted).decision();
    }

    @org.springframework.beans.factory.annotation.Value("${tracepulse.autoscaling.reconcile-enabled:true}")
    private boolean reconcileEnabled = true;

    @Scheduled(fixedDelayString = "${tracepulse.autoscaling.interval-ms:15000}", initialDelay = 10000)
    public void reconcile() {
        if (!reconcileEnabled) return;
        for (String id : store.workloadIds()) {
            try {
                transactions.executeWithoutResult(transaction -> reconcile(id));
            } catch (RuntimeException ex) {
                log.warn("Policy reconciliation failed for workload {}", id, ex);
            }
        }
    }

    private void reconcile(String id) {
        var target = workloads.findById(id).orElse(null);
        if (target == null) {
            return;
        }
        store.lockCluster(target.getClusterId());
        var saved = store.find(id).orElse(null);
        if (saved == null) {
            return;
        }
        var cluster = clusters.findById(target.getClusterId()).orElseThrow();
        if (cluster.getMode() == ClusterMode.AGENT) {
            return;
        }
        var client = clients.resolve(cluster);
        var actual = client.deployment(target.getNamespace(), target.getName()).orElse(null);
        if (actual == null) {
            var decision = new ScalingEngine.Decision(target.getDesiredReplicas(), target.getDesiredReplicas(),
                    null, null, null, null, "DEPLOYMENT_MISSING", Instant.now());
            store.record(id, decision, ScalingEngine.State.empty());
            return;
        }
        if (deploymentActions.blocksScaling(id)) {
            var held = new ScalingEngine.Decision(actual.desiredReplicas(), actual.desiredReplicas(),
                    null, null, null, null, "DEPLOYMENT_ACTION_ACTIVE", Instant.now());
            store.record(id, held, new ScalingEngine.State(null, null, 0, saved.state().changes()));
            return;
        }
        var effective = saved.window() == null ? saved.policy() : saved.window().apply(saved.policy(), Instant.now());
        Integer forecast = effective.mode() == ScalingMode.PAUSED ? null
                : predictions.guardedTarget(id, cluster, actual, effective, client);
        var evaluation = evaluate(cluster, target, actual, effective, saved.state(), forecast);
        var decision = evaluation.decision();
        var state = evaluation.state();
        if ("SCALE".equals(decision.action())) {
            if (conflict(client, target)) {
                decision = decision.withTarget(actual.desiredReplicas(), "CONTROLLER_CONFLICT");
            } else {
                try {
                    String reason = forecast == null ? "Automatic scaling policy" : "Automatic scaling policy with forecast input";
                    var result = client.scaleDeployment(target.getNamespace(), target.getName(), decision.desiredReplicas(), reason);
                    if (result.success()) {
                        clients.invalidateMetricInventory(cluster.getId());
                        state = evaluation.afterScale();
                        decision = decision.withTarget(result.desiredReplicas(), "APPLIED");
                        target.syncFromCluster(actual.uid(), result.desiredReplicas(), result.readyReplicas(),
                                actual.availableReplicas(), actual.image());
                        workloads.save(target);
                        scalingEvents.save(new ScalingEventEntity(id, cluster.getId(), target.getNamespace(), target.getName(),
                                result.previousReplicas(), result.desiredReplicas(), "AUTOMATIC", result.message(), null));
                    } else {
                        decision = decision.withTarget(decision.desiredReplicas(), "SCALE_FAILED");
                    }
                } catch (RuntimeException ex) {
                    log.warn("Automatic scale call failed for workload {}", id, ex);
                    decision = decision.withTarget(decision.desiredReplicas(), "SCALE_FAILED");
                }
            }
        }
        store.record(id, decision, state);
    }

    private ScalingEngine.Evaluation evaluate(ClusterEntity cluster, WorkloadEntity target, WorkloadSummary actual,
                                               ScalingPolicy policy, ScalingEngine.State state, Integer predicted) {
        Instant now = Instant.now();
        var sample = metrics.latest(target.getId());
        if (sample != null && (sample.timestamp().isBefore(now.minusSeconds(60))
                || sample.desiredReplicas() != actual.desiredReplicas())) {
            sample = null;
        } else if (sample != null && actual.readyReplicas() < sample.readyReplicas()) {
            // A readiness drop since the last scrape must also block scale-down.
            sample = new io.tracepulse.core.model.WorkloadMetrics(sample.timestamp(), sample.cpuPercent(),
                    sample.memoryBytes(), sample.requestsPerSecond(), sample.p95LatencyMs(),
                    sample.desiredReplicas(), actual.readyReplicas(),
                    sample.lastRequestCompletedAt(), sample.requestScrapedAt(), sample.cpuScrapedAt(), sample.memoryScrapedAt());
        }
        if (policy.mode() == ScalingMode.PAUSED) {
            return ScalingEngine.evaluate(policy, sample, actual.desiredReplicas(), state, now, null, false);
        }
        var cap = database.cap(cluster.getId(), target.getNamespace(), target.getName(), actual.desiredReplicas(), actual.readyReplicas(), policy.connectionsPerPod());
        return ScalingEngine.evaluate(policy, sample, actual.desiredReplicas(), state, now, cap,
                conflict(clients.resolve(cluster), target), predicted);
    }

    private static boolean conflict(KubernetesClusterClient client, WorkloadEntity target) {
        return client.hasHpa(target.getNamespace(), target.getName()) || client.hasCustomScaler(target.getNamespace(), target.getName());
    }
}
