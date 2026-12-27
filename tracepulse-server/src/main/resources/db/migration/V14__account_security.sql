CREATE TABLE login_sessions (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX login_expiry ON login_sessions(expires_at);
CREATE INDEX login_owner ON login_sessions(user_id);

CREATE TABLE authenticators (
    user_id VARCHAR(36) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret VARCHAR(256) NOT NULL,
    recovery_hash VARCHAR(100) NOT NULL,
    enabled BOOLEAN NOT NULL,
    last_step BIGINT NOT NULL
);
