-- Bots are not members. They reach only the conversations they were added to, and no CRM records.
-- Only digests of the key and the posting address are stored.
CREATE TABLE chat_bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  token_hash TEXT UNIQUE,
  hook_hash TEXT UNIQUE,
  hook_conversation TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL,
  last_used INTEGER
);
CREATE UNIQUE INDEX chat_bots_name ON chat_bots(name COLLATE NOCASE);
CREATE INDEX chat_messages_author ON chat_messages(author_id, created_at);
