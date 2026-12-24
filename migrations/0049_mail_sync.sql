-- One optional Gmail and one optional Outlook connection per member. Grants are
-- AES-GCM sealed. Disconnecting clears the grant and keeps message receipts, so
-- reconnecting the same address never imports a message twice.
CREATE TABLE mail_sync_accounts (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  member_email TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft')),
  address TEXT NOT NULL,
  iv TEXT,
  ciphertext TEXT,
  since INTEGER NOT NULL,
  cursor TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconnect', 'disconnected')),
  error TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  next_sync INTEGER NOT NULL DEFAULT 0,
  last_sync INTEGER,
  lease TEXT,
  locked_until INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX mail_sync_connected ON mail_sync_accounts(member_id, provider) WHERE ciphertext IS NOT NULL;
CREATE INDEX mail_sync_due ON mail_sync_accounts(status, next_sync);

CREATE TABLE mail_sync_requests (
  state_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  verifier TEXT NOT NULL,
  days INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX mail_sync_request_owner ON mail_sync_requests(member_id);

-- The import queue and the receipt for each remote message. remote_* is the last
-- state seen at the provider, base_* the last state both sides agreed on.
CREATE TABLE mail_sync_messages (
  account_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'recheck', 'skipped')),
  message_id TEXT,
  rfc_key TEXT,
  sort INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  remote_read INTEGER NOT NULL DEFAULT 1,
  remote_star INTEGER NOT NULL DEFAULT 0,
  base_read INTEGER NOT NULL DEFAULT 1,
  base_star INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, remote_id)
);
CREATE INDEX mail_sync_queue ON mail_sync_messages(account_id, state, attempts, sort);
CREATE INDEX mail_sync_local ON mail_sync_messages(message_id);
CREATE INDEX mail_sync_rfc ON mail_sync_messages(rfc_key) WHERE rfc_key IS NOT NULL;
