package io.tracepulse.agent.kubernetes;

import com.sun.net.httpserver.HttpServer;
import io.fabric8.kubernetes.api.model.NamespaceBuilder;
import io.fabric8.kubernetes.api.model.NodeBuilder;
import io.fabric8.kubernetes.api.model.PodBuilder;
import io.fabric8.kubernetes.api.model.Quantity;
import io.fabric8.kubernetes.api.model.ServiceBuilder;
import io.fabric8.kubernetes.api.model.apps.DeploymentBuilder;
import io.fabric8.kubernetes.api.model.autoscaling.v2.HorizontalPodAutoscalerBuilder;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.ConfigBuilder;
import io.fabric8.kubernetes.client.KubernetesClientBuilder;
import io.fabric8.kubernetes.client.server.mock.EnableKubernetesMockClient;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

@EnableKubernetesMockClient(crud = true)
class Fabric8KubernetesClusterClientTest {

    KubernetesClient client;

    @Test
    void plannedForecastCapacityUsesAllocatableRequestsAndHoldsWithUnscheduledPods() {
        client.nodes().resource(new NodeBuilder().withNewMetadata().withName("worker-a").endMetadata()
                .withNewSpec().endSpec().withNewStatus()
                .addToAllocatable(Map.of("cpu", new Quantity("500m"), "memory", new Quantity("512Mi"), "pods", new Quantity("4")))
                .addNewCondition().withType("Ready").withStatus("True").endCondition().endStatus().build()).create();
        var deployment = client.apps().deployments().inNamespace("demo").resource(new DeploymentBuilder()
                .withNewMetadata().withName("api").addToAnnotations("tracepulse.io/allow-predictive-scaling", "true").endMetadata()
                .withNewSpec().withReplicas(1)
                .withNewTemplate().withNewMetadata().endMetadata()
                .withNewSpec().addNewContainer().withName("app").withImage("app:test").withNewResources()
                .addToRequests(Map.of("cpu", new Quantity("100m"), "memory", new Quantity("128Mi")))
                .endResources().endContainer().endSpec().endTemplate().endSpec()
                .withNewStatus().withAvailableReplicas(1).endStatus().build()).create();
        var assigned = new PodBuilder().withNewMetadata().withName("using-capacity").endMetadata()
                .withNewSpec().withNodeName("worker-a").addNewContainer().withName("pod").withImage("app:test")
                .withNewResources().addToRequests(Map.of("cpu", new Quantity("375m"), "memory", new Quantity("256Mi")))
                .endResources().endContainer().endSpec().build();
        client.pods().inNamespace("demo").resource(assigned).create();
        assertThat(SchedulingCapacity.additionalReplicas(client, "demo", "api", deployment.getMetadata().getUid(), 1)).isEqualTo(1);
        client.pods().inNamespace("demo").resource(new PodBuilder(assigned).editMetadata().withName("awaiting-placement")
                .endMetadata().editSpec().withNodeName(null).endSpec()
                .withNewStatus().addNewCondition().withType("PodScheduled").withStatus("False")
                .withReason("Unschedulable").withMessage("Insufficient cpu").endCondition().endStatus().build()).create();
        assertThat(SchedulingCapacity.additionalReplicas(client, "demo", "api", deployment.getMetadata().getUid(), 1)).isZero();
        assertThat(SchedulingCapacity.snapshot(client).pending()).singleElement().satisfies(pod -> {
            assertThat(pod.reason()).isEqualTo("Insufficient cpu");
            assertThat(pod.namespace()).isEqualTo("demo");
        });
    }

    @Test
    void topologyUsesExplicitServiceSelectorsAndKeepsOtherServicesUnlinked() {
        String namespace = "demo";
        client.apps().deployments().inNamespace(namespace).resource(new DeploymentBuilder()
                .withNewMetadata().withName("checkout").withNamespace(namespace)
                .addToAnnotations("deployment.kubernetes.io/revision", "2").endMetadata()
                .withNewSpec().withReplicas(2)
                .withNewTemplate().withNewMetadata().addToLabels("app", "checkout").endMetadata()
                .withNewSpec().addNewContainer().withName("app").withImage("app:test").endContainer().endSpec()
                .endTemplate().endSpec().withNewStatus().withReadyReplicas(1).endStatus().build()).create();
        for (String name : List.of("checkout-service", "other-service")) {
            client.services().inNamespace(namespace).resource(new ServiceBuilder()
                    .withNewMetadata().withName(name).withNamespace(namespace).endMetadata()
                    .withNewSpec().addToSelector("app", name.startsWith("checkout") ? "checkout" : "other")
                    .addNewPort().withName("http").withPort(80).withNodePort(30080).endPort()
                    .addNewPort().withName("postgres").withPort(5432).endPort().endSpec()
                    .build()).create();
        }
        var snapshot = InfrastructureDiscovery.read(client, namespace);
        assertThat(snapshot.webRoutes()).singleElement().satisfies(route -> {
            assertThat(route.service()).isEqualTo("checkout-service");
            assertThat(route.deployment()).isEqualTo("checkout");
            assertThat(route.nodePort()).isEqualTo(30080);
        });
        assertThat(snapshot.nodes()).hasSize(3);
        assertThat(snapshot.links()).containsExactly(new io.tracepulse.core.model.InfrastructureSnapshot.Link(
                "SERVICE", "checkout-service", "DEPLOYMENT", "checkout"));
        assertThat(snapshot.releases().getFirst().currentRevision()).isEqualTo(2L);
    }

