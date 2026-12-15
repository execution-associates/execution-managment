CREATE TABLE inbox_mail_deliveries (
  member_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'accepted', 'failed', 'uncertain')),
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  provider_id TEXT,
  error_status INTEGER,
  error TEXT,
  PRIMARY KEY (member_id, request_id)
);

CREATE INDEX inbox_mail_deliveries_hourly_limit ON inbox_mail_deliveries (member_id, created_at);
