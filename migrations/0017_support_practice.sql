-- Local CLI practice is isolated from customer conversations and delivery.
CREATE TABLE support_practice (
  session_hash TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  messages TEXT,
  claim TEXT UNIQUE,
  reply TEXT,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL
);
