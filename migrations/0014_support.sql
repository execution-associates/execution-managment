CREATE TABLE support_settings (
 id INTEGER PRIMARY KEY CHECK (id=1),
 config TEXT NOT NULL, revision INTEGER NOT NULL
);
CREATE TABLE support_threads (
 id TEXT PRIMARY KEY, channel TEXT NOT NULL, sender TEXT NOT NULL, updated INTEGER NOT NULL,
 received INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
 sending INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, claim TEXT, claimed INTEGER, revision INTEGER,
 messages TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX support_recent ON support_threads(updated);
CREATE INDEX support_queue ON support_threads(pending, received);
CREATE TABLE support_receipts (id TEXT PRIMARY KEY, nonce TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX support_receipts_time ON support_receipts(created);
CREATE TABLE support_limits (id TEXT PRIMARY KEY, hits INTEGER NOT NULL, bucket INTEGER NOT NULL);
