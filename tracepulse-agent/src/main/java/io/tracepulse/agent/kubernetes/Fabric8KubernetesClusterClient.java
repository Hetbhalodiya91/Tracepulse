package io.tracepulse.agent.kubernetes;

import com.fasterxml.jackson.databind.JsonNode;

import io.fabric8.kubernetes.api.model.Container;
import io.fabric8.kubernetes.api.model.ContainerStatus;
import io.fabric8.kubernetes.api.model.Namespace;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import io.fabric8.kubernetes.client.Config;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.KubernetesClientBuilder;
import io.fabric8.kubernetes.client.KubernetesClientException;
import io.tracepulse.agent.operator.TracePulseScaler;
import io.tracepulse.core.model.ClusterConnectionInfo;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Kubernetes cluster adapter backed by the Fabric8 Kubernetes Java Client.
 */
public class Fabric8KubernetesClusterClient implements KubernetesClusterClient, AutoCloseable {

    private static final Set<String> SYSTEM_NAMESPACES = Set.of(
            "kube-system", "kube-public", "kube-node-lease", "local-path-storage"
    );

    private final KubernetesClient client;

    public Fabric8KubernetesClusterClient(KubernetesClient client) {
        this.client = client;
    }

    /**
     * Creates a Fabric8 client using an optional kubeconfig file path or default auto-configuration.
     */
    public static Fabric8KubernetesClusterClient create(String kubeconfigPath, String context) {
        Config config;
        if (kubeconfigPath != null && !kubeconfigPath.isBlank()) {
            try {
                String raw = Files.readString(Path.of(kubeconfigPath));
                config = Config.fromKubeconfig(context, raw, kubeconfigPath);
            } catch (IOException ex) {
                throw new IllegalStateException("Failed to read kubeconfig at " + kubeconfigPath, ex);
            }
        } else if (context != null && !context.isBlank()) {
            config = Config.autoConfigure(context);
        } else {
            config = Config.autoConfigure(null);
        }
        KubernetesClient client = new KubernetesClientBuilder().withConfig(config).build();
        return new Fabric8KubernetesClusterClient(client);
    }

    @Override
    public ClusterConnectionInfo testConnection() {
        try {
            var versionInfo = client.getKubernetesSerialization().unmarshal(client.raw("/version"), JsonNode.class);
            String gitVersion = versionInfo.path("gitVersion").asText("unknown");
            List<String> namespaces = listNamespaces();
            return new ClusterConnectionInfo(
                    true,
                    ClusterMode.KUBERNETES,
                    gitVersion,
                    namespaces.size(),
                    "Connected to Kubernetes " + gitVersion
            );
        } catch (Exception ex) {
            return new ClusterConnectionInfo(
                    false,
                    ClusterMode.KUBERNETES,
                    "unavailable",
                    0,
                    "Connection failed: " + ex.getMessage()
            );
        }
    }

    @Override
    public List<String> listNamespaces() {
        try {
            return client.namespaces().list().getItems().stream()
                    .map(Namespace::getMetadata)
                    .filter(meta -> meta != null && meta.getName() != null)
                    .map(meta -> meta.getName())
                    .filter(name -> !SYSTEM_NAMESPACES.contains(name))
                    .sorted()
                    .toList();
        } catch (Exception ex) {
            // Fall back to the configured client namespace when cluster-wide namespace listing is restricted by RBAC.
            String currentNs = client.getNamespace();
            if (currentNs != null && !currentNs.isBlank()) {
                return List.of(currentNs);
            }
            throw new IllegalStateException("Unable to list Kubernetes namespaces: " + ex.getMessage(), ex);
        }
    }

    @Override
    public List<WorkloadSummary> listDeployments(String namespace) {
        List<Deployment> deployments;
        if (namespace != null && !namespace.isBlank()) {
            deployments = client.apps().deployments().inNamespace(namespace).list().getItems();
        } else {
            deployments = listAcrossNamespaces().stream()
                    .filter(dep -> dep.getMetadata() != null && !SYSTEM_NAMESPACES.contains(dep.getMetadata().getNamespace()))
                    .toList();
        }
        return deployments.stream().map(this::toWorkloadSummary).toList();
    }

    private List<Deployment> listAcrossNamespaces() {
        try {
            return client.apps().deployments().inAnyNamespace().list().getItems();
        } catch (KubernetesClientException ex) {
            if (ex.getCode() == 403 && client.getNamespace() != null) {
                return client.apps().deployments().inNamespace(client.getNamespace()).list().getItems();
            }
            throw ex;
        }
    }

    @Override
    public Optional<WorkloadSummary> deployment(String namespace, String name) {
        return Optional.ofNullable(client.apps().deployments().inNamespace(namespace).withName(name).get())
                .map(this::toWorkloadSummary);
    }

    @Override
    public boolean hasHpa(String namespace, String name) {
        return client.autoscaling().v2().horizontalPodAutoscalers().inNamespace(namespace).list().getItems().stream()
                .anyMatch(hpa -> {
                    var target = hpa.getSpec().getScaleTargetRef();
                    return "Deployment".equals(target.getKind()) && name.equals(target.getName());
                });
    }

    @Override
    public boolean hasCustomScaler(String namespace, String name) {
        return scalerCount(namespace, name) > 0;
    }

    public long scalerCount(String namespace, String name) {
        return scalers(namespace, name).size();
    }

    @Override
    public int customScalerConnectionsPerPod(String namespace, String name) {
        return scalers(namespace, name).stream()
                .filter(scaler -> scaler.getSpec().policy() != null)
                .mapToInt(scaler -> scaler.getSpec().policy().connectionsPerPod()).max().orElse(0);
    }

