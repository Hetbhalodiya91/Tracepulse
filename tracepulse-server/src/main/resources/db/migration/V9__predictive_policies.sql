CREATE TABLE predictive_policies (
    workload_id VARCHAR(36) PRIMARY KEY REFERENCES workloads(id) ON DELETE CASCADE,
    configuration TEXT NOT NULL,
    version VARCHAR(36) NOT NULL,
    next_evaluation TIMESTAMP WITH TIME ZONE NOT NULL,
    evaluated_at TIMESTAMP WITH TIME ZONE,
    result TEXT,
    bound_uid VARCHAR(120)
);

CREATE INDEX idx_predictive_policies_due ON predictive_policies(next_evaluation);
