package io.tracepulse.agent.kubernetes;

import io.fabric8.kubernetes.api.model.ObjectMeta;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import io.fabric8.kubernetes.api.model.apps.ReplicaSet;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.tracepulse.core.model.InfrastructureSnapshot;
import io.tracepulse.core.model.InfrastructureSnapshot.*;

import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;

public final class InfrastructureDiscovery {
    private static final int LIMIT = 250;
    private static final String REVISION = "deployment.kubernetes.io/revision";
    private static final Set<String> GITOPS_KEYS = Set.of("argocd.argoproj.io/instance", "argocd.argoproj.io/tracking-id",
            "kustomize.toolkit.fluxcd.io/name", "helm.toolkit.fluxcd.io/name");

    private InfrastructureDiscovery() {}

    public static InfrastructureSnapshot read(KubernetesClient client, String namespace) {
        var deployments = client.apps().deployments().inNamespace(namespace).list(limit()).getItems();
        var services = client.services().inNamespace(namespace).list(limit()).getItems();
        var ingresses = client.network().v1().ingresses().inNamespace(namespace).list(limit()).getItems();
        var replicaSets = client.apps().replicaSets().inNamespace(namespace).list(limit()).getItems();
        List<io.fabric8.kubernetes.api.model.apps.StatefulSet> statefulSets = List.of();
        try {
            statefulSets = client.apps().statefulSets().inNamespace(namespace).list(limit()).getItems();
        } catch (io.fabric8.kubernetes.client.KubernetesClientException ex) {
            // Older agent roles may only allow deployment discovery.
            if (ex.getCode() != 403 && ex.getCode() != 404) throw ex;
        }
        List<Node> nodes = new ArrayList<>();
        List<Link> links = new ArrayList<>();
        List<Release> releases = new ArrayList<>();
        List<WebRoute> routes = new ArrayList<>();
        for (var deployment : deployments) {
            var status = deployment.getStatus();
            Integer ready = status == null ? null : status.getReadyReplicas();
            Integer desired = deployment.getSpec().getReplicas();
            String health = desired == null || status == null ? "UNKNOWN" : desired == 0 ? "IDLE"
                    : ready != null && ready >= desired ? "HEALTHY" : "DEGRADED";
            nodes.add(new Node("DEPLOYMENT", deployment.getMetadata().getName(), health));
            releases.add(release(deployment, replicaSets));
        }
        for (var set : statefulSets) {
            Integer desired = set.getSpec().getReplicas();
            Integer ready = set.getStatus() == null ? null : set.getStatus().getReadyReplicas();
            String health = desired == null || set.getStatus() == null ? "UNKNOWN" : desired == 0 ? "IDLE"
                    : ready != null && ready >= desired ? "HEALTHY" : "DEGRADED";
            nodes.add(new Node("STATEFULSET", set.getMetadata().getName(), health));
        }
        for (var service : services) {
            String name = service.getMetadata().getName();
            nodes.add(new Node("SERVICE", name, "UNKNOWN"));
            if (service.getSpec() == null || service.getSpec().getSelector() == null || service.getSpec().getSelector().isEmpty()) {
                continue;
            }
            Map<String, String> selector = service.getSpec().getSelector();
            for (var set : statefulSets) {
                var metadata = set.getSpec().getTemplate().getMetadata();
                if (metadata != null && metadata.getLabels() != null && metadata.getLabels().entrySet().containsAll(selector.entrySet())) {
                    links.add(new Link("SERVICE", name, "STATEFULSET", set.getMetadata().getName()));
                }
            }
            var targets = deployments.stream().filter(dep -> {
                var metadata = dep.getSpec().getTemplate().getMetadata();
                return metadata != null && metadata.getLabels() != null && metadata.getLabels().entrySet().containsAll(selector.entrySet());
            }).limit(25).toList();
            for (var target : targets) {
                var meta = target.getMetadata();
                links.add(new Link("SERVICE", name, "DEPLOYMENT", meta.getName()));
                for (var port : service.getSpec().getPorts()) {
                    if (routes.size() >= LIMIT || port.getPort() == null
                            || (port.getProtocol() != null && !"TCP".equals(port.getProtocol()))) continue;
                    String label = port.getName() == null ? "" : port.getName();
                    boolean tls = port.getPort() == 443 || label.startsWith("https")
                            || "https".equals(port.getAppProtocol());
                    if (tls || port.getPort() == 80 || port.getPort() == 8080 || label.startsWith("http")
                            || "http".equals(port.getAppProtocol())) {
                        routes.add(new WebRoute(meta.getName(), meta.getUid(), name, null, "/", port.getPort(),
                                port.getNodePort(), service.getSpec().getType(), tls));
                    }
                }
            }
        }
        for (var ingress : ingresses) {
            String name = ingress.getMetadata().getName();
            nodes.add(new Node("INGRESS", name, "UNKNOWN"));
            var spec = ingress.getSpec();
            if (spec == null) {
                continue;
            }
            addBackend(links, name, spec.getDefaultBackend());
            if (spec.getRules() != null) {
                for (var rule : spec.getRules()) {
                    if (rule.getHttp() != null && rule.getHttp().getPaths() != null) {
                        boolean tls = spec.getTls().stream().anyMatch(t -> t.getHosts().contains(rule.getHost()));
                        rule.getHttp().getPaths().stream().limit(25).forEach(path -> {
                            addBackend(links, name, path.getBackend());
                            var backend = path.getBackend() == null ? null : path.getBackend().getService();
                            if (backend == null || rule.getHost() == null) return;
                            for (var link : links) {
                                if (routes.size() >= LIMIT) break;
                                if (!"SERVICE".equals(link.sourceKind()) || !"DEPLOYMENT".equals(link.targetKind())
                                        || !link.source().equals(backend.getName())) continue;
                                releases.stream().filter(r -> r.workload().equals(link.target())).findFirst()
                                        .ifPresent(r -> routes.add(new WebRoute(r.workload(), r.uid(), backend.getName(),
                                                rule.getHost(), path.getPath(), tls ? 443 : 80, null, "Ingress", tls)));
                            }
                        });
                    }
                }
            }
        }
        return new InfrastructureSnapshot(namespace, Instant.now(), List.copyOf(nodes),
                links.stream().distinct().limit(1500).toList(), List.copyOf(releases), routes.stream().distinct().toList());
    }

