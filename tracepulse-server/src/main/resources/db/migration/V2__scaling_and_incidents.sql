CREATE TABLE scaling_policies (
    workload_id VARCHAR(36) PRIMARY KEY REFERENCES workloads(id) ON DELETE CASCADE,
    configuration TEXT NOT NULL,
    evaluation_state TEXT NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE scaling_decisions (
    id VARCHAR(36) PRIMARY KEY,
    workload_id VARCHAR(36) NOT NULL REFERENCES workloads(id) ON DELETE CASCADE,
    evaluation TEXT NOT NULL,
    evaluated_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE INDEX idx_scaling_decisions_recent ON scaling_decisions(workload_id, evaluated_at DESC);

CREATE TABLE database_incidents (
    id VARCHAR(36) PRIMARY KEY,
    cluster_id VARCHAR(36) NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
    rule_code VARCHAR(8) NOT NULL,
    summary VARCHAR(255) NOT NULL,
    recommendation TEXT NOT NULL,
    started_at TIMESTAMP WITH TIME ZONE NOT NULL,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL,
    resolved_at TIMESTAMP WITH TIME ZONE,
    acknowledged_at TIMESTAMP WITH TIME ZONE,
    acknowledged_by VARCHAR(255),
    notified_at TIMESTAMP WITH TIME ZONE,
    occurrences INT NOT NULL,
    CONSTRAINT uk_database_incident UNIQUE (cluster_id, rule_code)
);
