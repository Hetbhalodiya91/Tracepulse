package io.tracepulse.server.intelligence;

import io.tracepulse.server.security.AuthenticatedUser;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

@RestController
@RequestMapping("/api/v1")
class InfrastructureController {
    private final TopologyService topology;
    private final ReleaseIntelligence releases;
    private final AnalysisJobs jobs;
    private final DeploymentActions actions;
    private final PredictivePolicies predictions;
    private final ClusterEfficiency efficiency;

    InfrastructureController(TopologyService topology, ReleaseIntelligence releases, AnalysisJobs jobs,
                             DeploymentActions actions, PredictivePolicies predictions, ClusterEfficiency efficiency) {
        this.topology = topology;
        this.releases = releases;
        this.jobs = jobs;
        this.actions = actions;
        this.predictions = predictions;
        this.efficiency = efficiency;
    }

    @GetMapping("/clusters/{id}/efficiency")
    ClusterEfficiency.Report efficiency(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return efficiency.inspect(user.organizationId(), id);
    }

    @GetMapping("/workloads/{id}/predictive-policy")
    PredictivePolicies.View predictivePolicy(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        jobs.ownedWorkload(user.organizationId(), id);
        return predictions.get(id);
    }

    @PutMapping("/workloads/{id}/predictive-policy")
    PredictivePolicies.View savePredictivePolicy(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id,
                                                @RequestBody PredictivePolicies.Config request) {
        return predictions.save(user, id, request);
    }

    @GetMapping("/workloads/{id}/deployment-actions")
    List<DeploymentActionStore.View> actionHistory(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return actions.history(user.organizationId(), id);
    }

    @PostMapping("/workloads/{id}/deployment-actions")
    @ResponseStatus(HttpStatus.CREATED)
    DeploymentActionStore.View requestAction(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id,
                                             @RequestBody DeploymentActions.Request request) {
        return actions.request(user, id, request);
    }

    @PostMapping("/actions/{id}/{operation}")
    DeploymentActionStore.View decideAction(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id,
                                            @PathVariable String operation) {
        var decision = switch (operation) {
            case "approve" -> DeploymentActionStore.Status.APPROVED;
            case "reject" -> DeploymentActionStore.Status.REJECTED;
            case "cancel" -> DeploymentActionStore.Status.CANCELLED;
            default -> throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Unknown action operation");
        };
        return actions.decide(user, id, decision);
    }

    @GetMapping("/workloads/{id}/release-health")
    ReleaseIntelligence.Assessment releaseHealth(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id,
                                                 @RequestParam(defaultValue = "30") int windowMinutes,
                                                 @RequestParam(defaultValue = "8") int minimumSamples) {
        return releases.inspect(user.organizationId(), jobs.ownedWorkload(user.organizationId(), id), windowMinutes, minimumSamples);
    }

    @GetMapping("/clusters/{id}/topology")
    TopologyService.Topology topology(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id,
                                      @RequestParam(required = false) String namespace) {
        return topology.graph(user.organizationId(), id, namespace);
    }
}
