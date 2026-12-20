package io.tracepulse.server.domain;

import com.fasterxml.jackson.annotation.JsonIgnore;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.ClusterStatus;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "clusters")
public class ClusterEntity {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "organization_id", nullable = false, length = 36)
    private String organizationId;

    @Column(nullable = false, length = 120)
    private String name;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private ClusterMode mode;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private ClusterStatus status;

    @Column(name = "agent_url", length = 500)
    private String agentUrl;

    @Column(name = "agent_token_hash", length = 64)
    private String agentTokenHash;

    @Column(name = "kubeconfig_path", length = 500)
    private String kubeconfigPath;

    @Column(name = "kube_context", length = 120)
    private String kubeContext;

    @Column(name = "kubernetes_version", length = 64)
    private String kubernetesVersion;

    @Column(name = "last_heartbeat_at")
    private Instant lastHeartbeatAt;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    protected ClusterEntity() {
    }

    public ClusterEntity(
            String organizationId,
            String name,
            ClusterMode mode,
            ClusterStatus status,
            String agentUrl,
            String kubeconfigPath,
            String kubeContext,
            String kubernetesVersion
    ) {
        this.id = UUID.randomUUID().toString();
        this.organizationId = organizationId;
        this.name = name;
        this.mode = mode;
        this.status = status;
        this.agentUrl = agentUrl;
        this.kubeconfigPath = kubeconfigPath;
        this.kubeContext = kubeContext;
        this.kubernetesVersion = kubernetesVersion;
        this.lastHeartbeatAt = Instant.now();
        this.createdAt = Instant.now();
    }

    public String getId() {
        return id;
    }

    public String getOrganizationId() {
        return organizationId;
    }

    public String getName() {
        return name;
    }

    public ClusterMode getMode() {
        return mode;
    }

    public ClusterStatus getStatus() {
        if (mode == ClusterMode.AGENT && status == ClusterStatus.CONNECTED && lastHeartbeatAt != null
                && lastHeartbeatAt.isBefore(Instant.now().minusSeconds(60))) {
            return ClusterStatus.DISCONNECTED;
        }
        return status;
    }

    public void setStatus(ClusterStatus status) {
        this.status = status;
    }

    public String getAgentUrl() {
        return agentUrl;
    }

    @JsonIgnore
    public String getAgentTokenHash() {
        return agentTokenHash;
    }

    public void setAgentTokenHash(String agentTokenHash) {
        this.agentTokenHash = agentTokenHash;
    }

    public String getKubeconfigPath() {
        return kubeconfigPath;
    }

    public String getKubeContext() {
        return kubeContext;
    }

    public String getKubernetesVersion() {
        return kubernetesVersion;
    }

    public void setKubernetesVersion(String kubernetesVersion) {
        this.kubernetesVersion = kubernetesVersion;
    }

    public Instant getLastHeartbeatAt() {
        return lastHeartbeatAt;
    }

    public void setLastHeartbeatAt(Instant lastHeartbeatAt) {
        this.lastHeartbeatAt = lastHeartbeatAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
