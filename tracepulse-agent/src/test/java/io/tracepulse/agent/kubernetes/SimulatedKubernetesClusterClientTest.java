package io.tracepulse.agent.kubernetes;

import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class SimulatedKubernetesClusterClientTest {

    @Test
    void discoversDefaultNamespacesAndWorkloadsAndScalesReplicas() {
        SimulatedKubernetesClusterClient client = new SimulatedKubernetesClusterClient();

        assertThat(client.testConnection().connected()).isTrue();
        assertThat(client.testConnection().mode()).isEqualTo(ClusterMode.SIMULATED);
        assertThat(client.listNamespaces()).containsExactly("production", "staging");

        List<WorkloadSummary> prodWorkloads = client.listDeployments("production");
        assertThat(prodWorkloads).hasSize(2);

        ScaleResult result = client.scaleDeployment("production", "ecommerce-api", 5, "Traffic spike test");
        assertThat(result.success()).isTrue();
        assertThat(result.previousReplicas()).isEqualTo(2);
        assertThat(result.desiredReplicas()).isEqualTo(5);

        List<PodSummary> pods = client.listPods("production", "ecommerce-api");
        assertThat(pods).hasSize(5);
        assertThat(pods).allMatch(PodSummary::ready);
    }

    @Test
    void throwsWhenScalingUnknownDeployment() {
        SimulatedKubernetesClusterClient client = new SimulatedKubernetesClusterClient();

        assertThatThrownBy(() -> client.scaleDeployment("production", "missing-app", 3, "test"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("missing-app");
    }
}
