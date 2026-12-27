CREATE INDEX idx_cluster_org_recent ON clusters(organization_id, created_at DESC);
CREATE INDEX idx_scaling_workload_recent ON scaling_events(workload_id, created_at DESC);
