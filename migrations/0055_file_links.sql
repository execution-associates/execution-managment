-- One public link per Drive file. Only the token's digest is kept, so a lost address is replaced, not read back.
CREATE TABLE file_links (
  file_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_files(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
