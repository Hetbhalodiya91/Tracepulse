package io.tracepulse.agent.kubernetes;

import io.tracepulse.core.model.ClusterConnectionInfo;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;

import java.util.List;
import java.util.Optional;

/**
 * Abstraction for discovering namespaces/workloads and scaling deployments in a cluster.
 */
public interface KubernetesClusterClient {

    ClusterConnectionInfo testConnection();

    List<String> listNamespaces();

    List<WorkloadSummary> listDeployments(String namespace);
    default Optional<WorkloadSummary> deployment(String namespace, String name) {
        return listDeployments(namespace).stream().filter(item -> item.name().equals(name)).findFirst();
    }
    default boolean hasHpa(String namespace, String name) {
        return false;
    }
    default boolean hasCustomScaler(String namespace, String name) {
        return false;
    }
    default int customScalerConnectionsPerPod(String namespace, String name) {
        return 0;
    }

    List<PodSummary> listPods(String namespace, String deploymentName);

    ScaleResult scaleDeployment(String namespace, String deploymentName, int desiredReplicas, String reason);
}
