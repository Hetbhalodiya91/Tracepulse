package io.tracepulse.agent.kubernetes;

import io.fabric8.kubernetes.api.model.Container;
import io.fabric8.kubernetes.api.model.ListOptionsBuilder;
import io.fabric8.kubernetes.api.model.PodSpec;
import io.fabric8.kubernetes.api.model.Quantity;
import io.fabric8.kubernetes.client.KubernetesClient;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

/** Conservative resource fit for an additional replica of a simple Deployment template. */
public final class SchedulingCapacity {
    private SchedulingCapacity() {}

    public static int additionalReplicas(KubernetesClient client, String namespace, String name, String uid, int current) {
        var deployment = client.apps().deployments().inNamespace(namespace).withName(name).get();
        if (deployment == null || !uid.equals(deployment.getMetadata().getUid())
                || !Objects.equals(current, deployment.getSpec().getReplicas())
                || !"true".equals(deployment.getMetadata().getAnnotations().get("tracepulse.io/allow-predictive-scaling"))
                || deployment.getStatus() == null || !Objects.equals(current, deployment.getStatus().getAvailableReplicas())) {
            return 0;
        }
        PodSpec template = deployment.getSpec().getTemplate().getSpec();
        if (!simple(template) || !client.resourceQuotas().inNamespace(namespace).list().getItems().isEmpty()
                || !client.limitRanges().inNamespace(namespace).list().getItems().isEmpty()) {
            return 0;
        }
        Map<String, BigDecimal> demand = requested(template);
        var nodePage = client.nodes().list(new ListOptionsBuilder().withLimit(250L).build());
        var podPage = client.pods().inAnyNamespace().list(new ListOptionsBuilder().withLimit(5000L).build());
        if (hasContinuation(nodePage.getMetadata().getContinue()) || hasContinuation(podPage.getMetadata().getContinue())) {
            return 0;
        }
        Map<String, Map<String, BigDecimal>> used = new HashMap<>();
        for (var pod : podPage.getItems()) {
            String phase = pod.getStatus() == null ? null : pod.getStatus().getPhase();
            if ("Succeeded".equals(phase) || "Failed".equals(phase)) {
                continue;
            }
            String node = pod.getSpec().getNodeName();
            if (node == null || node.isBlank()) {
                return 0;
            }
            var usage = used.computeIfAbsent(node, unused -> new HashMap<>());
            requested(pod.getSpec()).forEach((resource, amount) -> usage.merge(resource, amount, BigDecimal::add));
        }
        int replicas = 0;
        for (var node : nodePage.getItems()) {
            if (Boolean.TRUE.equals(node.getSpec().getUnschedulable()) || !node.getSpec().getTaints().isEmpty()
                    || node.getStatus().getConditions().stream().noneMatch(condition ->
                    "Ready".equals(condition.getType()) && "True".equals(condition.getStatus()))
                    || !node.getMetadata().getLabels().entrySet().containsAll(template.getNodeSelector().entrySet())) {
                continue;
            }
            var allocatable = node.getStatus().getAllocatable();
            var usage = used.getOrDefault(node.getMetadata().getName(), Map.of());
            int slots = 10000;
            for (var entry : demand.entrySet()) {
                BigDecimal need = entry.getValue();
                if (need.signum() == 0) {
                    continue;
                }
                var free = units(allocatable.get(entry.getKey())).subtract(usage.getOrDefault(entry.getKey(), BigDecimal.ZERO));
                slots = Math.min(slots, free.max(BigDecimal.ZERO).divide(need, 0, RoundingMode.DOWN)
                        .min(BigDecimal.valueOf(10000)).intValue());
            }
            replicas = Math.min(10000, replicas + slots);
        }
        return replicas;
    }

