CREATE TABLE IF NOT EXISTS studio_clients (
  session_hash TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  pair_hash TEXT NOT NULL UNIQUE,
  client TEXT NOT NULL,
  last_seen INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS studio_clients_expiry ON studio_clients(expires_at);
