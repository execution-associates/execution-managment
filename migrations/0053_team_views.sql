CREATE TABLE IF NOT EXISTS crm_team_views (
  id TEXT PRIMARY KEY,
  area TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  layout TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(area, name)
);
