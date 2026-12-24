-- OAuth 2.1 connections. An agent's access and refresh tokens are ordinary member_sessions rows,
-- so suspending someone, resetting a password or revoking sessions also disconnects their agents.
CREATE TABLE agent_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirects TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE agent_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  redirect TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE agent_grants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  access_hash TEXT NOT NULL UNIQUE,
  refresh_hash TEXT NOT NULL UNIQUE,
  previous_hash TEXT,
  rotated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_used INTEGER
);
CREATE INDEX agent_grants_member ON agent_grants (member_id);
CREATE INDEX agent_grants_previous ON agent_grants (previous_hash);
