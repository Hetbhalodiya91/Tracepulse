package io.tracepulse.server.intelligence;

import io.fabric8.kubernetes.client.KubernetesClientException;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.InfrastructureSnapshot.WebRoute;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.ClusterClientResolver;
import io.tracepulse.server.repository.WorkloadRepository;
import io.tracepulse.server.service.NotificationService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Objects;

@RestController
@RequestMapping("/api/v1")
class WebsiteController {
    private final InfrastructureSnapshots snapshots;
    private final WorkloadRepository inventory;
    private final ClusterClientResolver clients;
    private final NotificationService notifications;
    private final boolean rollouts;

    WebsiteController(InfrastructureSnapshots snapshots, WorkloadRepository inventory, ClusterClientResolver clients,
                      NotificationService notifications, @Value("${tracepulse.intelligence.rollouts-enabled:false}") boolean rollouts) {
        this.snapshots = snapshots;
        this.inventory = inventory;
        this.clients = clients;
        this.notifications = notifications;
        this.rollouts = rollouts;
    }

    record Discovery(Instant observedAt, List<WebRoute> routes, boolean direct, boolean actions) {}

    @GetMapping("/clusters/{id}/websites")
    Discovery websites(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id, @RequestParam String namespace) {
        var cluster = snapshots.cluster(user.organizationId(), id);
        var snapshot = snapshots.read(cluster, namespace);
        boolean direct = cluster.getMode() == ClusterMode.KUBERNETES && cluster.getAgentUrl() == null;
        return new Discovery(snapshot == null ? null : snapshot.observedAt(),
                snapshot == null ? null : snapshot.webRoutes(), direct, direct && rollouts);
    }

    @GetMapping("/clusters/{id}/alert-destinations")
    Map<String, Boolean> alerts(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        snapshots.cluster(user.organizationId(), id);
        return Map.of("webhook", notifications.webhookConfigured(id), "slack", notifications.slackConfigured(id));
    }

    record LogTail(String pod, String container, String text, Instant retrievedAt) {}

    @GetMapping("/workloads/{id}/logs")
    ResponseEntity<LogTail> logs(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id,
                                 @RequestParam String pod) {
        if (!"ADMIN".equals(user.role())) throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        if (pod.length() > 253 || !pod.matches("[a-z0-9]([a-z0-9.-]*[a-z0-9])?")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        var workload = inventory.findOwned(id, user.organizationId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        var cluster = snapshots.cluster(user.organizationId(), workload.getClusterId());
        if (cluster.getMode() != ClusterMode.KUBERNETES || cluster.getAgentUrl() != null
                || !(clients.resolve(cluster) instanceof Fabric8KubernetesClusterClient direct)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT);
        }
        var client = direct.kubernetesClient();
        var namespace = workload.getNamespace();
        try {
            var resource = client.pods().inNamespace(namespace).withName(pod);
            var current = resource.get();
            if (current == null || workload.getUid() == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
            var parent = current.getMetadata().getOwnerReferences().stream()
                    .filter(r -> Boolean.TRUE.equals(r.getController()) && "ReplicaSet".equals(r.getKind()))
                    .findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
            var set = client.apps().replicaSets().inNamespace(namespace).withName(parent.getName()).get();
            if (set == null || !Objects.equals(set.getMetadata().getUid(), parent.getUid())
                    || set.getMetadata().getOwnerReferences().stream().noneMatch(r -> Boolean.TRUE.equals(r.getController())
                    && "Deployment".equals(r.getKind()) && workload.getUid().equals(r.getUid())
                    && workload.getName().equals(r.getName()))) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND);
            }
            String container = current.getSpec().getContainers().getFirst().getName();
            String text = resource.inContainer(container).usingTimestamps().limitBytes(32768).tailingLines(100).getLog();
            return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                    .body(new LogTail(pod, container, text, Instant.now()));
        } catch (KubernetesClientException ex) {
            throw new ResponseStatusException(switch (ex.getCode()) {
                case 403 -> HttpStatus.FORBIDDEN;
                case 404 -> HttpStatus.NOT_FOUND;
                default -> HttpStatus.BAD_GATEWAY;
            });
        }
    }
}
