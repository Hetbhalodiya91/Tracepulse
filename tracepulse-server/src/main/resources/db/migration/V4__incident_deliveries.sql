CREATE TABLE incident_deliveries (
    incident_id VARCHAR(36) NOT NULL REFERENCES database_incidents(id) ON DELETE CASCADE,
    occurrence INT NOT NULL,
    channel VARCHAR(16) NOT NULL,
    delivered_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (incident_id, occurrence, channel)
);
