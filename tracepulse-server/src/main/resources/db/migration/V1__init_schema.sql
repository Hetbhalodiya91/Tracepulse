CREATE TABLE organizations (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE users (
    id VARCHAR(36) PRIMARY KEY,
    full_name VARCHAR(120) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE memberships (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    role VARCHAR(32) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT uk_membership_user_org UNIQUE (user_id, organization_id)
);

CREATE TABLE clusters (
    id VARCHAR(36) PRIMARY KEY,
    organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name VARCHAR(120) NOT NULL,
    mode VARCHAR(32) NOT NULL,
    status VARCHAR(32) NOT NULL,
    agent_url VARCHAR(500),
    kubeconfig_path VARCHAR(500),
    kube_context VARCHAR(120),
    kubernetes_version VARCHAR(64),
    last_heartbeat_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE workloads (
    id VARCHAR(36) PRIMARY KEY,
    cluster_id VARCHAR(36) NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
    namespace VARCHAR(120) NOT NULL,
    name VARCHAR(120) NOT NULL,
    kind VARCHAR(64) NOT NULL,
    uid VARCHAR(120),
    desired_replicas INT NOT NULL,
    ready_replicas INT NOT NULL,
    available_replicas INT NOT NULL,
    image VARCHAR(500),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT uk_workload_cluster_ns_name UNIQUE (cluster_id, namespace, name)
);

CREATE TABLE scaling_events (
    id VARCHAR(36) PRIMARY KEY,
    workload_id VARCHAR(36) NOT NULL REFERENCES workloads(id) ON DELETE CASCADE,
    cluster_id VARCHAR(36) NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
    namespace VARCHAR(120) NOT NULL,
    workload_name VARCHAR(120) NOT NULL,
    previous_replicas INT NOT NULL,
    desired_replicas INT NOT NULL,
    trigger_source VARCHAR(64) NOT NULL,
    reason VARCHAR(500),
    triggered_by_email VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE notification_channels (
    id VARCHAR(36) PRIMARY KEY,
    organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name VARCHAR(120) NOT NULL,
    channel_type VARCHAR(32) NOT NULL,
    smtp_host VARCHAR(255) NOT NULL,
    smtp_port INT NOT NULL,
    smtp_username VARCHAR(255),
    from_address VARCHAR(255) NOT NULL,
    recipients VARCHAR(1000) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE audit_logs (
    id VARCHAR(36) PRIMARY KEY,
    organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    actor_email VARCHAR(255) NOT NULL,
    action VARCHAR(120) NOT NULL,
    resource_type VARCHAR(64) NOT NULL,
    resource_id VARCHAR(120) NOT NULL,
    details VARCHAR(1000),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE INDEX idx_workloads_cluster_id ON workloads(cluster_id);
CREATE INDEX idx_scaling_events_workload_id ON scaling_events(workload_id);
CREATE INDEX idx_audit_logs_org_id ON audit_logs(organization_id, created_at DESC);
