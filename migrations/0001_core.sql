CREATE TABLE workspace_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  document TEXT NOT NULL CHECK (json_valid(document)),
  revision INTEGER NOT NULL CHECK (revision >= 0),
  last_write TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE member_invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  member_id TEXT NOT NULL,
  member_email TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_session_hash TEXT,
  revoked_at TEXT
);
CREATE UNIQUE INDEX member_invites_pending ON member_invites (member_id)
  WHERE used_at IS NULL AND revoked_at IS NULL;

CREATE TABLE member_sessions (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  member_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX member_sessions_member ON member_sessions (member_id, expires_at);
CREATE INDEX member_sessions_expires ON member_sessions (expires_at);

CREATE TABLE member_credentials (
  member_id TEXT PRIMARY KEY,
  member_email TEXT NOT NULL,
  salt TEXT NOT NULL,
  passphrase_hash TEXT NOT NULL
);

CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY,
  bucket INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE workspace_files (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  created_at TEXT NOT NULL
);
CREATE INDEX workspace_files_owner ON workspace_files (owner_id, created_at DESC);

CREATE TABLE file_cleanup (
  id TEXT PRIMARY KEY,
  delete_after TEXT NOT NULL
);
CREATE INDEX file_cleanup_due ON file_cleanup (delete_after);
