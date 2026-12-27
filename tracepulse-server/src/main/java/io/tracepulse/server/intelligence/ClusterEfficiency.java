package io.tracepulse.server.intelligence;

import io.fabric8.kubernetes.client.KubernetesClientException;
import io.tracepulse.agent.kubernetes.Fabric8KubernetesClusterClient;
import io.tracepulse.agent.kubernetes.SchedulingCapacity;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.server.service.ClusterClientResolver;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

@Service
class ClusterEfficiency {
    private final InfrastructureSnapshots infrastructure;
    private final ClusterClientResolver clients;

    ClusterEfficiency(InfrastructureSnapshots infrastructure, ClusterClientResolver clients) {
        this.infrastructure = infrastructure;
        this.clients = clients;
    }

    Report inspect(String organization, String clusterId) {
        var cluster = infrastructure.cluster(organization, clusterId);
        if (cluster.getMode() != ClusterMode.KUBERNETES || cluster.getAgentUrl() != null
                || !(clients.resolve(cluster) instanceof Fabric8KubernetesClusterClient client)) {
            return unavailable("Cluster capacity requires a direct Kubernetes connection with node and pod list permissions");
        }
        try {
            var snapshot = SchedulingCapacity.snapshot(client.kubernetesClient());
            var capacity = snapshot.nodes().stream().filter(SchedulingCapacity.NodeCapacity::generallySchedulable).toList();
            BigDecimal cpuFree = capacity.stream().map(node -> free(node.allocatableCpu(), node.requestedCpu()))
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
            BigDecimal memoryFree = capacity.stream().map(node -> free(node.allocatableMemoryBytes(), node.requestedMemoryBytes()))
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
            int fragmentation = 0;
            for (var pod : snapshot.pending()) {
                BigDecimal cpu = pod.cpu() == null ? BigDecimal.ZERO : pod.cpu();
                BigDecimal memory = pod.memoryBytes() == null ? BigDecimal.ZERO : pod.memoryBytes();
                if (cpu.compareTo(cpuFree) <= 0 && memory.compareTo(memoryFree) <= 0 && capacity.stream().noneMatch(node ->
                        cpu.compareTo(free(node.allocatableCpu(), node.requestedCpu())) <= 0
                                && memory.compareTo(free(node.allocatableMemoryBytes(), node.requestedMemoryBytes())) <= 0)) {
                    fragmentation++;
                }
            }
            return new Report("AVAILABLE", Instant.now(), snapshot.nodes(), snapshot.pending().size(), fragmentation,
                    snapshot.pending().stream().filter(p -> p.reason() != null).limit(20).toList(),
                    "CPU and memory are Kubernetes requests. The fragmentation check compares resource fit only, excluding other scheduling constraints.");
        } catch (IllegalStateException | KubernetesClientException ex) {
            return unavailable("A complete Kubernetes node and pod inventory is unavailable");
        }
    }

    private static BigDecimal free(BigDecimal allocatable, BigDecimal requested) {
        return allocatable.subtract(requested).max(BigDecimal.ZERO);
    }

    private static Report unavailable(String reason) {
        return new Report("UNAVAILABLE", Instant.now(), List.of(), null, null, List.of(), reason);
    }

    record Report(String status, Instant evaluatedAt, List<SchedulingCapacity.NodeCapacity> nodes,
                  Integer pendingPods, Integer possibleFragmentation, List<SchedulingCapacity.PendingDemand> schedulingWarnings,
                  String explanation) {}
}
