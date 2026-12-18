-- Optional diagnostics: coarse daily counts per module. No member, customer, URL or message data.
CREATE TABLE IF NOT EXISTS diagnostics_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  share INTEGER NOT NULL DEFAULT 0,
  last_shared_day TEXT
);
INSERT OR IGNORE INTO diagnostics_settings (id) VALUES (1);
CREATE TABLE IF NOT EXISTS diagnostics_counts (
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('view', 'error')),
  section TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, section)
);
