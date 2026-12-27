CREATE TABLE host_inventory (
    id VARCHAR(36) PRIMARY KEY,
    organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name VARCHAR(80) NOT NULL,
    token_hash VARCHAR(64) NOT NULL,
    snapshot TEXT,
    reported_at TIMESTAMP WITH TIME ZONE,
    UNIQUE (organization_id, name)
);
