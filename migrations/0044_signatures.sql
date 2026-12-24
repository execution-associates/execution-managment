-- One row per document sent for signature. blob_id holds the frozen PDF every signer sees.
CREATE TABLE sign_requests (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','sent','finishing','completed','declined','cancelled','expired')),
  revision TEXT NOT NULL,
  ordered INTEGER NOT NULL DEFAULT 0,
  shared INTEGER NOT NULL DEFAULT 0,
  days INTEGER NOT NULL DEFAULT 14,
  contact_id TEXT NOT NULL DEFAULT '',
  deal_id TEXT NOT NULL DEFAULT '',
  source_name TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  blob_id TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  hash TEXT NOT NULL,
  pages TEXT NOT NULL CHECK (json_valid(pages)),
  notes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(notes)),
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  expires_at INTEGER,
  closed_at INTEGER,
  final_file_id TEXT,
  final_hash TEXT,
  final_size INTEGER
);
CREATE INDEX sign_requests_owner ON sign_requests(owner_id, created_at DESC);
CREATE INDEX sign_requests_open ON sign_requests(status, expires_at) WHERE status IN ('sent','finishing');
CREATE INDEX sign_requests_file ON sign_requests(final_file_id) WHERE final_file_id IS NOT NULL;
CREATE INDEX sign_requests_deal ON sign_requests(deal_id) WHERE deal_id <> '';
CREATE INDEX sign_requests_contact ON sign_requests(contact_id) WHERE contact_id <> '';

CREATE TABLE sign_signers (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES sign_requests(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  viewed_at INTEGER,
  consented_at INTEGER,
  signed_at INTEGER,
  declined_at INTEGER,
  signed_name TEXT,
  signed_title TEXT,
  signed_date TEXT,
  mark TEXT CHECK (mark IS NULL OR json_valid(mark)),
  write_id TEXT,
  UNIQUE (request_id, position),
  UNIQUE (request_id, email)
);
-- Positions are fractions of the page as people see it, measured from its top left corner.
CREATE TABLE sign_fields (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES sign_requests(id) ON DELETE CASCADE,
  signer_id TEXT NOT NULL REFERENCES sign_signers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('signature','name','title','date')),
  page INTEGER NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  w REAL NOT NULL,
  h REAL NOT NULL
);
CREATE INDEX sign_fields_request ON sign_fields(request_id);
-- Only a digest of each private link is stored.
CREATE TABLE sign_links (
  token_hash TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES sign_requests(id) ON DELETE CASCADE,
  signer_id TEXT NOT NULL REFERENCES sign_signers(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sign_links_request ON sign_links(request_id);
-- Append only. Nothing in the app updates or deletes an event of a sent request.
CREATE TABLE sign_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES sign_requests(id) ON DELETE CASCADE,
  signer_id TEXT,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  agent TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX sign_events_request ON sign_events(request_id, id);
-- A null signer_id addresses the team member who sent the request.
CREATE TABLE sign_mail (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES sign_requests(id) ON DELETE CASCADE,
  signer_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('invite','reminder','completed','declined')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sending','accepted','failed','uncertain','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  due INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sign_mail_due ON sign_mail(status, due) WHERE status IN ('queued','sending');
CREATE INDEX sign_mail_request ON sign_mail(request_id);
