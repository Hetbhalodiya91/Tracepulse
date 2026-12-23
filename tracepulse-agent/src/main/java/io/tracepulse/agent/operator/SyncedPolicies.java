package io.tracepulse.agent.operator;

import io.fabric8.kubernetes.api.model.ObjectMetaBuilder;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.tracepulse.core.model.AgentPolicySync;

import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;

public final class SyncedPolicies {
    private static final String CLUSTER_LABEL = "tracepulse.io/control-plane-cluster";
    private static final String POLICY_PREFIX = "tracepulse-policy-";

    private final KubernetesClient client;
    private final String namespace;
    private final String clusterId;

    public SyncedPolicies(KubernetesClient client, String namespace, String clusterId) {
        this.client = client;
        this.namespace = namespace;
        this.clusterId = clusterId;
    }

    public List<AgentPolicySync.Decision> decisions() {
        return managed().stream().filter(scaler -> scaler.getStatus() != null && scaler.getStatus().decision() != null)
                .filter(scaler -> Objects.equals(scaler.getMetadata().getGeneration(), scaler.getStatus().observedGeneration()))
                .flatMap(scaler -> Stream.of(scaler.getStatus().lastAppliedDecision(), scaler.getStatus().decision())
                        .filter(Objects::nonNull).distinct().map(decision -> new AgentPolicySync.Decision(
                                scaler.getMetadata().getName().substring(POLICY_PREFIX.length()), decision))).toList();
    }

    public void apply(List<AgentPolicySync.Policy> policies) {
        var targetNames = new HashSet<String>();
        var resources = client.resources(TracePulseScaler.class).inNamespace(namespace);
        for (var policy : policies) {
            if (!namespace.equals(policy.namespace())) {
                continue;
            }
            policy.configuration().validate();
            String name = POLICY_PREFIX + policy.workloadId();
            targetNames.add(name);
            var resource = resources.withName(name);
            var existing = resource.get();
            var spec = new TracePulseScaler.Spec(policy.deploymentName(), policy.configuration());
            if (existing == null) {
                var scaler = new TracePulseScaler();
                scaler.setMetadata(new ObjectMetaBuilder().withName(name).withNamespace(namespace)
                        .addToLabels(CLUSTER_LABEL, clusterId).build());
                scaler.setSpec(spec);
                resources.resource(scaler).create();
            } else if (owned(existing) && !spec.equals(existing.getSpec())) {
                resource.edit(current -> {
                    if (owned(current)) {
                        current.setSpec(spec);
                    }
                    return current;
                });
            }
        }
        for (var scaler : managed()) {
            String name = scaler.getMetadata().getName();
            if (!targetNames.contains(name)) {
                resources.resource(scaler).lockResourceVersion().delete();
            }
        }
    }

    private List<TracePulseScaler> managed() {
        return client.resources(TracePulseScaler.class).inNamespace(namespace).withLabel(CLUSTER_LABEL, clusterId)
                .list().getItems().stream().filter(this::owned).toList();
    }

    private boolean owned(TracePulseScaler scaler) {
        return scaler.getMetadata().getName().startsWith(POLICY_PREFIX)
                && clusterId.equals(scaler.getMetadata().getLabels().get(CLUSTER_LABEL));
    }
}
