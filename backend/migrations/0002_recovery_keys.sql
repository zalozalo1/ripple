CREATE TABLE IF NOT EXISTS recovery_keys (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limit_expiry ON rate_limits(reset_at);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
