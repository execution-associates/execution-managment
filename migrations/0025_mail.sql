-- Reusable plain-text email signature, one per member. Private to that member.
CREATE TABLE mail_signatures (
  member_id TEXT PRIMARY KEY,
  signature TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
