-- Better Auth and the CRM share the same database and migration ledger. Member
-- IDs are stable across sign-in methods. Authorization stays in the workspace.
CREATE TABLE auth_user (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  emailVerified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
INSERT INTO auth_user(id,name,email,createdAt,updatedAt)
SELECT json_extract(member.value,'$.id'),json_extract(member.value,'$.name'),
  lower(trim(json_extract(member.value,'$.email'))),w.updated_at,w.updated_at
FROM workspace_state w, json_each(w.document,'$.members') member
WHERE w.id=1 AND json_extract(member.value,'$.active')=1 AND trim(json_extract(member.value,'$.email'))<>'';

CREATE TABLE auth_account (
  id TEXT PRIMARY KEY NOT NULL,
  accountId TEXT NOT NULL,
  providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  accessToken TEXT, refreshToken TEXT, idToken TEXT,
  accessTokenExpiresAt TEXT, refreshTokenExpiresAt TEXT, scope TEXT, password TEXT,
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
  UNIQUE(providerId,accountId), UNIQUE(userId,providerId)
);
CREATE TABLE auth_session (
  id TEXT PRIMARY KEY NOT NULL,
  expiresAt TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
  ipAddress TEXT, userAgent TEXT,
  userId TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  crmHash TEXT NOT NULL UNIQUE REFERENCES member_sessions(token_hash) ON DELETE CASCADE
);
CREATE INDEX auth_session_user ON auth_session(userId);
CREATE INDEX auth_session_expiry ON auth_session(expiresAt);
CREATE TABLE auth_verification (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL, value TEXT NOT NULL,
  expiresAt TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE INDEX auth_verification_identifier ON auth_verification(identifier);