    private static io.fabric8.kubernetes.api.model.ListOptions limit() {
        return new io.fabric8.kubernetes.api.model.ListOptionsBuilder().withLimit((long) LIMIT).build();
    }

    private static void addBackend(List<Link> links, String ingress,
                                   io.fabric8.kubernetes.api.model.networking.v1.IngressBackend backend) {
        if (backend != null && backend.getService() != null && backend.getService().getName() != null) {
            links.add(new Link("INGRESS", ingress, "SERVICE", backend.getService().getName()));
        }
    }

    private static Release release(Deployment deployment, List<ReplicaSet> sets) {
        var metadata = deployment.getMetadata();
        Long current = revision(metadata);
        var conditions = deployment.getStatus() == null ? List.<io.fabric8.kubernetes.api.model.apps.DeploymentCondition>of()
                : deployment.getStatus().getConditions();
        boolean failed = conditions != null && conditions.stream().anyMatch(condition ->
                "Progressing".equals(condition.getType()) && "ProgressDeadlineExceeded".equals(condition.getReason()));
        boolean progressing = conditions != null && conditions.stream().anyMatch(condition ->
                "Progressing".equals(condition.getType()) && "True".equals(condition.getStatus())
                        && !"NewReplicaSetAvailable".equals(condition.getReason()));
        var revisions = sets.stream().filter(set -> set.getMetadata().getOwnerReferences().stream().anyMatch(owner ->
                        Boolean.TRUE.equals(owner.getController()) && "Deployment".equals(owner.getKind())
                                && metadata.getUid() != null && metadata.getUid().equals(owner.getUid())))
                .filter(set -> revision(set.getMetadata()) != null)
                .map(set -> new Revision(revision(set.getMetadata()), timestamp(set.getMetadata().getCreationTimestamp()),
                        revision(set.getMetadata()).equals(current), set.getSpec().getTemplate().getSpec().getContainers()
                        .stream().map(container -> container.getImage()).filter(java.util.Objects::nonNull).limit(20).toList()))
                .sorted(Comparator.comparingLong(Revision::revision).reversed()).limit(20).toList();
        boolean managed = metadata.getOwnerReferences().stream().anyMatch(owner -> Boolean.TRUE.equals(owner.getController()))
                || GITOPS_KEYS.stream().anyMatch(key -> metadata.getLabels().containsKey(key) || metadata.getAnnotations().containsKey(key));
        return new Release(metadata.getName(), metadata.getUid(), current, progressing, failed, managed, revisions);
    }

    private static Long revision(ObjectMeta metadata) {
        String value = metadata.getAnnotations().get(REVISION);
        try {
            return value == null ? null : Long.parseLong(value);
        } catch (NumberFormatException ex) {
            return null;
        }
    }

    private static Instant timestamp(String value) {
        try {
            return value == null ? null : Instant.parse(value);
        } catch (DateTimeParseException ex) {
            return null;
        }
    }
}