    private List<TracePulseScaler> scalers(String namespace, String name) {
        try {
            return client.resources(TracePulseScaler.class).inNamespace(namespace).list().getItems().stream()
                    .filter(scaler -> scaler.getSpec() != null && name.equals(scaler.getSpec().deploymentName()))
                    .toList();
        } catch (KubernetesClientException ex) {
            if (ex.getCode() == 404) {
                return List.of();
            }
            throw ex;
        }
    }

    public KubernetesClient kubernetesClient() {
        return client;
    }

    @Override
    public List<PodSummary> listPods(String namespace, String deploymentName) {
        Deployment deployment = client.apps().deployments()
                .inNamespace(namespace)
                .withName(deploymentName)
                .get();
        if (deployment == null) {
            throw new IllegalArgumentException("Deployment not found: " + namespace + "/" + deploymentName);
        }
        Map<String, String> matchLabels = deployment.getSpec() != null && deployment.getSpec().getSelector() != null
                ? deployment.getSpec().getSelector().getMatchLabels()
                : Collections.emptyMap();
        List<Pod> pods = matchLabels == null || matchLabels.isEmpty()
                ? Collections.emptyList()
                : client.pods().inNamespace(namespace).withLabels(matchLabels).list().getItems();
        return pods.stream().map(this::toPodSummary).toList();
    }

    @Override
    public ScaleResult scaleDeployment(String namespace, String deploymentName, int desiredReplicas, String reason) {
        Deployment existing = client.apps().deployments()
                .inNamespace(namespace)
                .withName(deploymentName)
                .get();
        if (existing == null) {
            throw new IllegalArgumentException("Deployment not found: " + namespace + "/" + deploymentName);
        }
        int previousReplicas = existing.getSpec() != null && existing.getSpec().getReplicas() != null
                ? existing.getSpec().getReplicas()
                : 0;

        Deployment scaled = client.apps().deployments()
                .inNamespace(namespace)
                .withName(deploymentName)
                .scale(desiredReplicas);

        int readyReplicas = scaled != null && scaled.getStatus() != null && scaled.getStatus().getReadyReplicas() != null
                ? scaled.getStatus().getReadyReplicas()
                : 0;

        return new ScaleResult(
                namespace,
                deploymentName,
                previousReplicas,
                desiredReplicas,
                readyReplicas,
                true,
                "Scaled " + namespace + "/" + deploymentName + " from " + previousReplicas + " to " + desiredReplicas
                        + (reason != null && !reason.isBlank() ? " (" + reason + ")" : ""),
                Instant.now()
        );
    }

    private WorkloadSummary toWorkloadSummary(Deployment dep) {
        String uid = dep.getMetadata() != null ? dep.getMetadata().getUid() : "";
        String namespace = dep.getMetadata() != null ? dep.getMetadata().getNamespace() : "default";
        String name = dep.getMetadata() != null ? dep.getMetadata().getName() : "unknown";
        Map<String, String> labels = dep.getMetadata() != null && dep.getMetadata().getLabels() != null
                ? dep.getMetadata().getLabels()
                : Map.of();

        int desired = dep.getSpec() != null && dep.getSpec().getReplicas() != null
                ? dep.getSpec().getReplicas() : 0;
        int ready = dep.getStatus() != null && dep.getStatus().getReadyReplicas() != null
                ? dep.getStatus().getReadyReplicas() : 0;
        int available = dep.getStatus() != null && dep.getStatus().getAvailableReplicas() != null
                ? dep.getStatus().getAvailableReplicas() : 0;

        String image = "unknown";
        if (dep.getSpec() != null
                && dep.getSpec().getTemplate() != null
                && dep.getSpec().getTemplate().getSpec() != null
                && dep.getSpec().getTemplate().getSpec().getContainers() != null
                && !dep.getSpec().getTemplate().getSpec().getContainers().isEmpty()) {
            Container first = dep.getSpec().getTemplate().getSpec().getContainers().get(0);
            if (first.getImage() != null) {
                image = first.getImage();
            }
        }

        return new WorkloadSummary(
                uid,
                namespace,
                name,
                "Deployment",
                desired,
                ready,
                available,
                image,
                labels,
                Instant.now()
        );
    }

    private PodSummary toPodSummary(Pod pod) {
        String name = pod.getMetadata() != null ? pod.getMetadata().getName() : "unknown";
        String namespace = pod.getMetadata() != null ? pod.getMetadata().getNamespace() : "default";
        String phase = pod.getStatus() != null && pod.getStatus().getPhase() != null
                ? pod.getStatus().getPhase() : "Unknown";
        String nodeName = pod.getSpec() != null && pod.getSpec().getNodeName() != null
                ? pod.getSpec().getNodeName() : "";
        String podIp = pod.getStatus() != null && pod.getStatus().getPodIP() != null
                ? pod.getStatus().getPodIP() : "";

        boolean ready = false;
        int restarts = 0;
        if (pod.getStatus() != null && pod.getStatus().getContainerStatuses() != null) {
            List<ContainerStatus> statuses = pod.getStatus().getContainerStatuses();
            ready = !statuses.isEmpty() && statuses.stream().allMatch(cs -> Boolean.TRUE.equals(cs.getReady()));
            restarts = statuses.stream().mapToInt(cs -> cs.getRestartCount() != null ? cs.getRestartCount() : 0).sum();
        }
        return new PodSummary(name, namespace, phase, ready, restarts, nodeName, podIp);
    }

    @Override
    public void close() {
        client.close();
    }
}
