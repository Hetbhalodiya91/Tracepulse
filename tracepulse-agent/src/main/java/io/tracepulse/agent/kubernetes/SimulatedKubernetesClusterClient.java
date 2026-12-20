package io.tracepulse.agent.kubernetes;

import io.tracepulse.core.model.ClusterConnectionInfo;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * In-memory simulated Kubernetes cluster for local development and interactive demos
 * when a live kind/Kubernetes cluster is not running.
 */
public class SimulatedKubernetesClusterClient implements KubernetesClusterClient {

    private final Map<String, WorkloadSummary> workloads = new ConcurrentHashMap<>();

    public SimulatedKubernetesClusterClient() {
        seedDefaultWorkloads();
    }

    private void seedDefaultWorkloads() {
        putWorkload(new WorkloadSummary(
                UUID.nameUUIDFromBytes("production/ecommerce-api".getBytes()).toString(),
                "production",
                "ecommerce-api",
                "Deployment",
                2,
                2,
                2,
                "ghcr.io/tracepulse/ecommerce-api:1.4.2",
                Map.of("app", "ecommerce-api", "tier", "backend"),
                Instant.now()
        ));
        putWorkload(new WorkloadSummary(
                UUID.nameUUIDFromBytes("production/checkout-worker".getBytes()).toString(),
                "production",
                "checkout-worker",
                "Deployment",
                3,
                3,
                3,
                "ghcr.io/tracepulse/checkout-worker:2.1.0",
                Map.of("app", "checkout-worker", "tier", "worker"),
                Instant.now()
        ));
        putWorkload(new WorkloadSummary(
                UUID.nameUUIDFromBytes("staging/web-storefront".getBytes()).toString(),
                "staging",
                "web-storefront",
                "Deployment",
                2,
                2,
                2,
                "ghcr.io/tracepulse/web-storefront:1.9.0",
                Map.of("app", "web-storefront", "tier", "frontend"),
                Instant.now()
        ));
    }

    private void putWorkload(WorkloadSummary summary) {
        workloads.put(key(summary.namespace(), summary.name()), summary);
    }

    private static String key(String namespace, String name) {
        return namespace + "/" + name;
    }

    @Override
    public ClusterConnectionInfo testConnection() {
        return new ClusterConnectionInfo(
                true,
                ClusterMode.SIMULATED,
                "v1.31.0-simulated",
                listNamespaces().size(),
                "Connected to TracePulse simulated cluster"
        );
    }

    @Override
    public List<String> listNamespaces() {
        return workloads.values().stream()
                .map(WorkloadSummary::namespace)
                .distinct()
                .sorted()
                .toList();
    }

    @Override
    public List<WorkloadSummary> listDeployments(String namespace) {
        return workloads.values().stream()
                .filter(w -> namespace == null || namespace.isBlank() || w.namespace().equals(namespace))
                .sorted(Comparator.comparing(WorkloadSummary::namespace).thenComparing(WorkloadSummary::name))
                .toList();
    }

    @Override
    public List<PodSummary> listPods(String namespace, String deploymentName) {
        WorkloadSummary workload = workloads.get(key(namespace, deploymentName));
        if (workload == null) {
            throw new IllegalArgumentException("Simulated deployment not found: " + key(namespace, deploymentName));
        }
        List<PodSummary> pods = new ArrayList<>();
        for (int i = 1; i <= workload.desiredReplicas(); i++) {
            pods.add(new PodSummary(
                    deploymentName + "-sim-" + String.format("%02d", i),
                    namespace,
                    "Running",
                    true,
                    0,
                    "sim-node-0" + ((i % 2) + 1),
                    "10.244.0." + (10 + i)
            ));
        }
        return pods;
    }

    @Override
    public ScaleResult scaleDeployment(String namespace, String deploymentName, int desiredReplicas, String reason) {
        String k = key(namespace, deploymentName);
        WorkloadSummary current = workloads.get(k);
        if (current == null) {
            throw new IllegalArgumentException("Simulated deployment not found: " + k);
        }
        int previous = current.desiredReplicas();
        WorkloadSummary updated = new WorkloadSummary(
                current.uid(),
                current.namespace(),
                current.name(),
                current.kind(),
                desiredReplicas,
                desiredReplicas,
                desiredReplicas,
                current.image(),
                current.labels(),
                Instant.now()
        );
        workloads.put(k, updated);
        return new ScaleResult(
                namespace,
                deploymentName,
                previous,
                desiredReplicas,
                desiredReplicas,
                true,
                "Simulated scale of " + k + " from " + previous + " to " + desiredReplicas
                        + (reason != null && !reason.isBlank() ? " (" + reason + ")" : ""),
                Instant.now()
        );
    }
}
