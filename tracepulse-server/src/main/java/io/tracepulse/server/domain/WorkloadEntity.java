package io.tracepulse.server.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "workloads")
public class WorkloadEntity {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "cluster_id", nullable = false, length = 36)
    private String clusterId;

    @Column(nullable = false, length = 120)
    private String namespace;

    @Column(nullable = false, length = 120)
    private String name;

    @Column(nullable = false, length = 64)
    private String kind;

    @Column(length = 120)
    private String uid;

    @Column(name = "desired_replicas", nullable = false)
    private int desiredReplicas;

    @Column(name = "ready_replicas", nullable = false)
    private int readyReplicas;

    @Column(name = "available_replicas", nullable = false)
    private int availableReplicas;

    @Column(length = 500)
    private String image;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected WorkloadEntity() {
    }

    public WorkloadEntity(
            String clusterId,
            String namespace,
            String name,
            String kind,
            String uid,
            int desiredReplicas,
            int readyReplicas,
            int availableReplicas,
            String image
    ) {
        this.id = UUID.randomUUID().toString();
        this.clusterId = clusterId;
        this.namespace = namespace;
        this.name = name;
        this.kind = kind;
        this.uid = uid;
        this.desiredReplicas = desiredReplicas;
        this.readyReplicas = readyReplicas;
        this.availableReplicas = availableReplicas;
        this.image = image;
        this.updatedAt = Instant.now();
    }

    public void syncFromCluster(String uid, int desiredReplicas, int readyReplicas, int availableReplicas, String image) {
        if (java.util.Objects.equals(this.uid, uid) && java.util.Objects.equals(this.image, image)
                && this.desiredReplicas == desiredReplicas && this.readyReplicas == readyReplicas
                && this.availableReplicas == availableReplicas) return;
        this.uid = uid;
        this.desiredReplicas = desiredReplicas;
        this.readyReplicas = readyReplicas;
        this.availableReplicas = availableReplicas;
        this.image = image;
        this.updatedAt = Instant.now();
    }

    public String getId() {
        return id;
    }

    public String getClusterId() {
        return clusterId;
    }

    public String getNamespace() {
        return namespace;
    }

    public String getName() {
        return name;
    }

    public String getKind() {
        return kind;
    }

    public String getUid() {
        return uid;
    }

    public int getDesiredReplicas() {
        return desiredReplicas;
    }

    public int getReadyReplicas() {
        return readyReplicas;
    }

    public int getAvailableReplicas() {
        return availableReplicas;
    }

    public String getImage() {
        return image;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }
}
