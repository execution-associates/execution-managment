CREATE TABLE report_feeds (
 id TEXT PRIMARY KEY NOT NULL,
 owner_id TEXT NOT NULL,
 token_hash TEXT NOT NULL,
 definition TEXT NOT NULL CHECK (json_valid(definition)),
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX report_feed_expiry ON report_feeds(expires_at);
