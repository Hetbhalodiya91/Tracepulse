package io.tracepulse.agent.service;

import io.tracepulse.agent.config.AgentProperties;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.kubernetes.KubernetesClusterClient;
import io.tracepulse.agent.kubernetes.SimulatedKubernetesClusterClient;
import io.tracepulse.core.model.AgentHeartbeatPayload;
import io.tracepulse.core.model.ClusterConnectionInfo;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.ClusterStatus;
import io.tracepulse.core.model.DeploymentMetrics;
import io.tracepulse.core.model.DatabaseHealth;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;
import io.tracepulse.core.model.WorkloadMetrics;
import jakarta.annotation.PreDestroy;
import org.springframework.stereotype.Service;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

import java.sql.SQLException;
import java.time.Instant;
import java.util.List;

/**
 * Facade over the active {@link KubernetesClusterClient} implementation.
 */
@Service
public class AgentClusterService {

    private final AgentProperties properties;
    private final KubernetesClusterClient clusterClient;

    private final WorkloadMetricsCollector metricsCollector;
    private final String metricsCluster;
    private final PostgresMonitor database;

    public AgentClusterService(AgentProperties properties, PostgresMonitor database,
                               @Value("${tracepulse.prometheus.url:http://localhost:9090}") String prometheusUrl,
                               @Value("${tracepulse.prometheus.cluster:}") String metricsCluster,
                               @Value("${tracepulse.metrics.query-cache-ms:1000}") long queryCacheMs) {
        this.properties = properties;
        this.database = database;
        this.metricsCollector = new WorkloadMetricsCollector(new PrometheusMetrics(prometheusUrl), queryCacheMs);
        this.metricsCluster = metricsCluster.isBlank() ? properties.getClusterName() : metricsCluster;
        if (properties.getMode() == ClusterMode.KUBERNETES) {
            this.clusterClient = Fabric8KubernetesClusterClient.create(
                    properties.getKubeconfigPath(),
                    properties.getKubeContext()
            );
        } else {
            this.clusterClient = new SimulatedKubernetesClusterClient();
        }
    }

    public ClusterConnectionInfo health() {
        return clusterClient.testConnection();
    }

    public DatabaseHealth databaseHealth() {
        return database.health();
    }

    public List<String> listNamespaces() {
        return clusterClient.listNamespaces();
    }

    public List<WorkloadSummary> listWorkloads(String namespace) {
        return clusterClient.listDeployments(namespace);
    }

    public List<DeploymentMetrics> workloadMetrics(String namespace) {
        return metricsCollector.collect(metricsCluster, listWorkloads(namespace), properties.getMode() == ClusterMode.KUBERNETES);
    }

    public KubernetesClusterClient clusterClient() {
        return clusterClient;
    }

    public WorkloadMetrics workloadMetric(WorkloadSummary workload) {
        return metricsCollector.collect(metricsCluster, List.of(workload),
                properties.getMode() == ClusterMode.KUBERNETES).getFirst().sample();
    }

    public List<PodSummary> listPods(String namespace, String name) {
        return clusterClient.listPods(namespace, name);
    }

    public ScaleResult scaleDeployment(String namespace, String name, int desiredReplicas, String reason) {
        var current = clusterClient.deployment(namespace, name)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Deployment not found"));
        if (desiredReplicas > current.desiredReplicas()) {
            int connections = clusterClient.customScalerConnectionsPerPod(namespace, name);
            if (connections > 0 || database.configured()) {
                int cap;
                try {
                    cap = database.replicaCap(current.desiredReplicas(), current.readyReplicas(), connections);
                } catch (SQLException ex) {
                    cap = current.desiredReplicas();
                }
                if (desiredReplicas > cap) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT,
                            "PostgreSQL connection budget permits at most " + cap + " replicas");
                }
            }
        }
        return clusterClient.scaleDeployment(namespace, name, desiredReplicas, reason);
    }

    public AgentHeartbeatPayload buildHeartbeat() {
        return buildHeartbeat(null);
    }

    public AgentHeartbeatPayload buildHeartbeat(String namespace) {
        ClusterConnectionInfo info = health();
        List<WorkloadSummary> workloads = info.connected() ? listWorkloads(namespace) : List.of();
        return new AgentHeartbeatPayload(
                properties.getAgentId(),
                properties.getClusterName(),
                properties.getMode(),
                info.connected() ? ClusterStatus.CONNECTED : ClusterStatus.DEGRADED,
                info.kubernetesVersion(),
                workloads,
                Instant.now()
        );
    }

    @PreDestroy
    public void shutdown() throws Exception {
        if (clusterClient instanceof AutoCloseable closeable) {
            closeable.close();
        }
    }
}
