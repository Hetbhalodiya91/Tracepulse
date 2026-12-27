CREATE TABLE recovery_policies (
    workload_id VARCHAR(36) PRIMARY KEY REFERENCES workloads(id) ON DELETE CASCADE,
    configuration TEXT NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL
);
