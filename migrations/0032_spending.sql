CREATE TABLE finance_expenses (
  id TEXT PRIMARY KEY REFERENCES ledger_entries(id),
  vendor TEXT NOT NULL,
  project_id TEXT,
  category TEXT NOT NULL REFERENCES ledger_accounts(code),
  cents INTEGER NOT NULL CHECK(cents > 0),
  memo TEXT NOT NULL,
  receipt TEXT REFERENCES workspace_files(id),
  fingerprint TEXT NOT NULL
);
CREATE TABLE finance_expense_voids (
  id TEXT PRIMARY KEY REFERENCES ledger_entries(id),
  expense_id TEXT NOT NULL UNIQUE REFERENCES finance_expenses(id),
  reason TEXT NOT NULL
);
CREATE TABLE finance_bank (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  date TEXT NOT NULL,
  description TEXT NOT NULL,
  reference TEXT NOT NULL,
  cents INTEGER NOT NULL CHECK(cents <> 0),
  actor TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  entry_id TEXT UNIQUE REFERENCES ledger_entries(id),
  last_event TEXT
);
CREATE INDEX finance_bank_date ON finance_bank(date DESC,id);
CREATE TABLE finance_reconciliations (
  id TEXT PRIMARY KEY,
  bank_id TEXT NOT NULL REFERENCES finance_bank(id),
  entry_id TEXT NOT NULL REFERENCES ledger_entries(id),
  action TEXT NOT NULL CHECK(action IN ('match','unmatch')),
  actor TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX finance_history ON finance_reconciliations(bank_id,at);
