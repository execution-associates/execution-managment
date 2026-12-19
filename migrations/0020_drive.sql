-- Personal organization never changes the shared workspace document or file ownership.
CREATE TABLE member_drives (
  member_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK (revision > 0),
  layout TEXT NOT NULL CHECK (json_valid(layout))
);
