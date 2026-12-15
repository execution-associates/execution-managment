CREATE TABLE provider_credentials (
  name TEXT PRIMARY KEY,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL
);
CREATE TABLE oauth_requests (
  state_hash TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  verifier TEXT NOT NULL
);
