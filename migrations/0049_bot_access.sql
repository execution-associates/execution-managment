-- A bot works with the current access of the person in charge of it, checked on every call.
-- "off" lists the tool groups switched off for it. Its own mail is stored under its bot ID.
ALTER TABLE chat_bots ADD COLUMN address TEXT;
ALTER TABLE chat_bots ADD COLUMN off TEXT NOT NULL DEFAULT '[]';
CREATE UNIQUE INDEX chat_bots_address ON chat_bots(address);
-- The newest version is the one in use.
CREATE TABLE chat_bot_instructions (
  bot_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  saved_by TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, version)
);
CREATE TABLE chat_bot_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  tool TEXT NOT NULL,
  detail TEXT NOT NULL,
  ok INTEGER NOT NULL
);
CREATE INDEX chat_bot_calls_recent ON chat_bot_calls(bot_id, id);
