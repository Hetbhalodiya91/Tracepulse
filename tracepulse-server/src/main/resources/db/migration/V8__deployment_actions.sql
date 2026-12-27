CREATE TABLE deployment_actions (
    id VARCHAR(36) PRIMARY KEY,
    workload_id VARCHAR(36) NOT NULL REFERENCES workloads(id) ON DELETE CASCADE,
    workload_uid VARCHAR(120) NOT NULL,
    deployment_generation BIGINT NOT NULL,
    source_revision BIGINT,
    rollback_revision BIGINT,
    status VARCHAR(24) NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'DISPATCHING', 'VERIFYING',
        'SUCCEEDED', 'FAILED', 'HELD', 'REJECTED', 'CANCELLED')),
    request_reason VARCHAR(300) NOT NULL,
    requested_by VARCHAR(255) NOT NULL,
    approved_by VARCHAR(255),
    detail VARCHAR(300) NOT NULL,
    requested_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    dispatched_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX idx_deployment_actions_workload ON deployment_actions(workload_id, requested_at DESC);
CREATE INDEX idx_deployment_actions_queue ON deployment_actions(status, updated_at);
