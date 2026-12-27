CREATE TABLE intelligence_jobs (
    id VARCHAR(36) PRIMARY KEY,
    organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    workload_id VARCHAR(36) NOT NULL REFERENCES workloads(id) ON DELETE CASCADE,
    kind VARCHAR(32) NOT NULL,
    status VARCHAR(16) NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETE', 'FAILED')),
    configuration TEXT NOT NULL,
    result TEXT,
    failure VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE INDEX idx_intelligence_queue ON intelligence_jobs(status, created_at);
CREATE INDEX idx_intelligence_org_history ON intelligence_jobs(organization_id, workload_id, kind, created_at);
CREATE INDEX idx_intelligence_retention ON intelligence_jobs(updated_at);
