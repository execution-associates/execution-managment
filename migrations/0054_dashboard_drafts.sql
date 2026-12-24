CREATE TABLE report_dashboard_drafts (
  member_id TEXT PRIMARY KEY NOT NULL,
  id TEXT NOT NULL,
  cards TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
