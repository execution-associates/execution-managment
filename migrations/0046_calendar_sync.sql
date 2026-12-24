-- Two-way calendar sync. 0045 is left for work in progress on another branch.
CREATE TABLE calendar_sync_calendars (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  connection TEXT NOT NULL DEFAULT '',
  remote TEXT NOT NULL,
  name TEXT NOT NULL,
  reads INTEGER NOT NULL,
  writes INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT 'busy',
  removing INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  UNIQUE (account, kind, connection, remote)
);
CREATE TABLE calendar_sync_events (
  calendar TEXT NOT NULL,
  key TEXT NOT NULL,
  uid TEXT NOT NULL,
  starts TEXT NOT NULL,
  ends TEXT NOT NULL,
  all_day INTEGER NOT NULL,
  title TEXT NOT NULL,
  busy INTEGER NOT NULL,
  PRIMARY KEY (calendar, key)
);
CREATE INDEX calendar_sync_events_time ON calendar_sync_events (starts, ends);
CREATE TABLE calendar_sync_links (
  account TEXT NOT NULL,
  target TEXT NOT NULL,
  source TEXT NOT NULL,
  source_key TEXT NOT NULL,
  remote TEXT NOT NULL,
  sig TEXT NOT NULL,
  state TEXT NOT NULL,
  ends TEXT NOT NULL,
  PRIMARY KEY (target, source, source_key)
);
CREATE INDEX calendar_sync_links_account ON calendar_sync_links (account);
CREATE TABLE calendar_sync_accounts (
  account TEXT PRIMARY KEY,
  synced_at INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);
