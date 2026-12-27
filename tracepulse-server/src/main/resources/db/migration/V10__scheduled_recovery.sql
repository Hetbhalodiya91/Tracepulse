ALTER TABLE recovery_policies ADD COLUMN next_assessment TIMESTAMP WITH TIME ZONE;
ALTER TABLE deployment_actions ADD COLUMN automatic_authorization_at TIMESTAMP WITH TIME ZONE;
CREATE INDEX idx_recovery_policies_due ON recovery_policies(next_assessment);
