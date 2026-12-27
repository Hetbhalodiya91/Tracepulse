package io.tracepulse.server.intelligence;

import io.tracepulse.agent.service.PrometheusMetrics;
import io.tracepulse.core.model.InfrastructureSnapshot;
import io.tracepulse.server.domain.ClusterEntity;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.HashSet;
import java.util.stream.Collectors;

@Service
class TopologyService {
    private static final List<String> METRICS = List.of("requests_per_second", "error_ratio", "p95_latency_ms");
    private final PrometheusMetrics prometheus;
    private final InfrastructureSnapshots infrastructure;

    TopologyService(@Value("${tracepulse.intelligence.prometheus-url:${tracepulse.prometheus.url:http://localhost:9090}}") String url,
                    InfrastructureSnapshots infrastructure) {
        this.prometheus = new PrometheusMetrics(url);
        this.infrastructure = infrastructure;
    }

    Topology graph(String organization, String clusterId, String namespace) {
        ClusterEntity cluster = infrastructure.cluster(organization, clusterId);
        List<String> namespaces = infrastructure.namespaces(cluster);
        if (namespace == null && namespaces.isEmpty()) {
            return new Topology(clusterId, null, namespaces, "UNAVAILABLE", "UNAVAILABLE", null, List.of(), List.of());
        }
        String scope = namespace == null ? namespaces.getFirst() : namespace;
        InfrastructureSnapshot snapshot = infrastructure.read(cluster, scope);
        Instant now = Instant.now().truncatedTo(ChronoUnit.SECONDS);
        Map<String, Node> nodes = new LinkedHashMap<>();
        List<Edge> edges = new ArrayList<>();
        if (snapshot != null) {
            for (var node : snapshot.nodes()) {
                if (node != null && label(node.kind()) && label(node.name())) {
                    node(nodes, node.kind(), scope, node.name(), node.health());
                }
            }
            for (var link : snapshot.links()) {
                if (link != null && label(link.sourceKind()) && label(link.source())
                        && label(link.targetKind()) && label(link.target())) {
                    edges.add(new Edge(node(nodes, link.sourceKind(), scope, link.source(), "UNKNOWN"),
                            node(nodes, link.targetKind(), scope, link.target(), "UNKNOWN"),
                            "CONFIGURED", "KUBERNETES", null, null, null, null, "UNKNOWN"));
                }
            }
        }
        String observed = "AVAILABLE";
        try {
            var runtime = observed(clusterId, scope, now);
            // Direct Kubernetes workload metrics use the registered context name.
            // Only join explicit database client measurements to discovered endpoints.
            if (snapshot != null && cluster.getMode() == io.tracepulse.core.model.ClusterMode.KUBERNETES
                    && cluster.getName().equals(cluster.getKubeContext()) && !cluster.getName().equals(clusterId)) {
                var database = observed(cluster.getName(), scope, now);
                for (var entry : database.entrySet()) {
                    var pair = entry.getKey();
                    String client = scope + "/DEPLOYMENT/" + pair.client();
                    String server = scope + "/SERVICE/" + pair.server();
                    if (entry.getValue().containsKey("database_client") && scope.equals(pair.serverNamespace())
                            && nodes.containsKey(client) && nodes.containsKey(server)) {
                        runtime.putIfAbsent(pair, entry.getValue());
                    }
                }
            }
            observed = runtime.isEmpty() ? "NO_RECENT_TRAFFIC" : "AVAILABLE";
            for (var entry : runtime.entrySet()) {
                var pair = entry.getKey();
                var metrics = entry.getValue();
                var traffic = metrics.get(METRICS.getFirst());
                if (traffic == null || traffic <= 0) {
                    continue;
                }
                Double error = metrics.get(METRICS.get(1));
                if (metrics.containsKey("database_client")) {
                    String client = scope + "/DEPLOYMENT/" + pair.client();
                    String server = pair.serverNamespace() + "/SERVICE/" + pair.server();
                    if (nodes.containsKey(client) && nodes.containsKey(server)) {
                        edges.add(new Edge(client, server, "OBSERVED", "DATABASE_CLIENT", traffic, error,
                                metrics.get(METRICS.get(2)), now, error == null ? "UNKNOWN" : error >= 0.05 ? "DEGRADED" : "HEALTHY"));
                    }
                    continue;
                }
                String destinationKind = pair.serverNamespace().equals("external") ? "EXTERNAL" : "OTEL_SERVICE";
                edges.add(new Edge(node(nodes, "OTEL_SERVICE", scope, pair.client(), "UNKNOWN"),
                        node(nodes, destinationKind, pair.serverNamespace(), pair.server(), "UNKNOWN"),
                        "OBSERVED", "OPENTELEMETRY_SERVICE_GRAPH", traffic, error, metrics.get(METRICS.get(2)), now,
                        error == null ? "UNKNOWN" : error >= 0.05 ? "DEGRADED" : "HEALTHY"));
            }
        } catch (RestClientException ex) {
            observed = "UNAVAILABLE";
        }
        String configured = snapshot == null ? "UNAVAILABLE" : snapshot.observedAt().isBefore(now.minusSeconds(180)) ? "STALE" : "AVAILABLE";
        return new Topology(clusterId, scope, namespaces, configured, observed, snapshot == null ? null : snapshot.observedAt(),
                List.copyOf(nodes.values()), List.copyOf(edges));
    }

