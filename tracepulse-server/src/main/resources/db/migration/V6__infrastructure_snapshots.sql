CREATE TABLE infrastructure_snapshots (
    cluster_id VARCHAR(36) PRIMARY KEY REFERENCES clusters(id) ON DELETE CASCADE,
    observed_at TIMESTAMP WITH TIME ZONE NOT NULL,
    snapshot TEXT NOT NULL
);
