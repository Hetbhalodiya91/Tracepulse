package io.tracepulse.agent.kubernetes;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import io.fabric8.kubernetes.api.model.ObjectMeta;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import io.fabric8.kubernetes.api.model.apps.ReplicaSet;
import io.fabric8.kubernetes.client.dsl.base.PatchContext;
import io.fabric8.kubernetes.client.dsl.base.PatchType;

import java.util.List;
import java.util.Objects;
import java.util.Set;

public final class DeploymentRollouts {
    static final String ACTION = "tracepulse.io/rollout-action";
    static final String RESTARTED = "tracepulse.io/restarted-by";
    static final String REVISION = "deployment.kubernetes.io/revision";
    private static final String ALLOW_RESTART = "tracepulse.io/allow-restart";
    private static final String COMPATIBLE_REVISIONS = "tracepulse.io/rollback-compatible-revisions";
    private static final Set<String> GITOPS = Set.of("argocd.argoproj.io/instance", "argocd.argoproj.io/tracking-id",
            "kustomize.toolkit.fluxcd.io/name", "helm.toolkit.fluxcd.io/name");
    private final Fabric8KubernetesClusterClient kubernetes;
    private final ObjectMapper json = new ObjectMapper();

    public DeploymentRollouts(Fabric8KubernetesClusterClient kubernetes) {
        this.kubernetes = kubernetes;
    }

    public Candidate inspect(String namespace, String name, String uid, Long rollbackRevision, boolean databaseHealthy, boolean automatic) {
        var deployment = owned(namespace, name, uid);
        validateEligibility(deployment, rollbackRevision, databaseHealthy, automatic);
        return new Candidate(deployment.getMetadata().getGeneration(), revision(deployment.getMetadata()));
    }

    public void apply(String namespace, String name, String uid, Candidate expected,
                      String actionId, Long rollbackRevision, boolean databaseHealthy, boolean automatic) {
        var deployment = owned(namespace, name, uid);
        var metadata = deployment.getMetadata();
        if (actionId.equals(metadata.getAnnotations().get(ACTION))) {
            return;
        }
        validateEligibility(deployment, rollbackRevision, databaseHealthy, automatic);
        if (!Objects.equals(expected.generation(), metadata.getGeneration())
                || !Objects.equals(expected.revision(), revision(metadata))) {
            throw new Held("The Deployment changed after the action was requested");
        }
        var patch = json.createArrayNode();
        patch.addObject().put("op", "test").put("path", "/metadata/uid").put("value", uid);
        patch.addObject().put("op", "test").put("path", "/metadata/resourceVersion").put("value", metadata.getResourceVersion());
        putAnnotation(patch, "/metadata", metadata, ACTION, actionId);
        if (rollbackRevision == null) {
            putAnnotation(patch, "/spec/template/metadata", deployment.getSpec().getTemplate().getMetadata(),
                    RESTARTED, actionId);
        } else {
            var template = rollbackTarget(deployment, rollbackRevision).getSpec().getTemplate();
            template.getMetadata().getLabels().remove("pod-template-hash");
            // Use a distinct template so the new rollout generation can be verified even if an old ReplicaSet was retained.
            template.getMetadata().getAnnotations().put(RESTARTED, actionId);
            patch.addObject().put("op", "replace").put("path", "/spec/template").set("value",
                    json.valueToTree(template));
        }
        kubernetes.kubernetesClient().apps().deployments().inNamespace(namespace).withName(name)
                .patch(PatchContext.of(PatchType.JSON), patch.toString());
    }

    public Observation observe(String namespace, String name, String uid, long previousGeneration, String actionId) {
        var deployment = owned(namespace, name, uid);
        var status = deployment.getStatus();
        var metadata = deployment.getMetadata();
        var template = deployment.getSpec().getTemplate();
        int desired = count(deployment.getSpec().getReplicas());
        int ready = status == null ? 0 : count(status.getReadyReplicas());
        boolean marker = actionId.equals(metadata.getAnnotations().get(ACTION))
                && actionId.equals(template.getMetadata().getAnnotations().get(RESTARTED));
        long appliedGeneration = previousGeneration + 1;
        boolean superseded = metadata.getGeneration() > appliedGeneration || metadata.getGeneration() == appliedGeneration && !marker;
        boolean observed = marker && metadata.getGeneration() == appliedGeneration && status != null
                && status.getObservedGeneration() != null && status.getObservedGeneration() == metadata.getGeneration().longValue();
        boolean failed = observed && status.getConditions().stream().anyMatch(condition ->
                "Progressing".equals(condition.getType()) && "ProgressDeadlineExceeded".equals(condition.getReason()));
        boolean readyToServe = observed && desired > 0 && count(status.getUpdatedReplicas()) == desired
                && count(status.getAvailableReplicas()) == desired && ready == desired && count(status.getReplicas()) == desired;
        return new Observation(marker, readyToServe, failed || superseded, desired, ready);
    }

    private Deployment owned(String namespace, String name, String uid) {
        var deployment = kubernetes.kubernetesClient().apps().deployments().inNamespace(namespace).withName(name).get();
        if (deployment == null || uid == null || !uid.equals(deployment.getMetadata().getUid())) {
            throw new Held("The original Deployment no longer exists");
        }
        return deployment;
    }

