package io.tracepulse.server.service;

import io.tracepulse.agent.service.PostgresMonitor;
import io.tracepulse.agent.service.PrometheusMetrics;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.DatabaseHealth;
import io.tracepulse.core.model.DatabaseHealth.Finding;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.ArrayList;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import static org.springframework.http.HttpStatus.NOT_FOUND;

@Service
public class DatabaseIncidents {
    private static final Logger log = LoggerFactory.getLogger(DatabaseIncidents.class);
    private static final RowMapper<Incident> ROW = (row, index) -> new Incident(
            row.getString("id"), row.getString("cluster_id"), row.getString("rule_code"),
            row.getString("summary"), row.getString("recommendation"),
            time(row.getTimestamp("started_at")), time(row.getTimestamp("last_seen_at")),
            time(row.getTimestamp("resolved_at")), time(row.getTimestamp("acknowledged_at")),
            row.getString("acknowledged_by"), row.getInt("occurrences"), row.getString("database_target"));
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;
    private final ClusterRepository clusters;
    private final NotificationService notifications;
    private final PostgresMonitor monitor;
    private final String clusterId;
    private final int defaultConnectionsPerPod;
    private final String prometheusUrl;
    private final ConcurrentHashMap<String, DatabaseHealth> health = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<TargetKey, DatabaseHealth> targetHealth = new ConcurrentHashMap<>();
    private volatile List<NamedTarget> targets = List.of();
    private final java.util.concurrent.ExecutorService targetExecutor = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor();
    private final java.util.concurrent.Semaphore targetGate = new java.util.concurrent.Semaphore(4);
    private final Set<TargetKey> collecting = ConcurrentHashMap.newKeySet();

    public DatabaseIncidents(JdbcTemplate jdbc, TransactionTemplate transactions, ClusterRepository clusters,
                             NotificationService notifications,
                             @Value("${tracepulse.database-monitor.cluster-id:}") String clusterId,
                             @Value("${tracepulse.database-monitor.url:}") String databaseUrl,
                             @Value("${tracepulse.database-monitor.user:}") String user,
                             @Value("${tracepulse.database-monitor.password:}") String password,
                             @Value("${tracepulse.database-monitor.connection-headroom:5}") int headroom,
                             @Value("${tracepulse.database-monitor.default-connections-per-pod:0}") int connectionsPerPod,
                             @Value("${tracepulse.prometheus.url:http://localhost:9090}") String prometheus,
                             @Value("${tracepulse.database-monitor.exporter-instance:}") String exporterInstance) {
        this.jdbc = jdbc;
        this.transactions = transactions;
        this.clusters = clusters;
        this.notifications = notifications;
        this.clusterId = clusterId;
        this.defaultConnectionsPerPod = Math.max(0, connectionsPerPod);
        this.prometheusUrl = prometheus;
        monitor = new PostgresMonitor(databaseUrl, user, password, headroom, new PrometheusMetrics(prometheus), exporterInstance);
    }

    @Autowired
    void configureTargets(DatabaseTargetProperties properties) {
        if (properties.getTargets().size() > 32) throw new IllegalArgumentException("At most 32 database targets may be configured");
        List<NamedTarget> configured = new ArrayList<>();
        properties.getTargets().forEach((name, target) -> {
            if (name == null || !name.matches("[a-z][a-z0-9-]{0,62}") || name.equals("default")
                    || target == null || target.getClusterId().isBlank() || target.getNamespace().isBlank()
                    || target.getWorkload().isBlank() || !target.getUrl().startsWith("jdbc:postgresql:")
                    || target.getConnectionHeadroom() < 0 || target.getConnectionsPerPod() <= 0) {
                throw new IllegalArgumentException("Invalid database target configuration");
            }
            configured.add(new NamedTarget(name, target.getClusterId(), target.getNamespace(), target.getWorkload(),
                    target.getConnectionsPerPod(), new PostgresMonitor(target.getUrl(), target.getUser(), target.getPassword(),
                    target.getConnectionHeadroom(), new PrometheusMetrics(prometheusUrl), target.getExporterInstance())));
        });
        targets = List.copyOf(configured);
    }

