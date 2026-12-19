-- No raw numbers or recordings. Clear short-lived context after a call.
CREATE TABLE voice_calls (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  started INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  connection TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  history TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX voice_started ON voice_calls(started);
CREATE TABLE voice_receipts (id TEXT PRIMARY KEY, received INTEGER NOT NULL);
CREATE INDEX voice_received ON voice_receipts(received);
