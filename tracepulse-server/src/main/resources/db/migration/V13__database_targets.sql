ALTER TABLE database_incidents ADD COLUMN database_target VARCHAR(63) NOT NULL DEFAULT 'default';
ALTER TABLE database_incidents DROP CONSTRAINT uk_database_incident;
ALTER TABLE database_incidents ADD CONSTRAINT uk_database_target_incident UNIQUE (cluster_id, database_target, rule_code);