    public Integer cap(String cluster, int currentReplicas, int readyReplicas, int policyConnectionsPerPod) {
        boolean matches = cluster.equals(clusterId);
        int connections = policyConnectionsPerPod > 0 ? policyConnectionsPerPod : (matches ? defaultConnectionsPerPod : 0);
        if (connections == 0 && !matches) {
            return null;
        }
        if (!matches) {
            return currentReplicas;
        }
        try {
            int cap = monitor.replicaCap(currentReplicas, readyReplicas, connections);
            return cap == Integer.MAX_VALUE ? null : cap;
        } catch (SQLException ex) {
            log.debug("Connection budget unavailable for cluster {}", cluster, ex);
            return currentReplicas;
        }
    }

    public Integer cap(String cluster, String namespace, String workload, int currentReplicas, int readyReplicas, int policyConnectionsPerPod) {
        var matching = targets.stream().filter(target -> target.clusterId().equals(cluster)
                && target.namespace().equals(namespace) && target.workload().equals(workload)).toList();
        if (matching.isEmpty()) return cap(cluster, currentReplicas, readyReplicas, policyConnectionsPerPod);
        int result = Integer.MAX_VALUE;
        for (var target : matching) {
            int connections = target.connectionsPerPod() > 0 ? target.connectionsPerPod() : policyConnectionsPerPod;
            try {
                result = Math.min(result, target.monitor().replicaCap(currentReplicas, readyReplicas, connections));
            } catch (SQLException ex) {
                log.debug("Connection budget unavailable for database target {}", target.name());
                return currentReplicas;
            }
        }
        return result == Integer.MAX_VALUE ? null : result;
    }

    public DatabaseHealth health(String organization, String requestedClusterId) {
        var cluster = clusters.findByIdAndOrganizationId(requestedClusterId, organization)
                .orElseThrow(() -> new ResponseStatusException(NOT_FOUND, "Cluster not found"));
        var named = targetHealth(organization, requestedClusterId);
        if (!named.isEmpty()) {
            var statuses = new ArrayList<DatabaseHealth>();
            named.forEach(target -> statuses.add(target.health()));
            if (cluster.getMode() == ClusterMode.AGENT) {
                statuses.add(DatabaseHealth.unmeasured(DatabaseHealth.Status.WAITING));
            }
            var legacy = health.get(requestedClusterId);
            if (legacy != null) statuses.add(legacy);
            var worst = statuses.stream().map(DatabaseHealth::status).min(java.util.Comparator.comparingInt(status -> switch (status) {
                case UNREACHABLE -> 0;
                case WAITING, UNCONFIGURED -> 1;
                case DEGRADED -> 2;
                case HEALTHY -> 3;
            })).orElse(DatabaseHealth.Status.WAITING);
            var observed = statuses.stream().map(DatabaseHealth::observedAt).filter(java.util.Objects::nonNull).min(Instant::compareTo).orElse(null);
            return new DatabaseHealth(worst, observed, null, statuses.stream().flatMap(value -> value.findings().stream()).toList(),
                    statuses.stream().flatMap(value -> value.unavailableRules().stream()).distinct().toList());
        }
        var status = cluster.getMode() == ClusterMode.AGENT || requestedClusterId.equals(clusterId) && monitor.configured()
                ? DatabaseHealth.Status.WAITING : DatabaseHealth.Status.UNCONFIGURED;
        var latest = health.getOrDefault(requestedClusterId, DatabaseHealth.unmeasured(status));
        if (cluster.getMode() == ClusterMode.AGENT && cluster.getLastHeartbeatAt() != null
                && cluster.getLastHeartbeatAt().isBefore(Instant.now().minusSeconds(60))) {
            return DatabaseHealth.unmeasured(DatabaseHealth.Status.WAITING);
        }
        return latest;
    }

    public List<TargetStatus> targetHealth(String organization, String requestedClusterId) {
        clusters.findByIdAndOrganizationId(requestedClusterId, organization)
                .orElseThrow(() -> new ResponseStatusException(NOT_FOUND, "Cluster not found"));
        return targets.stream().filter(target -> target.clusterId().equals(requestedClusterId))
                .map(target -> {
                    var measured = targetHealth.get(new TargetKey(requestedClusterId, target.name()));
                    if (measured == null || measured.observedAt() == null || measured.observedAt().isBefore(Instant.now().minusSeconds(90))) {
                        measured = DatabaseHealth.unmeasured(DatabaseHealth.Status.WAITING);
                    }
                    return new TargetStatus(target.name(), target.namespace(), target.workload(), measured);
                })
                .toList();
    }

