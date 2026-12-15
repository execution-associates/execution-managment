CREATE TABLE automation_outbox (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare', 'twilio', 'textlink', 'resend', 'gmail')),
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
  UNIQUE (event_id, rule_id)
);
CREATE INDEX automation_outbox_due ON automation_outbox (status, due_at);
CREATE INDEX automation_outbox_recent ON automation_outbox (created_at DESC);

CREATE TABLE automation_opt_out (
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  recipient_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (channel, recipient_hash)
);

CREATE TABLE social_publish_attempts (
  post_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'published', 'failed', 'review')),
  updated_at INTEGER NOT NULL,
  url TEXT,
  error TEXT
);
