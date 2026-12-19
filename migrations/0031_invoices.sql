CREATE TABLE finance_invoices (
 number INTEGER PRIMARY KEY AUTOINCREMENT,
 id TEXT NOT NULL UNIQUE,
 revision INTEGER NOT NULL CHECK (revision > 0),
 contact_id TEXT NOT NULL,
 deal_id TEXT NOT NULL,
 customer TEXT NOT NULL,
 email TEXT NOT NULL,
 issuer TEXT NOT NULL,
 items TEXT NOT NULL,
 terms TEXT NOT NULL,
 issued TEXT,
 due TEXT NOT NULL,
 voided TEXT,
 total INTEGER NOT NULL CHECK (total>0),
 paid INTEGER NOT NULL DEFAULT 0 CHECK (paid>=0 AND paid<=total),
 last_change TEXT NOT NULL
);
CREATE INDEX finance_invoices_due ON finance_invoices(due) WHERE issued IS NOT NULL AND voided IS NULL AND paid<total;
CREATE TABLE finance_receipts (
 id TEXT NOT NULL PRIMARY KEY,
 invoice_id TEXT NOT NULL REFERENCES finance_invoices(id),
 cents INTEGER NOT NULL CHECK (cents>0),
 received TEXT NOT NULL,
 stripe TEXT,
 reference TEXT NOT NULL,
 reversed TEXT
);
CREATE INDEX finance_receipts_invoice ON finance_receipts(invoice_id);
CREATE UNIQUE INDEX finance_receipts_stripe ON finance_receipts(stripe) WHERE reversed IS NULL;
CREATE TABLE finance_invoice_history (
 invoice_id TEXT NOT NULL REFERENCES finance_invoices(id),
 revision INTEGER NOT NULL,
 actor TEXT NOT NULL,
 action TEXT NOT NULL,
 at TEXT NOT NULL,
 reason TEXT NOT NULL,
 entry_id TEXT,
 PRIMARY KEY (invoice_id,revision)
);
CREATE TABLE finance_series (
 id TEXT PRIMARY KEY,
 invoice_id TEXT NOT NULL REFERENCES finance_invoices(id),
 next_date TEXT NOT NULL,
 anchor INTEGER NOT NULL,
 terms INTEGER NOT NULL,
 remaining INTEGER NOT NULL CHECK(remaining>=0),
 actor TEXT NOT NULL,
 created TEXT NOT NULL,
 stopped TEXT,
 stopped_by TEXT,
 last_run TEXT
);
CREATE UNIQUE INDEX finance_active_series ON finance_series(invoice_id) WHERE stopped IS NULL;
CREATE INDEX finance_series_due ON finance_series(next_date) WHERE stopped IS NULL;
