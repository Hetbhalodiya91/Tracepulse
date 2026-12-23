package io.tracepulse.agent.operator;

import io.javaoperatorsdk.operator.api.reconciler.Context;
import io.javaoperatorsdk.operator.api.reconciler.ControllerConfiguration;
import io.javaoperatorsdk.operator.api.reconciler.Reconciler;
import io.javaoperatorsdk.operator.api.reconciler.UpdateControl;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.service.AgentClusterService;
import io.tracepulse.agent.service.PostgresMonitor;
import io.tracepulse.core.scaling.ScalingEngine;

import java.sql.SQLException;
import java.time.Instant;
import java.util.Objects;
import java.util.concurrent.TimeUnit;

@ControllerConfiguration
public class ScalerReconciler implements Reconciler<TracePulseScaler> {
    private final AgentClusterService agent;
    private final Fabric8KubernetesClusterClient kubernetes;
    private final PostgresMonitor database;

    public ScalerReconciler(AgentClusterService agent, Fabric8KubernetesClusterClient kubernetes,
                            PostgresMonitor database) {
        this.agent = agent;
        this.kubernetes = kubernetes;
        this.database = database;
    }

    @Override
    public UpdateControl<TracePulseScaler> reconcile(TracePulseScaler scaler, Context<TracePulseScaler> context) {
        var spec = scaler.getSpec();
        if (spec == null || spec.deploymentName() == null || spec.deploymentName().isBlank() || spec.policy() == null) {
            return status(scaler, "Deployment name and policy are required", null, ScalingEngine.State.empty());
        }
        try {
            spec.policy().validate();
        } catch (IllegalArgumentException ex) {
            return status(scaler, ex.getMessage(), null, ScalingEngine.State.empty());
        }

        String namespace = scaler.getMetadata().getNamespace();
        String name = spec.deploymentName();
        var workload = kubernetes.deployment(namespace, name).orElse(null);
        if (workload == null) {
            return status(scaler, "Deployment not found", null, ScalingEngine.State.empty());
        }
        var existing = scaler.getStatus();
        var state = existing != null && existing.state() != null ? existing.state() : ScalingEngine.State.empty();
        if (existing != null && !Objects.equals(existing.observedGeneration(), scaler.getMetadata().getGeneration())) {
            state = new ScalingEngine.State(null, null, 0, state.changes());
        }
        boolean conflict = kubernetes.hasHpa(namespace, name) || kubernetes.scalerCount(namespace, name) > 1;
        var sample = conflict ? null : agent.workloadMetric(workload);
        var policy = spec.policy();
        Integer cap = null;
        if (policy.connectionsPerPod() > 0 || database.configured()) {
            try {
                int safeReplicas = database.replicaCap(workload.desiredReplicas(), workload.readyReplicas(),
                        policy.connectionsPerPod());
                cap = safeReplicas == Integer.MAX_VALUE ? null : safeReplicas;
            } catch (SQLException ex) {
                cap = workload.desiredReplicas();
            }
        }
        var evaluation = ScalingEngine.evaluate(policy, sample, workload.desiredReplicas(), state, Instant.now(), cap, conflict);
        var decision = evaluation.decision();
        if ("SCALE".equals(decision.action())) {
            // Recheck controller ownership before writing to the scale subresource.
            if (kubernetes.hasHpa(namespace, name) || kubernetes.scalerCount(namespace, name) > 1) {
                return status(scaler, "CONTROLLER_CONFLICT", decision.withTarget(workload.desiredReplicas(),
                        "CONTROLLER_CONFLICT"), evaluation.state());
            }
            var result = kubernetes.scaleDeployment(namespace, name, decision.desiredReplicas(), "TracePulseScaler");
            if (result.success()) {
                return status(scaler, "APPLIED", decision.withTarget(decision.desiredReplicas(), "APPLIED"), evaluation.afterScale());
            }
            return status(scaler, "SCALE_FAILED", decision.withTarget(decision.desiredReplicas(), "SCALE_FAILED"), evaluation.state());
        }
        return status(scaler, decision.action(), decision, evaluation.state());
    }

    private UpdateControl<TracePulseScaler> status(TracePulseScaler scaler, String message,
                                                  ScalingEngine.Decision decision, ScalingEngine.State state) {
        var previous = scaler.getStatus();
        var lastApplied = decision != null && "APPLIED".equals(decision.action())
                ? decision : previous == null ? null : previous.lastAppliedDecision();
        var updated = new TracePulseScaler.Status(scaler.getMetadata().getGeneration(), message, decision, lastApplied, state);
        if (updated.equals(scaler.getStatus())) {
            return UpdateControl.<TracePulseScaler>noUpdate().rescheduleAfter(15, TimeUnit.SECONDS);
        }
        scaler.setStatus(updated);
        return UpdateControl.patchStatus(scaler).rescheduleAfter(15, TimeUnit.SECONDS);
    }
}
