CREATE TABLE website_landing_pages (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
  revision INTEGER NOT NULL CHECK (revision > 0),
  draft TEXT NOT NULL CHECK (json_valid(draft)),
  published TEXT CHECK (published IS NULL OR json_valid(published)),
  published_at TEXT,
  form_key TEXT,
  CHECK ((published IS NULL) = (published_at IS NULL)),
  CHECK ((published IS NULL) = (form_key IS NULL))
);
ALTER TABLE website_submissions ADD COLUMN page TEXT NOT NULL DEFAULT '';
CREATE INDEX website_submissions_page ON website_submissions(page, created_at DESC);
