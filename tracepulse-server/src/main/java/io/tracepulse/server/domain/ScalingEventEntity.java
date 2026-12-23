package io.tracepulse.server.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "scaling_events")
public class ScalingEventEntity {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "workload_id", nullable = false, length = 36)
    private String workloadId;

    @Column(name = "cluster_id", nullable = false, length = 36)
    private String clusterId;

    @Column(nullable = false, length = 120)
    private String namespace;

    @Column(name = "workload_name", nullable = false, length = 120)
    private String workloadName;

    @Column(name = "previous_replicas", nullable = false)
    private int previousReplicas;

    @Column(name = "desired_replicas", nullable = false)
    private int desiredReplicas;

    @Column(name = "trigger_source", nullable = false, length = 64)
    private String triggerSource;

    @Column(length = 500)
    private String reason;

    @Column(name = "triggered_by_email", length = 255)
    private String triggeredByEmail;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    protected ScalingEventEntity() {
    }

    public ScalingEventEntity(
            String workloadId,
            String clusterId,
            String namespace,
            String workloadName,
            int previousReplicas,
            int desiredReplicas,
            String triggerSource,
            String reason,
            String triggeredByEmail
    ) {
        this.id = UUID.randomUUID().toString();
        this.workloadId = workloadId;
        this.clusterId = clusterId;
        this.namespace = namespace;
        this.workloadName = workloadName;
        this.previousReplicas = previousReplicas;
        this.desiredReplicas = desiredReplicas;
        this.triggerSource = triggerSource;
        this.reason = reason;
        this.triggeredByEmail = triggeredByEmail;
        this.createdAt = Instant.now();
    }

    public String getId() {
        return id;
    }

    public String getWorkloadId() {
        return workloadId;
    }

    public String getClusterId() {
        return clusterId;
    }

    public String getNamespace() {
        return namespace;
    }

    public String getWorkloadName() {
        return workloadName;
    }

    public int getPreviousReplicas() {
        return previousReplicas;
    }

    public int getDesiredReplicas() {
        return desiredReplicas;
    }

    public String getTriggerSource() {
        return triggerSource;
    }

    public String getReason() {
        return reason;
    }

    public String getTriggeredByEmail() {
        return triggeredByEmail;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
