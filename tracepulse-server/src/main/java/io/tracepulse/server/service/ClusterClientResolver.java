package io.tracepulse.server.service;

import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.kubernetes.KubernetesClusterClient;
import io.tracepulse.agent.kubernetes.SimulatedKubernetesClusterClient;
import io.tracepulse.agent.service.PrometheusMetrics;
import io.tracepulse.agent.service.WorkloadMetricsCollector;
import io.tracepulse.agent.controller.AgentController.Controllers;
import io.tracepulse.core.model.ClusterConnectionInfo;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.DeploymentMetrics;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleRequest;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;
import io.tracepulse.server.domain.ClusterEntity;
import jakarta.annotation.PreDestroy;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.http.MediaType;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.net.http.HttpClient;
import java.time.Duration;

/**
 * Resolves the appropriate {@link KubernetesClusterClient} for a registered cluster:
 * remote agent HTTP client, local Fabric8 Kubernetes client, or in-memory simulator.
 */
@Component
public class ClusterClientResolver {

    private final Map<String, KubernetesClusterClient> cache = new ConcurrentHashMap<>();
    private final WorkloadMetricsCollector metrics;
    private final MetricInventoryCache metricInventory;

    public ClusterClientResolver(@Value("${tracepulse.prometheus.url:http://localhost:9090}") String url,
                                 @Value("${tracepulse.metrics.inventory-cache-ms:1000}") long inventoryCacheMs,
                                 @Value("${tracepulse.metrics.query-cache-ms:1000}") long queryCacheMs) {
        metrics = new WorkloadMetricsCollector(new PrometheusMetrics(url), queryCacheMs);
        metricInventory = new MetricInventoryCache(inventoryCacheMs, System::nanoTime);
    }

    public List<DeploymentMetrics> collectMetrics(ClusterEntity cluster, String namespace) {
        KubernetesClusterClient client = resolve(cluster);
        if (client instanceof RemoteAgentClusterClient remote) {
            return remote.metrics(namespace);
        }
        var deployments = cluster.getMode() == ClusterMode.KUBERNETES
                ? metricInventory.get(cluster.getId(), namespace, () -> client.listDeployments(namespace))
                : client.listDeployments(namespace);
        return metrics.collect(cluster.getName(), deployments, cluster.getMode() == ClusterMode.KUBERNETES);
    }

    public KubernetesClusterClient resolve(ClusterEntity cluster) {
        return cache.computeIfAbsent(cluster.getId(), id -> createClient(cluster));
    }

    public void evict(String clusterId) {
        metricInventory.invalidate(clusterId);
        KubernetesClusterClient removed = cache.remove(clusterId);
        if (removed instanceof AutoCloseable closeable) {
            try {
                closeable.close();
            } catch (Exception ignored) {
            }
        }
    }

    public void invalidateMetricInventory(String clusterId) {
        metricInventory.invalidate(clusterId);
    }

    private KubernetesClusterClient createClient(ClusterEntity cluster) {
        if (cluster.getAgentUrl() != null && !cluster.getAgentUrl().isBlank()) {
            return new RemoteAgentClusterClient(cluster.getAgentUrl());
        }
        if (cluster.getMode() == ClusterMode.KUBERNETES) {
            return Fabric8KubernetesClusterClient.create(
                    cluster.getKubeconfigPath(),
                    cluster.getKubeContext()
            );
        }
        return new SimulatedKubernetesClusterClient();
    }

    @PreDestroy
    public void shutdown() {
        cache.keySet().forEach(this::evict);
    }

    private static final class RemoteAgentClusterClient implements KubernetesClusterClient {

        private final String baseUrl;
        private final RestClient restClient;

        private RemoteAgentClusterClient(String agentUrl) {
            this.baseUrl = agentUrl.replaceAll("/$", "");
            var factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(3)).build());
            factory.setReadTimeout(Duration.ofSeconds(25));
            this.restClient = RestClient.builder().baseUrl(baseUrl).requestFactory(factory).build();
        }

        private List<DeploymentMetrics> metrics(String namespace) {
            return restClient.get().uri(builder -> {
                builder.path("/agent/v1/workload-metrics");
                if (namespace != null && !namespace.isBlank()) {
                    builder.queryParam("namespace", namespace);
                }
                return builder.build();
            }).retrieve().body(new ParameterizedTypeReference<>() {});
        }

        private Controllers controllers(String namespace, String name) {
            return restClient.get().uri("/agent/v1/workloads/{ns}/{name}/controllers", namespace, name)
                    .retrieve().body(Controllers.class);
        }

        @Override
        public boolean hasHpa(String namespace, String name) {
            return controllers(namespace, name).hpa();
        }

        @Override
        public boolean hasCustomScaler(String namespace, String name) {
            return controllers(namespace, name).customScaler();
        }

        @Override
        public ClusterConnectionInfo testConnection() {
            return restClient.get()
                    .uri(baseUrl + "/agent/v1/health")
                    .retrieve()
                    .body(ClusterConnectionInfo.class);
        }

        @Override
        public List<String> listNamespaces() {
            return restClient.get()
                    .uri(baseUrl + "/agent/v1/namespaces")
                    .retrieve()
                    .body(new ParameterizedTypeReference<>() {});
        }

        @Override
        public List<WorkloadSummary> listDeployments(String namespace) {
            String uri = (namespace != null && !namespace.isBlank())
                    ? baseUrl + "/agent/v1/workloads?namespace=" + namespace
                    : baseUrl + "/agent/v1/workloads";
            return restClient.get()
                    .uri(uri)
                    .retrieve()
                    .body(new ParameterizedTypeReference<>() {});
        }

        @Override
        public List<PodSummary> listPods(String namespace, String deploymentName) {
            return restClient.get()
                    .uri(baseUrl + "/agent/v1/workloads/{ns}/{name}/pods", namespace, deploymentName)
                    .retrieve()
                    .body(new ParameterizedTypeReference<>() {});
        }

        @Override
        public ScaleResult scaleDeployment(String namespace, String deploymentName, int desiredReplicas, String reason) {
            try {
                return restClient.post()
                        .uri(baseUrl + "/agent/v1/workloads/{ns}/{name}/scale", namespace, deploymentName)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(new ScaleRequest(desiredReplicas, reason))
                        .retrieve()
                        .body(ScaleResult.class);
            } catch (HttpClientErrorException.Conflict ex) {
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "The remote agent blocked scaling under its PostgreSQL connection budget", ex);
            }
        }
    }
}
