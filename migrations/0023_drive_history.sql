CREATE TABLE file_recovery (
  id TEXT PRIMARY KEY,
  blob_id TEXT NOT NULL UNIQUE,
  file_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('trash', 'version')),
  archived_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX file_recovery_owner ON file_recovery(owner_id,kind,file_id);
CREATE INDEX file_recovery_expiry ON file_recovery(expires_at);
