package io.tracepulse.server.service;

import io.tracepulse.agent.kubernetes.KubernetesClusterClient;
import io.tracepulse.core.model.AgentHeartbeatPayload;
import io.tracepulse.core.model.ClusterConnectionInfo;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.ClusterStatus;
import io.tracepulse.core.model.PodSummary;
import io.tracepulse.core.model.ScaleResult;
import io.tracepulse.core.model.WorkloadSummary;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.domain.ScalingEventEntity;
import io.tracepulse.server.domain.WorkloadEntity;
import io.tracepulse.server.intelligence.DeploymentActionStore;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.repository.ScalingEventRepository;
import io.tracepulse.server.repository.WorkloadRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

import java.time.Instant;
import java.util.List;

@Service
public class ClusterWorkloadService {

    private final ClusterRepository clusterRepository;
    private final WorkloadRepository workloadRepository;
    private final ScalingEventRepository scalingEventRepository;
    private final ClusterClientResolver clientResolver;
    private final AuditService auditService;
    private final ScalingPolicyStore scalingPolicies;
    private final DeploymentActionStore deploymentActions;
    private final DatabaseIncidents database;
    private final boolean directConnectionsAllowed;

    public ClusterWorkloadService(
            ClusterRepository clusterRepository,
            WorkloadRepository workloadRepository,
            ScalingEventRepository scalingEventRepository,
            ClusterClientResolver clientResolver,
            AuditService auditService,
            ScalingPolicyStore scalingPolicies,
            DeploymentActionStore deploymentActions,
            DatabaseIncidents database,
            @Value("${tracepulse.security.allow-direct-clusters:false}") boolean directConnectionsAllowed
    ) {
        this.clusterRepository = clusterRepository;
        this.workloadRepository = workloadRepository;
        this.scalingEventRepository = scalingEventRepository;
        this.clientResolver = clientResolver;
        this.auditService = auditService;
        this.scalingPolicies = scalingPolicies;
        this.deploymentActions = deploymentActions;
        this.database = database;
        this.directConnectionsAllowed = directConnectionsAllowed;
    }

    public List<ClusterEntity> listClusters(String organizationId) {
        return clusterRepository.findByOrganizationIdOrderByCreatedAtDesc(organizationId);
    }

    public ClusterEntity getCluster(String organizationId, String clusterId) {
        return clusterRepository.findByIdAndOrganizationId(clusterId, organizationId)
                .orElseThrow(() -> new IllegalArgumentException("Cluster not found: " + clusterId));
    }

