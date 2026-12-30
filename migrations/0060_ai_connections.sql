CREATE TABLE IF NOT EXISTS ai_personal_connections (
  member_id TEXT NOT NULL,
  member_email TEXT NOT NULL,
  provider TEXT NOT NULL,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  PRIMARY KEY (member_id, provider)
);