    private void validateEligibility(Deployment deployment, Long rollbackRevision, boolean databaseHealthy, boolean automatic) {
        var metadata = deployment.getMetadata();
        var spec = deployment.getSpec();
        String name = metadata.getName();
        String namespace = metadata.getNamespace();
        boolean gitOps = GITOPS.stream().anyMatch(key -> metadata.getLabels().containsKey(key) || metadata.getAnnotations().containsKey(key))
                || metadata.getOwnerReferences().stream().anyMatch(owner -> Boolean.TRUE.equals(owner.getController()))
                || metadata.getManagedFields().stream().map(field -> field.getManager()).filter(Objects::nonNull)
                .anyMatch(manager -> manager.contains("argocd") || manager.contains("kustomize-controller") || manager.contains("helm-controller"));
        if (gitOps || kubernetes.hasHpa(namespace, name) || kubernetes.hasCustomScaler(namespace, name)) {
            throw new Held("An external controller manages this Deployment");
        }
        if (!databaseHealthy && !"true".equals(metadata.getAnnotations().get("tracepulse.io/database-independent"))) {
            throw new Held("Fresh healthy PostgreSQL evidence or a database-independent declaration is required");
        }
        if (metadata.getDeletionTimestamp() != null || Boolean.TRUE.equals(spec.getPaused())
                || count(spec.getReplicas()) == 0 || spec.getTemplate().getMetadata() == null
                || spec.getStrategy() == null || !"RollingUpdate".equals(spec.getStrategy().getType())
                || spec.getTemplate().getSpec().getContainers().stream().noneMatch(container -> container.getReadinessProbe() != null)) {
            throw new Held("The Deployment must use an active rolling-update strategy and a readiness probe");
        }
        // Only a restart with available capacity and no ongoing rollout may move all replicas through a new template.
        if (rollbackRevision == null) {
            if (!"true".equals(metadata.getAnnotations().get(ALLOW_RESTART))) {
                throw new Held("The Deployment has not opted in to TracePulse restarts");
            }
            if (automatic && !"true".equals(metadata.getAnnotations().get("tracepulse.io/allow-automatic-restart"))) {
                throw new Held("The Deployment has not opted in to automatic recovery");
            }
            var rolling = spec.getStrategy().getRollingUpdate();
            if (rolling == null || rolling.getMaxUnavailable() == null
                    || !(Integer.valueOf(0).equals(rolling.getMaxUnavailable().getIntVal())
                    || "0%".equals(rolling.getMaxUnavailable().getStrVal()))
                    || deployment.getStatus() == null || count(deployment.getStatus().getAvailableReplicas()) < 1
                    || count(deployment.getStatus().getUpdatedReplicas()) != count(spec.getReplicas())) {
                throw new Held("Restart requires maxUnavailable=0, an available replica, and a completed rollout");
            }
        } else {
            String approved = metadata.getAnnotations().getOrDefault(COMPATIBLE_REVISIONS, "");
            if (!List.of(approved.split("\\s*,\\s*")).contains(rollbackRevision.toString())) {
                throw new Held("The rollback target has not been declared schema-compatible on the Deployment");
            }
            rollbackTarget(deployment, rollbackRevision);
        }
    }

    private ReplicaSet rollbackTarget(Deployment deployment, long target) {
        var metadata = deployment.getMetadata();
        Long current = revision(metadata);
        if (current == null || target >= current) {
            throw new Held("Rollback requires an earlier Deployment revision");
        }
        var matches = kubernetes.kubernetesClient().apps().replicaSets().inNamespace(metadata.getNamespace()).list()
                .getItems().stream().filter(rs -> Objects.equals(revision(rs.getMetadata()), target))
                .filter(rs -> rs.getMetadata().getOwnerReferences().stream().anyMatch(owner ->
                        Boolean.TRUE.equals(owner.getController()) && "Deployment".equals(owner.getKind())
                                && metadata.getUid().equals(owner.getUid()))).toList();
        if (matches.size() != 1 || matches.getFirst().getSpec().getTemplate().getMetadata() == null) {
            throw new Held("The rollback template could not be uniquely verified");
        }
        return matches.getFirst();
    }

    private static Long revision(ObjectMeta metadata) {
        try {
            return Long.valueOf(metadata.getAnnotations().get(REVISION));
        } catch (NumberFormatException ex) {
            return null;
        }
    }

    private static int count(Integer value) {
        return value == null ? 0 : value;
    }

    private static void putAnnotation(ArrayNode patch, String path, ObjectMeta existing, String key, String value) {
        if (existing.getAnnotations().isEmpty()) {
            patch.addObject().put("op", "add").put("path", path + "/annotations").putObject("value").put(key, value);
        } else {
            patch.addObject().put("op", "add").put("path", path + "/annotations/" + key.replace("/", "~1")).put("value", value);
        }
    }

    public record Candidate(Long generation, Long revision) {}
    public record Observation(boolean markerPresent, boolean available, boolean failed, int desired, int ready) {}
    public static class Held extends IllegalStateException {
        public Held(String message) {
            super(message);
        }
    }
}
