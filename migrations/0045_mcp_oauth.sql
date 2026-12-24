-- Browser sign-in for personal MCP. Only hashes of codes and tokens are stored.
CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirects TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_oauth_clients_age ON mcp_oauth_clients(last_used);
-- member_version must match member_mcp.version. Role, access, email and session resets change it.
CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  member_version TEXT NOT NULL,
  tools TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  grant_id TEXT
);
CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  member_version TEXT NOT NULL,
  tools TEXT NOT NULL,
  access_hash TEXT NOT NULL UNIQUE,
  access_expires TEXT NOT NULL,
  refresh_hash TEXT NOT NULL UNIQUE,
  refresh_expires TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used TEXT,
  last_tool TEXT
);
CREATE INDEX IF NOT EXISTS mcp_oauth_grants_member ON mcp_oauth_grants(member_id);
-- Replaced refresh tokens. Presenting one again closes the connection.
CREATE TABLE IF NOT EXISTS mcp_oauth_spent (
  refresh_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  spent_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_oauth_spent_grant ON mcp_oauth_spent(grant_id);
