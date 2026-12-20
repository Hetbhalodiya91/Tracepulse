package io.tracepulse.server.api;

import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleRequest;
import io.tracepulse.server.domain.ScalingEventEntity;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.ClusterWorkloadService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/api/v1/workloads")
public class WorkloadController {

    private final ClusterWorkloadService clusterWorkloadService;

    public WorkloadController(ClusterWorkloadService clusterWorkloadService) {
        this.clusterWorkloadService = clusterWorkloadService;
    }

    @GetMapping("/{id}/pods")
    public List<PodSummary> listPods(
            @AuthenticationPrincipal AuthenticatedUser user,
            @PathVariable String id
    ) {
        return clusterWorkloadService.listPods(user.organizationId(), id);
    }

    @PostMapping("/{id}/scale")
    public ResponseEntity<ClusterWorkloadService.ScaleOutcome> scaleWorkload(
            @AuthenticationPrincipal AuthenticatedUser user,
            @PathVariable String id,
            @Valid @RequestBody ScaleRequest request
    ) {
        return ResponseEntity.ok(clusterWorkloadService.scaleWorkload(
                user,
                id,
                request.desiredReplicas(),
                request.reason()
        ));
    }

    @GetMapping("/{id}/scaling-events")
    public List<ScalingEventEntity> listScalingEvents(
            @AuthenticationPrincipal AuthenticatedUser user,
            @PathVariable String id
    ) {
        return clusterWorkloadService.listScalingEvents(user.organizationId(), id);
    }
}
