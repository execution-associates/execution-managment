CREATE TABLE IF NOT EXISTS ledger_accounts (
  code TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('asset','liability','equity','income','expense')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO ledger_accounts(code,name,type) VALUES
  ('1000','Cash','asset'),
  ('1100','Receivables','asset'),
  ('2000','Accounts payable','liability'),
  ('3000','Equity','equity'),
  ('4000','Sales','income'),
  ('5000','General expenses','expense'),
  ('5100','Advertising','expense'),
  ('5200','Software','expense'),
  ('5300','Travel','expense'),
  ('5400','Supplies','expense'),
  ('5500','Processing fees','expense');

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY NOT NULL,
  date TEXT NOT NULL,
  memo TEXT NOT NULL,
  source TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reversal_of TEXT UNIQUE REFERENCES ledger_entries(id)
);
CREATE INDEX IF NOT EXISTS ledger_entry_dates ON ledger_entries(date,created_at,id);
CREATE TABLE IF NOT EXISTS ledger_lines (
  entry_id TEXT NOT NULL REFERENCES ledger_entries(id),
  position INTEGER NOT NULL,
  account TEXT NOT NULL REFERENCES ledger_accounts(code),
  cents INTEGER NOT NULL CHECK(typeof(cents)='integer' AND cents <> 0),
  PRIMARY KEY(entry_id,position)
);
CREATE INDEX IF NOT EXISTS ledger_line_accounts ON ledger_lines(account,entry_id);
