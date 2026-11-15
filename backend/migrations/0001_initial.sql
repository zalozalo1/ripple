PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
 username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
 password TEXT NOT NULL, avatar_id TEXT, color TEXT NOT NULL DEFAULT '#8277e8',
 bio TEXT NOT NULL DEFAULT '', show_presence INTEGER NOT NULL DEFAULT 1,
 read_receipts INTEGER NOT NULL DEFAULT 1, notifications INTEGER NOT NULL DEFAULT 1,
 sounds INTEGER NOT NULL DEFAULT 1, last_active INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS recovery (
 token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('direct','group')),
 name TEXT, pair_key TEXT UNIQUE, created_by TEXT NOT NULL REFERENCES users(id),
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL DEFAULT 'member',
 last_read INTEGER NOT NULL DEFAULT 0, last_delivered INTEGER NOT NULL DEFAULT 0,
 pinned INTEGER NOT NULL DEFAULT 0, muted INTEGER NOT NULL DEFAULT 0,
 archived INTEGER NOT NULL DEFAULT 0, deleted_until INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(conversation_id,user_id)
);
CREATE INDEX IF NOT EXISTS members_user ON members(user_id,conversation_id);
CREATE TABLE IF NOT EXISTS messages (
 id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id),
 sender_id TEXT NOT NULL REFERENCES users(id), client_id TEXT NOT NULL,
 text TEXT NOT NULL DEFAULT '', reply_id INTEGER REFERENCES messages(id),
 attachment_id TEXT, forwarded INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
 version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, edited_at INTEGER,
 UNIQUE(sender_id,client_id)
);
CREATE INDEX IF NOT EXISTS messages_history ON messages(conversation_id,id DESC);
CREATE TABLE IF NOT EXISTS hidden_messages (
 user_id TEXT NOT NULL REFERENCES users(id), message_id INTEGER NOT NULL REFERENCES messages(id),
 PRIMARY KEY(user_id,message_id)
);
CREATE TABLE IF NOT EXISTS reactions (
 message_id INTEGER NOT NULL REFERENCES messages(id), user_id TEXT NOT NULL REFERENCES users(id),
 emoji TEXT NOT NULL, PRIMARY KEY(message_id,user_id)
);
CREATE TABLE IF NOT EXISTS attachments (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id),
 name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS attachment_chunks (
 attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
 part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(attachment_id,part)
);
CREATE TABLE IF NOT EXISTS attachment_access (
 attachment_id TEXT NOT NULL REFERENCES attachments(id),
 conversation_id TEXT NOT NULL REFERENCES conversations(id), PRIMARY KEY(attachment_id,conversation_id)
);
CREATE TABLE IF NOT EXISTS blocks (
 blocker_id TEXT NOT NULL REFERENCES users(id), blocked_id TEXT NOT NULL REFERENCES users(id),
 PRIMARY KEY(blocker_id,blocked_id)
);
CREATE TABLE IF NOT EXISTS events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
 kind TEXT NOT NULL, conversation_id TEXT, payload TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_replay ON events(user_id,id);
CREATE TABLE IF NOT EXISTS rate_limits (
 key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL
);