    public Integer agentPreviewCap(String organization, String cluster, int desired, int ready, int connectionsPerPod) {
        var reported = health(organization, cluster);
        if (reported.status() == DatabaseHealth.Status.UNCONFIGURED && connectionsPerPod == 0) {
            return null;
        }
        var budget = reported.connections();
        if (budget == null || budget.saturated() || reported.findings().stream().anyMatch(finding ->
                switch (finding.code()) {
                    case "DB-002", "DB-003", "DB-005", "DB-006" -> true;
                    default -> false;
                })) {
            return desired;
        }
        return connectionsPerPod > 0 ? budget.replicaCap(desired, ready, connectionsPerPod) : null;
    }

    @Scheduled(fixedDelayString = "${tracepulse.database-monitor.interval-ms:30000}", initialDelay = 5000)
    public void collect() {
        if (monitor.configured() && !clusterId.isBlank() && clusters.existsById(clusterId)) {
            var measured = monitor.health();
            transactions.executeWithoutResult(transaction -> acceptHealth(clusterId, measured));
        }
        for (var target : targets) {
            var key = new TargetKey(target.clusterId(), target.name());
            if (!collecting.add(key)) continue;
            targetExecutor.submit(() -> {
                boolean acquired = false;
                try {
                    targetGate.acquire();
                    acquired = true;
                    if (clusters.existsById(target.clusterId())) {
                        var measured = target.monitor().health();
                        transactions.executeWithoutResult(transaction -> acceptTargetHealth(target.clusterId(), target.name(), measured));
                    }
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                } catch (RuntimeException ex) {
                    log.warn("Database target {} collection failed", target.name());
                } finally {
                    if (acquired) targetGate.release();
                    collecting.remove(key);
                }
            });
        }
        var pendingClusters = jdbc.queryForList("""
                SELECT DISTINCT cluster_id FROM database_incidents WHERE notified_at IS NULL AND resolved_at IS NULL
                """, String.class);
        clusters.findAllById(pendingClusters).forEach(this::sendPending);
    }

    @jakarta.annotation.PreDestroy
    void shutdownTargets() { targetExecutor.shutdownNow(); }

    public void acceptHealth(String id, DatabaseHealth measured) {
        health.put(id, measured);
        if (measured.status() == DatabaseHealth.Status.UNCONFIGURED || measured.status() == DatabaseHealth.Status.WAITING) {
            return;
        }
        jdbc.queryForObject("SELECT id FROM clusters WHERE id = ? FOR UPDATE", String.class, id);
        persist(id, "default", measured.findings(), Set.copyOf(measured.unavailableRules()), measured.status() != DatabaseHealth.Status.UNREACHABLE);
    }

    void acceptTargetHealth(String cluster, String target, DatabaseHealth measured) {
        targetHealth.put(new TargetKey(cluster, target), measured);
        if (measured.status() == DatabaseHealth.Status.UNCONFIGURED || measured.status() == DatabaseHealth.Status.WAITING) return;
        jdbc.queryForObject("SELECT id FROM clusters WHERE id = ? FOR UPDATE", String.class, cluster);
        persist(cluster, target, measured.findings(), Set.copyOf(measured.unavailableRules()), measured.status() != DatabaseHealth.Status.UNREACHABLE);
    }

    private void persist(String id, String target, List<Finding> findings, Set<String> unavailableRules, boolean resolve) {
        Timestamp now = Timestamp.from(Instant.now());
        Set<String> matched = new HashSet<>();
        for (var finding : findings) {
            matched.add(finding.code());
            int changed = jdbc.update("""
                    UPDATE database_incidents SET last_seen_at = ?, summary = ?, recommendation = ?,
                        started_at = CASE WHEN resolved_at IS NULL THEN started_at ELSE ? END,
                        acknowledged_at = CASE WHEN resolved_at IS NULL THEN acknowledged_at ELSE NULL END,
                        acknowledged_by = CASE WHEN resolved_at IS NULL THEN acknowledged_by ELSE NULL END,
                        notified_at = CASE WHEN resolved_at IS NULL THEN notified_at ELSE NULL END,
                        occurrences = CASE WHEN resolved_at IS NULL THEN occurrences ELSE occurrences + 1 END,
                        resolved_at = NULL
                    WHERE cluster_id = ? AND database_target = ? AND rule_code = ?
                    """, now, finding.summary(), finding.recommendation(), now, id, target, finding.code());
            if (changed == 0) {
                jdbc.update("""
                        INSERT INTO database_incidents
                          (id, cluster_id, database_target, rule_code, summary, recommendation, started_at, last_seen_at, occurrences)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
                        """, UUID.randomUUID().toString(), id, target, finding.code(), finding.summary(),
                        finding.recommendation(), now, now);
            }
        }
        if (!resolve) {
            return;
        }
        for (var incident : jdbc.query("SELECT * FROM database_incidents WHERE cluster_id = ? AND database_target = ? AND resolved_at IS NULL",
                ROW, id, target)) {
            if (!matched.contains(incident.ruleCode()) && !unavailableRules.contains(incident.ruleCode())) {
                jdbc.update("UPDATE database_incidents SET resolved_at = ? WHERE id = ?", now, incident.id());
            }
        }
    }

