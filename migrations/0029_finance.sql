CREATE TABLE finance_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  version INTEGER NOT NULL DEFAULT 0,
  grants TEXT NOT NULL DEFAULT '{}',
  change_id TEXT NOT NULL DEFAULT ''
);
INSERT INTO finance_settings(id) VALUES(1);
CREATE TABLE finance_access_log (
  id TEXT PRIMARY KEY,
  version INTEGER UNIQUE NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  subject TEXT,
  changed_at TEXT NOT NULL
);
