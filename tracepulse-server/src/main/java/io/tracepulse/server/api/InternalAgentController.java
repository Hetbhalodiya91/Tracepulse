package io.tracepulse.server.api;

import io.tracepulse.core.model.AgentHeartbeatPayload;
import io.tracepulse.core.model.AgentPolicySync;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.security.SecurityProperties;
import io.tracepulse.server.service.AgentSyncService;
import io.tracepulse.server.service.ClusterWorkloadService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;

@RestController
@RequestMapping("/api/v1/internal/agents")
public class InternalAgentController {

    private final ClusterWorkloadService clusterWorkloadService;
    private final SecurityProperties securityProperties;
    private final ClusterRepository clusters;
    private final AgentSyncService agentSync;

    public InternalAgentController(
            ClusterWorkloadService clusterWorkloadService,
            SecurityProperties securityProperties,
            ClusterRepository clusters,
            AgentSyncService agentSync
    ) {
        this.clusterWorkloadService = clusterWorkloadService;
        this.securityProperties = securityProperties;
        this.clusters = clusters;
        this.agentSync = agentSync;
    }

    @PostMapping("/heartbeat")
    public ResponseEntity<Void> heartbeat(
            @RequestHeader(value = "X-TracePulse-Agent-Token", required = false) String token,
            @RequestBody AgentHeartbeatPayload payload
    ) {
        String configured = securityProperties.getAgentToken();
        if (configured == null || configured.isBlank() || token == null || !MessageDigest.isEqual(
                configured.getBytes(StandardCharsets.UTF_8), token.getBytes(StandardCharsets.UTF_8))) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid agent token");
        }
        var matches = clusters.findByNameAndAgentUrlIsNotNull(payload.clusterName());
        if (matches.size() != 1) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Register a uniquely named remote cluster");
        }
        clusterWorkloadService.ingestAgentHeartbeat(matches.getFirst(), payload);
        return ResponseEntity.accepted().build();
    }

    @PostMapping("/{clusterId}/sync")
    public List<AgentPolicySync.Policy> sync(@PathVariable String clusterId,
                                          @RequestHeader(value = "X-TracePulse-Agent-Token", required = false) String token,
                                          @RequestBody AgentPolicySync.Report report) {
        return agentSync.sync(clusterId, token, report);
    }
}
