package io.tracepulse.agent.scheduler;

import io.tracepulse.agent.config.AgentProperties;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.kubernetes.InfrastructureDiscovery;
import io.tracepulse.agent.operator.SyncedPolicies;
import io.tracepulse.agent.operator.AgentLeadership;
import io.tracepulse.agent.service.AgentClusterService;
import io.tracepulse.core.model.AgentHeartbeatPayload;
import io.tracepulse.core.model.AgentPolicySync;
import io.tracepulse.core.model.ClusterStatus;
import io.tracepulse.core.model.InfrastructureSnapshot;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Periodically pushes cluster heartbeats and discovered workloads to tracepulse-server
 * when running in centralized control-plane mode.
 */
@Component
public class ControlPlaneSyncScheduler {

    private static final Logger log = LoggerFactory.getLogger(ControlPlaneSyncScheduler.class);

    private final AgentProperties properties;
    private final AgentClusterService clusterService;
    private final RestClient restClient;
    private final SyncedPolicies syncedPolicies;
    private final String namespace;
    private final AgentLeadership leadership;
    private final AtomicBoolean discovering = new AtomicBoolean();
    private volatile InfrastructureSnapshot lastInfrastructure;
    private volatile Instant lastInfrastructureAttempt = Instant.EPOCH;

    public ControlPlaneSyncScheduler(AgentProperties properties, AgentClusterService clusterService, AgentLeadership leadership,
                                     @Value("${tracepulse.agent.operator-namespace:}") String namespace,
                                     @Value("${tracepulse.agent.operator-enabled:false}") boolean operatorEnabled) {
        this.properties = properties;
        this.clusterService = clusterService;
        this.namespace = namespace;
        this.leadership = leadership;
        var http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3));
        String serverUrl = properties.getServerUrl();
        if (serverUrl != null && serverUrl.regionMatches(true, 0, "http://", 0, "http://".length())) {
            // Cleartext HTTP/2 upgrades can stall at the dashboard's development proxy.
            http.version(HttpClient.Version.HTTP_1_1);
        }
        var factory = new JdkClientHttpRequestFactory(http.build());
        factory.setReadTimeout(Duration.ofSeconds(15));
        this.restClient = RestClient.builder().requestFactory(factory).build();
        if (properties.getClusterId().isBlank()) {
            syncedPolicies = null;
            return;
        }
        UUID.fromString(properties.getClusterId());
        if (!(clusterService.clusterClient() instanceof Fabric8KubernetesClusterClient client)
                || !operatorEnabled || namespace.isBlank() || properties.getAgentToken().isBlank()) {
            throw new IllegalStateException("Agent enrollment requires Kubernetes mode, an enabled namespace-scoped operator, and an agent token");
        }
        var endpoint = URI.create(properties.getServerUrl());
        if (endpoint.getHost() == null || endpoint.getUserInfo() != null || endpoint.getFragment() != null
                || endpoint.getQuery() != null || !("https".equalsIgnoreCase(endpoint.getScheme())
                || "http".equalsIgnoreCase(endpoint.getScheme()) && Set.of("localhost", "127.0.0.1", "[::1]").contains(endpoint.getHost()))) {
            throw new IllegalStateException("Agent enrollment requires an HTTPS control-plane URL or direct loopback HTTP for development");
        }
        syncedPolicies = new SyncedPolicies(client.kubernetesClient(), namespace, properties.getClusterId());
    }

    @Scheduled(fixedDelayString = "${tracepulse.agent.heartbeat-interval-ms:15000}")
    public void sendHeartbeat() {
        String serverUrl = properties.getServerUrl();
        if (serverUrl == null || serverUrl.isBlank()) {
            return;
        }
        try {
            if (syncedPolicies != null) {
                if (leadership.isLeading()) {
                    synchronize(serverUrl);
                }
                return;
            }
            AgentHeartbeatPayload payload = clusterService.buildHeartbeat();
            String endpoint = serverUrl.replaceAll("/$", "") + "/api/v1/internal/agents/heartbeat";
            var requestSpec = restClient.post()
                    .uri(endpoint)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(payload);
            if (properties.getAgentToken() != null && !properties.getAgentToken().isBlank()) {
                requestSpec.header("X-TracePulse-Agent-Token", properties.getAgentToken());
            }
            requestSpec.retrieve().toBodilessEntity();
            log.debug("Sent heartbeat for cluster {} ({} workloads)",
                    payload.clusterName(), payload.workloads().size());
        } catch (Exception ex) {
            log.warn("Failed to sync heartbeat to {}: {}", serverUrl, ex.getMessage());
        }
    }

    private void synchronize(String serverUrl) {
        var heartbeat = clusterService.buildHeartbeat(namespace);
        var metrics = heartbeat.status() == ClusterStatus.CONNECTED ? clusterService.workloadMetrics(namespace) : List.<io.tracepulse.core.model.DeploymentMetrics>of();
        var decisions = heartbeat.status() == ClusterStatus.CONNECTED ? syncedPolicies.decisions() : List.<AgentPolicySync.Decision>of();
        String endpoint = serverUrl.replaceAll("/$", "") + "/api/v1/internal/agents/{clusterId}/sync";
        List<AgentPolicySync.Policy> policies = restClient.post().uri(endpoint, properties.getClusterId())
                .contentType(MediaType.APPLICATION_JSON)
                .header("X-TracePulse-Agent-Token", properties.getAgentToken())
                .body(new AgentPolicySync.Report(heartbeat, metrics, decisions, clusterService.databaseHealth(),
                        heartbeat.status() == ClusterStatus.CONNECTED ? infrastructure() : null))
                .retrieve().body(new ParameterizedTypeReference<>() {});
        if (policies != null && heartbeat.status() == ClusterStatus.CONNECTED && leadership.isLeading()) {
            syncedPolicies.apply(policies);
        }
    }

    private InfrastructureSnapshot infrastructure() {
        if (lastInfrastructureAttempt.isBefore(Instant.now().minusSeconds(60)) && discovering.compareAndSet(false, true)) {
            lastInfrastructureAttempt = Instant.now();
            Thread.startVirtualThread(() -> {
                try {
                    var client = (Fabric8KubernetesClusterClient) clusterService.clusterClient();
                    lastInfrastructure = InfrastructureDiscovery.read(client.kubernetesClient(), namespace);
                } catch (RuntimeException ex) {
                    log.debug("Optional Kubernetes infrastructure discovery unavailable for namespace {}", namespace, ex);
                } finally {
                    discovering.set(false);
                }
            });
        }
        return lastInfrastructure;
    }
}
