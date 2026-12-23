package io.tracepulse.agent.operator;

import io.fabric8.kubernetes.client.extended.leaderelection.LeaderCallbacks;
import io.javaoperatorsdk.operator.Operator;
import io.javaoperatorsdk.operator.api.config.LeaderElectionConfigurationBuilder;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.service.AgentClusterService;
import io.tracepulse.agent.service.PostgresMonitor;
import io.tracepulse.agent.service.PrometheusMetrics;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.UUID;

@Configuration(proxyBeanMethods = false)
public class OperatorConfig {
    @Bean
    PostgresMonitor agentDatabaseMonitor(
            @Value("${tracepulse.database-monitor.url:}") String url,
            @Value("${tracepulse.database-monitor.user:}") String user,
            @Value("${tracepulse.database-monitor.password:}") String password,
            @Value("${tracepulse.database-monitor.connection-headroom:5}") int headroom,
            @Value("${tracepulse.prometheus.url:http://localhost:9090}") String prometheus,
            @Value("${tracepulse.database-monitor.exporter-instance:}") String exporter) {
        return new PostgresMonitor(url, user, password, headroom, new PrometheusMetrics(prometheus), exporter);
    }

    @Bean(initMethod = "start", destroyMethod = "stop")
    @ConditionalOnProperty(name = "tracepulse.agent.operator-enabled", havingValue = "true")
    Operator tracePulseOperator(AgentClusterService agent, PostgresMonitor database, AgentLeadership leadership,
                               @Value("${tracepulse.agent.operator-namespace:}") String namespace) {
        if (!(agent.clusterClient() instanceof Fabric8KubernetesClusterClient kubernetes)) {
            throw new IllegalStateException("TracePulseScaler operator requires KUBERNETES mode");
        }
        Operator operator = new Operator(config -> {
            config.withKubernetesClient(kubernetes.kubernetesClient()).withCloseClientOnStop(false);
            if (!namespace.isBlank()) {
                var election = LeaderElectionConfigurationBuilder.aLeaderElectionConfiguration("tracepulse-scaler")
                        .withLeaseNamespace(namespace).withIdentity(UUID.randomUUID().toString())
                        .withLeaderCallbacks(new LeaderCallbacks(leadership::started, leadership::stopped, leader -> {}))
                        .build();
                config.withLeaderElectionConfiguration(election);
            }
        });
        var reconciler = new ScalerReconciler(agent, kubernetes, database);
        if (namespace.isBlank()) {
            operator.register(reconciler);
        } else {
            operator.register(reconciler, config -> config.settingNamespaces(namespace));
        }
        return operator;
    }
}
