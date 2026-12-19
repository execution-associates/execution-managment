CREATE TABLE IF NOT EXISTS member_mcp (
  member_id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  grants TEXT NOT NULL DEFAULT '[]',
  token_hash TEXT UNIQUE,
  issued_at TEXT,
  last_used TEXT,
  last_tool TEXT,
  pending TEXT
);
CREATE TABLE IF NOT EXISTS mcp_policy (
  id INTEGER PRIMARY KEY CHECK(id=1),
  block_shared INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO mcp_policy (id) VALUES (1);