    private void sendPending(ClusterEntity cluster) {
        transactions.executeWithoutResult(transaction -> {
            var pending = jdbc.query("""
                    SELECT * FROM database_incidents WHERE cluster_id = ? AND notified_at IS NULL
                        AND resolved_at IS NULL FOR UPDATE
                    """, ROW, cluster.getId());
            for (var incident : pending) {
                try {
                    if (notifications.sendDatabaseIncident(cluster, incident)) {
                        jdbc.update("UPDATE database_incidents SET notified_at = ? WHERE id = ?",
                                Timestamp.from(Instant.now()), incident.id());
                    }
                } catch (org.springframework.mail.MailException ex) {
                    log.warn("SMTP delivery failed for incident {}", incident.id());
                }
            }
        });
    }

    public List<Incident> list(String organization) {
        return jdbc.query("""
                SELECT i.* FROM database_incidents i JOIN clusters c ON c.id = i.cluster_id
                WHERE c.organization_id = ? ORDER BY i.last_seen_at DESC
                """, ROW, organization);
    }

    public List<Incident> overlapping(String organization, String clusterId, Instant start, Instant end) {
        return jdbc.query("""
                SELECT i.* FROM database_incidents i JOIN clusters c ON c.id = i.cluster_id
                WHERE c.organization_id = ? AND i.cluster_id = ? AND i.started_at <= ?
                AND (i.resolved_at IS NULL OR i.resolved_at >= ?) ORDER BY i.last_seen_at DESC LIMIT 100
                """, ROW, organization, clusterId, Timestamp.from(end), Timestamp.from(start));
    }

    public Incident acknowledge(AuthenticatedUser actor, String id) {
        return transactions.execute(transaction -> {
            var existing = jdbc.query("""
                    SELECT i.* FROM database_incidents i JOIN clusters c ON c.id = i.cluster_id
                    WHERE c.organization_id = ? AND i.id = ? FOR UPDATE
                    """, ROW, actor.organizationId(), id);
            if (existing.isEmpty()) {
                throw new ResponseStatusException(NOT_FOUND, "Incident not found");
            }
            jdbc.update("""
                    UPDATE database_incidents SET acknowledged_at = ?, acknowledged_by = ?
                    WHERE id = ? AND acknowledged_at IS NULL
                    """, Timestamp.from(Instant.now()), actor.email(), id);
            return jdbc.queryForObject("SELECT * FROM database_incidents WHERE id = ?", ROW, id);
        });
    }

    private static Instant time(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }

    private record TargetKey(String clusterId, String name) {}
    private record NamedTarget(String name, String clusterId, String namespace, String workload, int connectionsPerPod, PostgresMonitor monitor) {}
    public record TargetStatus(String name, String namespace, String workload, DatabaseHealth health) {}
    public record Incident(String id, String clusterId, String ruleCode, String summary, String recommendation,
                           Instant startedAt, Instant lastSeenAt, Instant resolvedAt, Instant acknowledgedAt,
                           String acknowledgedBy, int occurrences, String databaseTarget) {
        public Incident(String id, String clusterId, String ruleCode, String summary, String recommendation,
                        Instant startedAt, Instant lastSeenAt, Instant resolvedAt, Instant acknowledgedAt,
                        String acknowledgedBy, int occurrences) {
            this(id, clusterId, ruleCode, summary, recommendation, startedAt, lastSeenAt, resolvedAt, acknowledgedAt, acknowledgedBy, occurrences, "default");
        }
    }

}
