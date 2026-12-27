CREATE TABLE metric_samples (
    workload_id VARCHAR(36) NOT NULL REFERENCES workloads(id) ON DELETE CASCADE,
    captured_at TIMESTAMP WITH TIME ZONE NOT NULL,
    hour_start TIMESTAMP WITH TIME ZONE NOT NULL,
    cpu DOUBLE PRECISION,
    memory_bytes DOUBLE PRECISION,
    requests DOUBLE PRECISION,
    sample TEXT NOT NULL,
    PRIMARY KEY (workload_id, captured_at)
);
CREATE INDEX metric_samples_time ON metric_samples(captured_at);
CREATE INDEX metric_samples_hour ON metric_samples(hour_start);
CREATE TABLE metric_hours (
    workload_id VARCHAR(36) NOT NULL REFERENCES workloads(id) ON DELETE CASCADE,
    hour_start TIMESTAMP WITH TIME ZONE NOT NULL,
    samples BIGINT NOT NULL,
    avg_cpu DOUBLE PRECISION,
    avg_memory_bytes DOUBLE PRECISION,
    avg_requests DOUBLE PRECISION,
    PRIMARY KEY (workload_id, hour_start)
);
CREATE TABLE dashboard_preferences (
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    pref_key VARCHAR(80) NOT NULL,
    pref_value TEXT NOT NULL,
    PRIMARY KEY (user_id, organization_id, pref_key)
);
CREATE TABLE storage_backups (completed_at TIMESTAMP WITH TIME ZONE PRIMARY KEY);
CREATE INDEX scaling_decisions_time ON scaling_decisions(evaluated_at);
CREATE INDEX audit_logs_time ON audit_logs(created_at);
