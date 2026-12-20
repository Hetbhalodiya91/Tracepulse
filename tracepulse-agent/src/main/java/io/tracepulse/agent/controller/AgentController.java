package io.tracepulse.agent.controller;

import io.tracepulse.agent.service.AgentClusterService;
import io.tracepulse.core.model.ClusterConnectionInfo;
import io.tracepulse.core.model.DeploymentMetrics;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleRequest;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * Local and control-plane facing REST API exposed by tracepulse-agent.
 */
@RestController
@RequestMapping("/agent/v1")
@ConditionalOnProperty(name = "tracepulse.agent.http-api-enabled", havingValue = "true")
public class AgentController {

    private final AgentClusterService clusterService;

    public AgentController(AgentClusterService clusterService) {
        this.clusterService = clusterService;
    }

    @GetMapping("/health")
    public ClusterConnectionInfo health() {
        return clusterService.health();
    }

    @GetMapping("/namespaces")
    public List<String> namespaces() {
        return clusterService.listNamespaces();
    }

    @GetMapping("/workloads")
    public List<WorkloadSummary> workloads(@RequestParam(required = false) String namespace) {
        return clusterService.listWorkloads(namespace);
    }

    @GetMapping("/workload-metrics")
    public List<DeploymentMetrics> workloadMetrics(@RequestParam(required = false) String namespace) {
        return clusterService.workloadMetrics(namespace);
    }

    @GetMapping("/workloads/{namespace}/{name}/controllers")
    public Controllers controllers(@PathVariable String namespace, @PathVariable String name) {
        var client = clusterService.clusterClient();
        return new Controllers(client.hasHpa(namespace, name), client.hasCustomScaler(namespace, name));
    }

    public record Controllers(boolean hpa, boolean customScaler) {}

    @GetMapping("/workloads/{namespace}/{name}/pods")
    public List<PodSummary> pods(@PathVariable String namespace, @PathVariable String name) {
        return clusterService.listPods(namespace, name);
    }

    @PostMapping("/workloads/{namespace}/{name}/scale")
    public ResponseEntity<ScaleResult> scale(
            @PathVariable String namespace,
            @PathVariable String name,
            @Valid @RequestBody ScaleRequest request
    ) {
        ScaleResult result = clusterService.scaleDeployment(
                namespace,
                name,
                request.desiredReplicas(),
                request.reason()
        );
        return ResponseEntity.ok(result);
    }
}
