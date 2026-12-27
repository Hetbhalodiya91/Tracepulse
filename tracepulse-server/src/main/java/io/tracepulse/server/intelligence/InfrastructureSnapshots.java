package io.tracepulse.server.intelligence;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.kubernetes.InfrastructureDiscovery;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.InfrastructureSnapshot;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.service.ClusterClientResolver;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.regex.Pattern;

@Service
public class InfrastructureSnapshots {
    private static final Logger log = LoggerFactory.getLogger(InfrastructureSnapshots.class);
    private static final Pattern KUBE_NAMESPACE = Pattern.compile("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?");
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final ClusterRepository clusters;
    private final ClusterClientResolver clients;

    public InfrastructureSnapshots(JdbcTemplate jdbc, ObjectMapper json, ClusterRepository clusters,
                                   ClusterClientResolver clients) {
        this.jdbc = jdbc;
        this.json = json;
        this.clusters = clusters;
        this.clients = clients;
    }

    public ClusterEntity cluster(String organization, String id) {
        return clusters.findByIdAndOrganizationId(id, organization)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster not found"));
    }

    // The enrolled agent sync already holds the cluster row lock and authenticates the sender.
    public void accept(String clusterId, InfrastructureSnapshot snapshot) {
        if (snapshot == null) {
            return;
        }
        Instant now = Instant.now();
        if (snapshot.observedAt() == null || snapshot.observedAt().isAfter(now.plusSeconds(30))
                || snapshot.observedAt().isBefore(now.minusSeconds(180))
                || !validNamespace(snapshot.namespace()) || snapshot.nodes() == null || snapshot.nodes().size() > 1000
                || snapshot.links() == null || snapshot.links().size() > 1500
                || snapshot.webRoutes() != null && (snapshot.webRoutes().size() > 250
                || snapshot.webRoutes().stream().anyMatch(java.util.Objects::isNull))
                || snapshot.releases() == null || snapshot.releases().size() > 250
                || snapshot.releases().stream().anyMatch(release -> release == null || release.revisions() == null
                || release.revisions().size() > 20)) {
            log.warn("Rejected out-of-range infrastructure snapshot for cluster {}", clusterId);
            return;
        }
        String content = json.valueToTree(snapshot).toString();
        if (content.length() > 800_000) {
            log.warn("Rejected oversized infrastructure snapshot for cluster {}", clusterId);
            return;
        }
        Timestamp observation = Timestamp.from(snapshot.observedAt());
        List<Timestamp> current = jdbc.queryForList(
                "SELECT observed_at FROM infrastructure_snapshots WHERE cluster_id = ?", Timestamp.class, clusterId);
        if (current.isEmpty()) {
            jdbc.update("INSERT INTO infrastructure_snapshots (cluster_id, observed_at, snapshot) VALUES (?, ?, ?)",
                    clusterId, observation, content);
        } else if (current.getFirst().before(observation)) {
            jdbc.update("UPDATE infrastructure_snapshots SET observed_at = ?, snapshot = ? WHERE cluster_id = ?",
                    observation, content, clusterId);
        }
    }

    List<String> namespaces(ClusterEntity cluster) {
        if (cluster.getMode() == ClusterMode.AGENT) {
            var stored = stored(cluster.getId());
            return stored == null ? List.of() : List.of(stored.namespace());
        }
        return clients.resolve(cluster).listNamespaces();
    }

    InfrastructureSnapshot read(ClusterEntity cluster, String namespace) {
        if (!validNamespace(namespace)) {
            throw new IllegalArgumentException("Choose a valid Kubernetes namespace");
        }
        if (cluster.getMode() == ClusterMode.AGENT) {
            var stored = stored(cluster.getId());
            return stored != null && namespace.equals(stored.namespace()) ? stored : null;
        }
        if (cluster.getMode() != ClusterMode.KUBERNETES || cluster.getAgentUrl() != null) {
            return null;
        }
        try {
            return InfrastructureDiscovery.read(((Fabric8KubernetesClusterClient) clients.resolve(cluster)).kubernetesClient(), namespace);
        } catch (RuntimeException ex) {
            log.warn("Kubernetes infrastructure discovery unavailable for cluster {} namespace {}", cluster.getId(), namespace, ex);
            return null;
        }
    }

    private InfrastructureSnapshot stored(String clusterId) {
        return jdbc.query("SELECT snapshot FROM infrastructure_snapshots WHERE cluster_id = ?", (rs, row) -> {
            try {
                return json.readValue(rs.getString(1), InfrastructureSnapshot.class);
            } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                throw new IllegalStateException("Infrastructure snapshot could not be read", e);
            }
        }, clusterId).stream().findFirst().orElse(null);
    }

    static boolean validNamespace(String namespace) {
        return namespace != null && KUBE_NAMESPACE.matcher(namespace).matches();
    }
}
