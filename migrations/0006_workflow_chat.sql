CREATE TABLE automation_outbox_next (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms', 'chat')),
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare', 'twilio', 'textlink', 'resend', 'gmail', 'slack', 'mattermost')),
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'accepted', 'skipped', 'failed', 'uncertain')),
  due_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  provider_id TEXT,
  error TEXT,
  chat_fingerprint TEXT,
  UNIQUE (event_id, rule_id)
);

INSERT INTO automation_outbox_next (
  id, event_id, rule_id, rule_name, contact_id, channel, provider, recipient, subject, body, status,
  due_at, created_at, updated_at, attempts, provider_id, error
)
SELECT id, event_id, rule_id, rule_name, contact_id, channel, provider, recipient, subject, body, status,
  due_at, created_at, updated_at, attempts, provider_id, error
FROM automation_outbox;

DROP TABLE automation_outbox;
ALTER TABLE automation_outbox_next RENAME TO automation_outbox;

CREATE INDEX automation_outbox_due ON automation_outbox (status, due_at);
CREATE INDEX automation_outbox_recent ON automation_outbox (created_at DESC);
