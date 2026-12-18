-- Aggregate totals only. Rows are bounded by retention days x two kinds x the fixed module list.
CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('view', 'error')),
  section TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  reports INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, section)
);
