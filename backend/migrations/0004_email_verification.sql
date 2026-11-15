ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
CREATE TABLE IF NOT EXISTS verification_challenges (
 token_hash TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
 email TEXT NOT NULL UNIQUE COLLATE NOCASE, username TEXT, name TEXT, password TEXT,
 code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, next_send_at INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, sends INTEGER NOT NULL DEFAULT 1, claim_id TEXT,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS verification_expiry ON verification_challenges(expires_at);
-- Local development mail capture only. Production SMTP never writes message bodies here.
CREATE TABLE IF NOT EXISTS development_emails (
 id INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL,
 subject TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL
);
