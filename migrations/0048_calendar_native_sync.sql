-- Native Google and Microsoft calendar accounts. Separate from calendar links and calendar mirroring.
CREATE TABLE calendar_native_accounts (
  member_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('google','microsoft')),
  owner TEXT NOT NULL,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'choose' CHECK (status IN ('choose','ok','reconnect')),
  calendar_id TEXT,
  calendar_name TEXT,
  lease TEXT,
  locked_until INTEGER NOT NULL DEFAULT 0,
  next_sync INTEGER NOT NULL DEFAULT 0,
  last_sync INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  PRIMARY KEY (member_id, provider)
);
CREATE INDEX calendar_native_due ON calendar_native_accounts (status, next_sync);

CREATE TABLE calendar_native_oauth (
  state_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  expires INTEGER NOT NULL
);

-- base is a digest of the last version both sides agreed on.
-- attempt is saved before a create so an uncertain response never makes a second copy.
CREATE TABLE calendar_native_links (
  member_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  attempt TEXT NOT NULL,
  remote_id TEXT,
  etag TEXT,
  base TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','synced','conflict','missing','blocked','ignored')),
  remote TEXT CHECK (remote IS NULL OR json_valid(remote)),
  checked_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (member_id, provider, event_id),
  UNIQUE (member_id, provider, remote_id)
);