    public static CapacityReport snapshot(KubernetesClient client) {
        var nodePage = client.nodes().list(new ListOptionsBuilder().withLimit(250L).build());
        var podPage = client.pods().inAnyNamespace().list(new ListOptionsBuilder().withLimit(5000L).build());
        if (hasContinuation(nodePage.getMetadata().getContinue()) || hasContinuation(podPage.getMetadata().getContinue())) {
            throw new IllegalStateException("Cluster exceeds the bounded capacity inventory");
        }
        Map<String, Map<String, BigDecimal>> used = new HashMap<>();
        var pending = new java.util.ArrayList<PendingDemand>();
        for (var pod : podPage.getItems()) {
            String phase = pod.getStatus() == null ? null : pod.getStatus().getPhase();
            if ("Succeeded".equals(phase) || "Failed".equals(phase)) {
                continue;
            }
            String node = pod.getSpec().getNodeName();
            var resources = requested(pod.getSpec());
            if (node == null || node.isBlank()) {
                String reason = pod.getStatus() == null ? null : pod.getStatus().getConditions().stream()
                        .filter(c -> "PodScheduled".equals(c.getType()) && "False".equals(c.getStatus())
                                && "Unschedulable".equals(c.getReason()))
                        .map(c -> c.getMessage() == null ? "Unschedulable" : c.getMessage())
                        .findFirst().orElse(null);
                pending.add(new PendingDemand(pod.getMetadata().getNamespace(), resources.get("cpu"), resources.get("memory"),
                        pod.getMetadata().getName(), reason));
                continue;
            }
            var usage = used.computeIfAbsent(node, unused -> new HashMap<>());
            resources.forEach((resource, amount) -> usage.merge(resource, amount, BigDecimal::add));
        }
        var nodes = nodePage.getItems().stream().map(node -> {
            var allocatable = node.getStatus().getAllocatable();
            var usage = used.getOrDefault(node.getMetadata().getName(), Map.of());
            boolean schedulable = !Boolean.TRUE.equals(node.getSpec().getUnschedulable()) && node.getSpec().getTaints().isEmpty()
                    && node.getStatus().getConditions().stream().anyMatch(condition ->
                    "Ready".equals(condition.getType()) && "True".equals(condition.getStatus()));
            return new NodeCapacity(node.getMetadata().getName(), schedulable, units(allocatable.get("cpu")),
                    units(allocatable.get("memory")), usage.getOrDefault("cpu", BigDecimal.ZERO),
                    usage.getOrDefault("memory", BigDecimal.ZERO), usage.getOrDefault("pods", BigDecimal.ZERO).intValue());
        }).toList();
        return new CapacityReport(nodes, java.util.List.copyOf(pending));
    }

    public record NodeCapacity(String node, boolean generallySchedulable, BigDecimal allocatableCpu,
                               BigDecimal allocatableMemoryBytes, BigDecimal requestedCpu,
                               BigDecimal requestedMemoryBytes, int assignedPods) {}
    public record PendingDemand(String namespace, BigDecimal cpu, BigDecimal memoryBytes, String pod, String reason) {}
    public record CapacityReport(java.util.List<NodeCapacity> nodes, java.util.List<PendingDemand> pending) {}

    private static boolean simple(PodSpec spec) {
        return spec.getNodeName() == null && spec.getAffinity() == null && spec.getRuntimeClassName() == null
                && (spec.getSchedulerName() == null || "default-scheduler".equals(spec.getSchedulerName()))
                && spec.getTopologySpreadConstraints().isEmpty()
                && spec.getVolumes().stream().noneMatch(volume -> volume.getPersistentVolumeClaim() != null
                        || volume.getEphemeral() != null || volume.getCsi() != null)
                && !Boolean.TRUE.equals(spec.getHostNetwork()) && spec.getOverhead().isEmpty()
                && spec.getContainers().stream().allMatch(container -> container.getResources() != null
                        && units(container.getResources().getRequests().get("cpu")).signum() > 0
                        && units(container.getResources().getRequests().get("memory")).signum() > 0
                        && container.getPorts().stream().noneMatch(port -> port.getHostPort() != null));
    }

    private static Map<String, BigDecimal> requested(PodSpec spec) {
        Map<String, BigDecimal> resources = new HashMap<>();
        resources.put("pods", BigDecimal.ONE);
        // Sum init requests as well to overestimate combined demand for init and sidecar variations.
        addContainers(resources, spec.getContainers());
        addContainers(resources, spec.getInitContainers());
        spec.getOverhead().forEach((resource, value) -> resources.merge(resource, units(value), BigDecimal::add));
        return resources;
    }

    private static void addContainers(Map<String, BigDecimal> sum, java.util.List<Container> containers) {
        for (var container : containers) {
            if (container.getResources() != null) {
                container.getResources().getRequests().forEach((resource, amount) -> sum.merge(resource, units(amount), BigDecimal::add));
            }
        }
    }

    private static BigDecimal units(Quantity quantity) {
        return quantity == null ? BigDecimal.ZERO : quantity.getNumericalAmount();
    }

    private static boolean hasContinuation(String continuation) {
        return continuation != null && !continuation.isBlank();
    }
}
