CREATE TABLE IF NOT EXISTS studio_turns (
  session_hash TEXT PRIMARY KEY,
  pair_hash TEXT NOT NULL UNIQUE,
  turn_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  answer TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS studio_expiry ON studio_turns(expires_at);
