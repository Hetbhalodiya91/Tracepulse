package io.tracepulse.server.api;

import io.tracepulse.core.model.DatabaseHealth;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.DatabaseIncidents;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/v1/incidents")
public class IncidentController {
    private final DatabaseIncidents incidents;

    public IncidentController(DatabaseIncidents incidents) {
        this.incidents = incidents;
    }

    @GetMapping
    public List<DatabaseIncidents.Incident> list(@AuthenticationPrincipal AuthenticatedUser user) {
        return incidents.list(user.organizationId());
    }

    @GetMapping("/database-health/{clusterId}")
    public DatabaseHealth databaseHealth(@AuthenticationPrincipal AuthenticatedUser user,
                                                   @PathVariable String clusterId) {
        return incidents.health(user.organizationId(), clusterId);
    }

    @GetMapping("/database-health/{clusterId}/targets")
    public List<DatabaseIncidents.TargetStatus> databaseTargets(@AuthenticationPrincipal AuthenticatedUser user,
                                                                 @PathVariable String clusterId) {
        return incidents.targetHealth(user.organizationId(), clusterId);
    }

    @PostMapping("/{id}/acknowledge")
    public DatabaseIncidents.Incident acknowledge(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return incidents.acknowledge(user, id);
    }
}