    private Map<Pair, Map<String, Double>> observed(String cluster, String namespace, Instant now) {
        String selector = "{cluster=" + PrometheusMetrics.label(cluster)
                + ",client_namespace=" + PrometheusMetrics.label(namespace) + "}";
        String query = METRICS.stream().map(metric -> {
            String scoped = "tracepulse:service_graph_" + metric + selector;
            return "(" + scoped + " and (timestamp(" + scoped + ") >= time()-90))";
        }).collect(Collectors.joining(" or on(__name__,cluster,client_namespace,server_namespace,client,server) "));
        var raw = prometheus.range(query, now.minusSeconds(30), now, 30, 601);
        Map<Pair, Map<String, Double>> pairs = new LinkedHashMap<>();
        var ambiguous = new HashSet<List<String>>();
        for (var series : raw) {
            var labels = series.labels();
            String client = labels.get("client");
            String server = labels.get("server");
            String serverNamespace = labels.get("server_namespace");
            if (!cluster.equals(labels.get("cluster")) || !namespace.equals(labels.get("client_namespace"))
                    || !InfrastructureSnapshots.validNamespace(serverNamespace) || !label(client) || !label(server)) {
                continue;
            }
            for (String metric : METRICS) {
                if (!("tracepulse:service_graph_" + metric).equals(labels.get("__name__"))) {
                    continue;
                }
                var key = List.of(client, server, serverNamespace, metric);
                var set = pairs.computeIfAbsent(new Pair(client, server, serverNamespace), ignored -> new LinkedHashMap<>());
                if ("database_client".equals(labels.get("source"))) set.put("database_client", 1.0);
                if (set.containsKey(metric) || ambiguous.contains(key)) {
                    set.remove(metric);
                    ambiguous.add(key);
                    continue;
                }
                series.points().stream().filter(point -> point.timestamp().equals(now) && point.value() >= 0
                                && (!"error_ratio".equals(metric) || point.value() <= 1))
                        .findFirst().ifPresent(point -> set.put(metric, point.value()));
            }
        }
        pairs.entrySet().removeIf(entry -> entry.getValue().getOrDefault(METRICS.getFirst(), 0.0) <= 0);
        return pairs;
    }

    private static boolean label(String value) {
        return value != null && value.length() <= 253 && value.matches("[a-zA-Z0-9][a-zA-Z0-9_.-]*");
    }

    private static String node(Map<String, Node> nodes, String type, String namespace, String name, String health) {
        String id = namespace + "/" + type + "/" + name;
        nodes.putIfAbsent(id, new Node(id, type, namespace, name, health));
        return id;
    }

    private record Pair(String client, String server, String serverNamespace) {}
    record Node(String id, String kind, String namespace, String name, String health) {}
    record Edge(String source, String destination, String relationship, String discoveredBy, Double requestsPerSecond,
                Double errorRatio, Double p95LatencyMs, Instant evaluatedAt, String health) {}
    record Topology(String clusterId, String namespace, List<String> namespaces, String configuredStatus, String trafficStatus,
                    Instant observedAt, List<Node> nodes, List<Edge> relationships) {}
}
