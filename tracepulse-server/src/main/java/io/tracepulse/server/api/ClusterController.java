package io.tracepulse.server.api;

import io.tracepulse.core.model.ClusterConnectionInfo;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.domain.WorkloadEntity;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.ClusterWorkloadService;
import io.tracepulse.server.service.AgentSyncService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/api/v1/clusters")
public class ClusterController {

    private final ClusterWorkloadService clusterWorkloadService;
    private final AgentSyncService agentSync;

    public ClusterController(ClusterWorkloadService clusterWorkloadService, AgentSyncService agentSync) {
        this.clusterWorkloadService = clusterWorkloadService;
        this.agentSync = agentSync;
    }

    @PostMapping("/{id}/agent-token")
    public ResponseEntity<AgentSyncService.Enrollment> enrollAgent(@AuthenticationPrincipal AuthenticatedUser user,
                                                                  @PathVariable String id) {
        return ResponseEntity.ok().cacheControl(org.springframework.http.CacheControl.noStore())
                .body(agentSync.rotateToken(user, id));
    }

    @GetMapping
    public List<ClusterEntity> listClusters(@AuthenticationPrincipal AuthenticatedUser user) {
        return clusterWorkloadService.listClusters(user.organizationId());
    }

    @PostMapping
    public ResponseEntity<ClusterEntity> registerCluster(
            @AuthenticationPrincipal AuthenticatedUser user,
            @Valid @RequestBody RegisterClusterRequest request
    ) {
        ClusterEntity created = clusterWorkloadService.registerCluster(
                user,
                request.name(),
                request.mode(),
                request.agentUrl(),
                request.kubeconfigPath(),
                request.kubeContext()
        );
        return ResponseEntity.ok(created);
    }

    @GetMapping("/{id}")
    public ClusterEntity getCluster(
            @AuthenticationPrincipal AuthenticatedUser user,
            @PathVariable String id
    ) {
        return clusterWorkloadService.getCluster(user.organizationId(), id);
    }

    @PostMapping("/{id}/test")
    public ClusterConnectionInfo testCluster(
            @AuthenticationPrincipal AuthenticatedUser user,
            @PathVariable String id
    ) {
        return clusterWorkloadService.testCluster(user.organizationId(), id);
    }

    @GetMapping("/{id}/namespaces")
    public List<String> listNamespaces(
            @AuthenticationPrincipal AuthenticatedUser user,
            @PathVariable String id
    ) {
        return clusterWorkloadService.listNamespaces(user.organizationId(), id);
    }

    @GetMapping("/{id}/workloads")
    public List<WorkloadEntity> listWorkloads(
            @AuthenticationPrincipal AuthenticatedUser user,
            @PathVariable String id,
            @RequestParam(required = false) String namespace
    ) {
        return clusterWorkloadService.discoverAndSyncWorkloads(user.organizationId(), id, namespace);
    }

    public record RegisterClusterRequest(
            @NotBlank @Size(max = 120) String name,
            @NotNull ClusterMode mode,
            @Size(max = 500) String agentUrl,
            @Size(max = 500) String kubeconfigPath,
            @Size(max = 120) String kubeContext
    ) {
    }
}
