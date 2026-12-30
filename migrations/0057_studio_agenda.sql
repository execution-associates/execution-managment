CREATE TABLE studio_agenda (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  schedule_at INTEGER NOT NULL,
  agenda_date TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  calendar INTEGER NOT NULL,
  tasks INTEGER NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('cloudflare','resend')),
  status TEXT NOT NULL CHECK(status IN ('review','scheduled','sending','sent','failed','uncertain','canceled')),
  next_attempt INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT,
  error TEXT
);
CREATE INDEX studio_agenda_due ON studio_agenda(status, next_attempt);
CREATE INDEX studio_agenda_owner ON studio_agenda(member_id, recipient, updated_at DESC);
