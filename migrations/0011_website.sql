CREATE TABLE website_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (revision > 0),
  draft TEXT NOT NULL CHECK (json_valid(draft)),
  published TEXT CHECK (published IS NULL OR json_valid(published)),
  published_at TEXT,
  form_key TEXT,
  CHECK ((published IS NULL) = (published_at IS NULL)),
  CHECK ((published IS NULL) = (form_key IS NULL))
);

CREATE TABLE website_submissions (
  id TEXT PRIMARY KEY NOT NULL,
  contact_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  notes TEXT NOT NULL,
  owner_id TEXT,
  starts_at TEXT,
  ends_at TEXT,
  time_zone TEXT,
  booking_status TEXT CHECK (booking_status IN ('pending', 'confirmed', 'declined')),
  event_id TEXT,
  CHECK ((starts_at IS NULL) = (booking_status IS NULL)),
  CHECK ((booking_status = 'confirmed') = (event_id IS NOT NULL))
);
CREATE INDEX website_submissions_bookings ON website_submissions (booking_status, created_at DESC);
CREATE INDEX website_submissions_recent ON website_submissions (created_at DESC);

CREATE TABLE website_attempts (
  key TEXT PRIMARY KEY,
  bucket INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);
CREATE INDEX website_attempts_bucket ON website_attempts (bucket);
