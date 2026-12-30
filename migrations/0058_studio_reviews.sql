CREATE TABLE IF NOT EXISTS studio_reviews (
  session_hash TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  confirmation_id TEXT
);
CREATE INDEX IF NOT EXISTS studio_review_expiry ON studio_reviews(expires);
