-- Media uploaded for scheduled social posts. The id is an unguessable URL token.
-- released_at: when no post referenced the upload (deleted after a grace period).
-- published_at: when every referencing post was published (deleted after the retention period).
CREATE TABLE social_media (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  ext TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  released_at INTEGER,
  published_at INTEGER
);
CREATE INDEX social_media_owner ON social_media (owner_id);
