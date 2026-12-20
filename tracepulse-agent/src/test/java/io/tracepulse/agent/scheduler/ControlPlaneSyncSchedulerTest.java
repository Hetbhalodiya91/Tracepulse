package io.tracepulse.agent.scheduler;

import com.sun.net.httpserver.HttpServer;
import io.tracepulse.agent.config.AgentProperties;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.operator.AgentLeadership;
import io.tracepulse.agent.service.AgentClusterService;
import io.tracepulse.core.model.AgentHeartbeatPayload;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.ClusterStatus;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class ControlPlaneSyncSchedulerTest {
    @Test
    void syncUsesHttp11WithoutAnUpgradeHeaderOnCleartextConnections() throws IOException {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        String clusterId = UUID.randomUUID().toString();
        var method = new AtomicReference<String>();
        var upgrade = new AtomicReference<String>();
        server.createContext("/api/v1/internal/agents/" + clusterId + "/sync", exchange -> {
            try (exchange) {
                method.set(exchange.getRequestMethod());
                upgrade.set(exchange.getRequestHeaders().getFirst("Upgrade"));
                exchange.getRequestBody().readAllBytes();
                byte[] response = "[]".getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, response.length);
                exchange.getResponseBody().write(response);
            }
        });
        server.start();
        try {
            var properties = new AgentProperties();
            properties.setClusterId(clusterId);
            properties.setAgentToken("test-agent-token");
            properties.setServerUrl("http://127.0.0.1:" + server.getAddress().getPort());
            var cluster = mock(AgentClusterService.class);
            when(cluster.clusterClient()).thenReturn(mock(Fabric8KubernetesClusterClient.class));
            when(cluster.buildHeartbeat("demo")).thenReturn(new AgentHeartbeatPayload(
                    "test-agent", "test-cluster", ClusterMode.KUBERNETES, ClusterStatus.DEGRADED,
                    null, List.of(), Instant.now()));
            var leadership = mock(AgentLeadership.class);
            when(leadership.isLeading()).thenReturn(true);

            new ControlPlaneSyncScheduler(properties, cluster, leadership, "demo", true).sendHeartbeat();

            assertThat(method.get()).isEqualTo("POST");
            assertThat(upgrade.get()).isNull();
        } finally {
            server.stop(0);
        }
    }
}