    @Transactional
    public ClusterEntity registerCluster(
            AuthenticatedUser actor,
            String name,
            ClusterMode mode,
            String agentUrl,
            String kubeconfigPath,
            String kubeContext
    ) {
        boolean live = mode == ClusterMode.KUBERNETES;
        if (!directConnectionsAllowed && live) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "This control plane requires an outbound agent for live clusters");
        }
        boolean outbound = mode == ClusterMode.AGENT;
        ClusterEntity cluster = new ClusterEntity(
                actor.organizationId(),
                name.trim(),
                mode,
                ClusterStatus.CONNECTED,
                live && agentUrl != null && !agentUrl.isBlank() ? agentUrl.trim() : null,
                live && kubeconfigPath != null && !kubeconfigPath.isBlank() ? kubeconfigPath.trim() : null,
                live && kubeContext != null && !kubeContext.isBlank() ? kubeContext.trim() : null,
                null
        );

        ClusterConnectionInfo info = outbound
                ? new ClusterConnectionInfo(false, mode, "unknown", 0, "Waiting for agent enrollment")
                : clientResolver.resolve(cluster).testConnection();
        cluster.setStatus(info.connected() ? ClusterStatus.CONNECTED : ClusterStatus.DEGRADED);
        cluster.setKubernetesVersion(info.kubernetesVersion());
        cluster.setLastHeartbeatAt(outbound ? null : Instant.now());

        ClusterEntity saved = clusterRepository.save(cluster);
        auditService.record(
                actor.organizationId(),
                actor.email(),
                "CLUSTER_REGISTERED",
                "CLUSTER",
                saved.getId(),
                "Registered " + saved.getName() + " (" + saved.getMode() + ")"
        );
        if (info.connected()) {
            discoverAndSyncWorkloads(actor.organizationId(), saved.getId(), null);
        }
        return saved;
    }

    @Transactional
    public ClusterConnectionInfo testCluster(String organizationId, String clusterId) {
        ClusterEntity cluster = getCluster(organizationId, clusterId);
        if (cluster.getMode() == ClusterMode.AGENT) {
            boolean recent = cluster.getLastHeartbeatAt() != null && cluster.getLastHeartbeatAt().isAfter(Instant.now().minusSeconds(60));
            boolean connected = recent && cluster.getStatus() == ClusterStatus.CONNECTED;
            return new ClusterConnectionInfo(connected, cluster.getMode(), cluster.getKubernetesVersion(),
                    listNamespaces(organizationId, clusterId).size(), connected ? "Receiving agent reports" : "Waiting for a healthy agent report");
        }
        ClusterConnectionInfo info = clientResolver.resolve(cluster).testConnection();
        cluster.setStatus(info.connected() ? ClusterStatus.CONNECTED : ClusterStatus.DEGRADED);
        cluster.setKubernetesVersion(info.kubernetesVersion());
        cluster.setLastHeartbeatAt(Instant.now());
        clusterRepository.save(cluster);
        return info;
    }

    public List<String> listNamespaces(String organizationId, String clusterId) {
        ClusterEntity cluster = getCluster(organizationId, clusterId);
        if (cluster.getMode() == ClusterMode.AGENT) {
            return workloadRepository.findByClusterIdOrderByNamespaceAscNameAsc(clusterId).stream()
                    .map(WorkloadEntity::getNamespace).distinct().toList();
        }
        return clientResolver.resolve(cluster).listNamespaces();
    }

    @Transactional
    public List<WorkloadEntity> discoverAndSyncWorkloads(String organizationId, String clusterId, String namespace) {
        ClusterEntity cluster = getCluster(organizationId, clusterId);
        if (cluster.getMode() != ClusterMode.AGENT) {
            syncWorkloads(clusterId, clientResolver.resolve(cluster).listDeployments(namespace));
            cluster.setStatus(ClusterStatus.CONNECTED);
            cluster.setLastHeartbeatAt(Instant.now());
            clusterRepository.save(cluster);
        }

        return (namespace != null && !namespace.isBlank())
                ? workloadRepository.findByClusterIdAndNamespaceOrderByNameAsc(clusterId, namespace)
                : workloadRepository.findByClusterIdOrderByNamespaceAscNameAsc(clusterId);
    }

    public List<PodSummary> listPods(String organizationId, String workloadId) {
        WorkloadEntity workload = getOwnedWorkload(organizationId, workloadId);
        ClusterEntity cluster = getCluster(organizationId, workload.getClusterId());
        if (cluster.getMode() == ClusterMode.AGENT) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Pod details require a direct cluster connection");
        }
        return clientResolver.resolve(cluster).listPods(workload.getNamespace(), workload.getName());
    }

    @Transactional
    public ScaleOutcome scaleWorkload(AuthenticatedUser actor, String workloadId, int desiredReplicas, String reason) {
        WorkloadEntity workload = getOwnedWorkload(actor.organizationId(), workloadId);
        ClusterEntity cluster = getCluster(actor.organizationId(), workload.getClusterId());
        if (cluster.getMode() == ClusterMode.AGENT) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Use an agent-managed scaling policy for this cluster");
        }
        scalingPolicies.lockCluster(cluster.getId());
        if (deploymentActions.blocksScaling(workloadId)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "An approved rollout action is in progress for this Deployment");
        }
        KubernetesClusterClient client = clientResolver.resolve(cluster);
        var actual = client.deployment(workload.getNamespace(), workload.getName())
                .orElseThrow(() -> new IllegalArgumentException("Deployment no longer exists"));
        if (desiredReplicas > actual.desiredReplicas()) {
            int connections = scalingPolicies.find(workloadId).map(saved -> saved.policy().connectionsPerPod()).orElse(0);
            if (cluster.getAgentUrl() == null) {
                connections = Math.max(connections, client.customScalerConnectionsPerPod(workload.getNamespace(), workload.getName()));
            }
            Integer cap = database.cap(cluster.getId(), workload.getNamespace(), workload.getName(), actual.desiredReplicas(), actual.readyReplicas(), connections);
            if (cap != null && desiredReplicas > cap) {
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "PostgreSQL connection budget permits at most " + cap + " replicas");
            }
        }

        String effectiveReason = (reason != null && !reason.isBlank()) ? reason.trim() : "Manual scale via dashboard";
        ScaleResult result = client
                .scaleDeployment(workload.getNamespace(), workload.getName(), desiredReplicas, effectiveReason);
        if (!result.success()) {
            throw new IllegalStateException(result.message());
        }
        clientResolver.invalidateMetricInventory(cluster.getId());

        workload.syncFromCluster(
                workload.getUid(),
                desiredReplicas,
                result.readyReplicas(),
                result.readyReplicas(),
                workload.getImage()
        );
        workloadRepository.save(workload);

        ScalingEventEntity event = scalingEventRepository.save(new ScalingEventEntity(
                workload.getId(),
                cluster.getId(),
                workload.getNamespace(),
                workload.getName(),
                result.previousReplicas(),
                desiredReplicas,
                "MANUAL",
                effectiveReason,
                actor.email()
        ));

        auditService.record(
                actor.organizationId(),
                actor.email(),
                "WORKLOAD_SCALED",
                "WORKLOAD",
                workload.getId(),
                "Scaled " + workload.getNamespace() + "/" + workload.getName()
                        + " from " + result.previousReplicas() + " to " + desiredReplicas
        );

        return new ScaleOutcome(workload, event, result);
    }

    public List<ScalingEventEntity> listScalingEvents(String organizationId, String workloadId) {
        getOwnedWorkload(organizationId, workloadId);
        return scalingEventRepository.findByWorkloadIdOrderByCreatedAtDesc(workloadId);
    }

    @Transactional
    public void ingestAgentHeartbeat(ClusterEntity cluster, AgentHeartbeatPayload payload) {
        cluster.setStatus(payload.status());
        cluster.setKubernetesVersion(payload.kubernetesVersion());
        cluster.setLastHeartbeatAt(Instant.now());
        clusterRepository.save(cluster);
        if (payload.workloads() != null) {
            syncWorkloads(cluster.getId(), payload.workloads());
        }
    }

    public WorkloadEntity getOwnedWorkload(String organizationId, String workloadId) {
        WorkloadEntity workload = workloadRepository.findById(workloadId)
                .orElseThrow(() -> new IllegalArgumentException("Workload not found: " + workloadId));
        getCluster(organizationId, workload.getClusterId());
        return workload;
    }

    private void syncWorkloads(String clusterId, List<WorkloadSummary> items) {
        if (items.isEmpty()) return;
        record Key(String namespace, String name) {}
        var existing = new java.util.HashMap<Key, WorkloadEntity>();
        for (var row : workloadRepository.findByClusterIdOrderByNamespaceAscNameAsc(clusterId)) {
            existing.put(new Key(row.getNamespace(), row.getName()), row);
        }
        // Existing rows are managed by the surrounding transaction.
        for (var item : items) {
            var key = new Key(item.namespace(), item.name());
            var entity = existing.computeIfAbsent(key, ignored ->
                    workloadRepository.save(new WorkloadEntity(
                        clusterId,
                        item.namespace(),
                        item.name(),
                        item.kind(),
                        item.uid(),
                        item.desiredReplicas(),
                        item.readyReplicas(),
                        item.availableReplicas(),
                        item.image()
                )));
            entity.syncFromCluster(item.uid(), item.desiredReplicas(), item.readyReplicas(),
                    item.availableReplicas(), item.image());
        }
    }

    public record ScaleOutcome(WorkloadEntity workload, ScalingEventEntity event, ScaleResult result) {
    }
}