    @Test
    void acceptsAdditionalVersionFieldsReportedByNewerClusters() throws IOException {
        var api = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        api.createContext("/version", exchange -> {
            byte[] json = "{\"gitVersion\":\"v1.37.0\",\"emulationMinor\":\"37\"}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, json.length);
            try (var body = exchange.getResponseBody()) {
                body.write(json);
            }
        });
        api.start();
        var configuration = new ConfigBuilder().withMasterUrl("http://127.0.0.1:" + api.getAddress().getPort())
                .withNamespace("tracepulse-demo").build();
        try (var live = new KubernetesClientBuilder().withConfig(configuration).build()) {
            var result = new Fabric8KubernetesClusterClient(live).testConnection();
            assertThat(result.connected()).isTrue();
            assertThat(result.kubernetesVersion()).isEqualTo("v1.37.0");
        } finally {
            api.stop(0);
        }
    }

    @Test
    void identifiesOnlyHorizontalPodAutoscalersThatTargetTheDeployment() {
        client.autoscaling().v2().horizontalPodAutoscalers().inNamespace("tracepulse-demo").resource(
                new HorizontalPodAutoscalerBuilder()
                        .withNewMetadata().withName("api-autoscaler").endMetadata()
                        .withNewSpec().withMinReplicas(1).withMaxReplicas(5)
                        .withNewScaleTargetRef().withApiVersion("apps/v1").withKind("Deployment")
                        .withName("ecommerce-api").endScaleTargetRef().endSpec().build()).create();

        var adapter = new Fabric8KubernetesClusterClient(client);
        assertThat(adapter.hasHpa("tracepulse-demo", "ecommerce-api")).isTrue();
        assertThat(adapter.hasHpa("tracepulse-demo", "worker")).isFalse();
    }

    @Test
    void discoversNamespacesDeploymentsPodsAndScalesViaScaleSubresource() {
        client.namespaces().resource(new NamespaceBuilder()
                .withNewMetadata().withName("tracepulse-demo").endMetadata()
                .build()).create();
        client.namespaces().resource(new NamespaceBuilder()
                .withNewMetadata().withName("kube-system").endMetadata()
                .build()).create();

        client.apps().deployments().inNamespace("tracepulse-demo").resource(
                new DeploymentBuilder()
                        .withNewMetadata()
                        .withName("ecommerce-api")
                        .withNamespace("tracepulse-demo")
                        .withUid("dep-uid-1")
                        .endMetadata()
                        .withNewSpec()
                        .withReplicas(2)
                        .withNewSelector().withMatchLabels(Map.of("app", "ecommerce-api")).endSelector()
                        .withNewTemplate()
                        .withNewMetadata().withLabels(Map.of("app", "ecommerce-api")).endMetadata()
                        .withNewSpec()
                        .addNewContainer().withName("web").withImage("nginx:1.27-alpine").endContainer()
                        .endSpec()
                        .endTemplate()
                        .endSpec()
                        .withNewStatus()
                        .withReadyReplicas(2)
                        .withAvailableReplicas(2)
                        .endStatus()
                        .build()
        ).create();

        client.pods().inNamespace("tracepulse-demo").resource(
                new PodBuilder()
                        .withNewMetadata()
                        .withName("ecommerce-api-pod-1")
                        .withNamespace("tracepulse-demo")
                        .withLabels(Map.of("app", "ecommerce-api"))
                        .endMetadata()
                        .withNewSpec().withNodeName("kind-control-plane").endSpec()
                        .withNewStatus()
                        .withPhase("Running")
                        .withPodIP("10.244.0.12")
                        .addNewContainerStatus().withName("web").withReady(true).withRestartCount(0).endContainerStatus()
                        .endStatus()
                        .build()
        ).create();

        Fabric8KubernetesClusterClient adapter = new Fabric8KubernetesClusterClient(client);

        assertThat(adapter.listNamespaces()).containsExactly("tracepulse-demo");

        List<WorkloadSummary> workloads = adapter.listDeployments("tracepulse-demo");
        assertThat(workloads).hasSize(1);
        assertThat(workloads.get(0).name()).isEqualTo("ecommerce-api");
        assertThat(workloads.get(0).desiredReplicas()).isEqualTo(2);
        assertThat(workloads.get(0).image()).isEqualTo("nginx:1.27-alpine");

        List<PodSummary> pods = adapter.listPods("tracepulse-demo", "ecommerce-api");
        assertThat(pods).hasSize(1);
        assertThat(pods.get(0).ready()).isTrue();

        ScaleResult result = adapter.scaleDeployment("tracepulse-demo", "ecommerce-api", 4, "Manual Sprint 1 test");
        assertThat(result.success()).isTrue();
        assertThat(result.previousReplicas()).isEqualTo(2);
        assertThat(result.desiredReplicas()).isEqualTo(4);
    }
}
