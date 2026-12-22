CREATE TABLE zoom_accounts (
  member_id TEXT PRIMARY KEY,
  iv TEXT,
  ciphertext TEXT,
  state_hash TEXT UNIQUE,
  session_hash TEXT,
  expires INTEGER,
  lease TEXT,
  locked_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE zoom_meetings (
  event_id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  schedule TEXT NOT NULL,
  meeting_id TEXT,
  join_url TEXT,
  pending_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX zoom_meetings_owner ON zoom_meetings(member_id);
