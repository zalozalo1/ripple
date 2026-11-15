CREATE TABLE calls (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 created_by TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK(kind IN ('voice','video')),
 created_at INTEGER NOT NULL, answered_at INTEGER, ended_at INTEGER, end_reason TEXT,
 ring_until INTEGER NOT NULL
);
CREATE UNIQUE INDEX calls_one_live ON calls(conversation_id) WHERE ended_at IS NULL;
CREATE TABLE call_participants (
 call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 state TEXT NOT NULL CHECK(state IN ('invited','joined','declined','left','busy')),
 client_id TEXT, last_seen INTEGER NOT NULL,
 microphone INTEGER NOT NULL DEFAULT 1, camera INTEGER NOT NULL DEFAULT 0,
 sharing INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(call_id,user_id)
);
CREATE UNIQUE INDEX calls_one_per_user ON call_participants(user_id) WHERE state='joined';
CREATE INDEX calls_user ON call_participants(user_id,state);
CREATE TABLE call_signals (
 id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
 sender_id TEXT NOT NULL, sender_client TEXT NOT NULL, target_id TEXT NOT NULL, target_client TEXT NOT NULL,
 nonce TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL,
 UNIQUE(call_id,sender_id,sender_client,nonce)
);
CREATE INDEX call_signal_inbox ON call_signals(call_id,target_id,target_client,id);
CREATE INDEX call_signal_expiry ON call_signals(created_at);
ALTER TABLE messages ADD COLUMN call_data TEXT;
