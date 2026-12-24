-- Team chat. Off until an administrator turns it on. Messages never enter the workspace document.
CREATE TABLE chat_settings (
  id INTEGER PRIMARY KEY CHECK (id=1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1))
);
INSERT INTO chat_settings(id) VALUES(1);

-- unique_key keeps public names, direct message groups and record discussions unique. Private names have none,
-- so choosing a name never reveals that a private channel already uses it.
CREATE TABLE chat_conversations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('channel','private','dm','record')),
  name TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  everyone INTEGER NOT NULL DEFAULT 0 CHECK (everyone IN (0,1)),
  unique_key TEXT UNIQUE,
  record_kind TEXT,
  record_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE TABLE chat_members (
  conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  read_seq INTEGER NOT NULL DEFAULT 0,
  notify TEXT NOT NULL DEFAULT 'default' CHECK (notify IN ('default','all','mentions','none')),
  PRIMARY KEY (conversation_id, member_id)
);
CREATE INDEX chat_members_person ON chat_members(member_id, conversation_id);

-- parent_id is set on thread replies. in_channel is 0 for replies that stay in their thread.
CREATE TABLE chat_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  write_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  parent_id TEXT,
  in_channel INTEGER NOT NULL DEFAULT 1 CHECK (in_channel IN (0,1)),
  author_kind TEXT NOT NULL DEFAULT 'member' CHECK (author_kind IN ('member','bot')),
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  via_ai INTEGER NOT NULL DEFAULT 0 CHECK (via_ai IN (0,1)),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX chat_messages_channel ON chat_messages(conversation_id, in_channel, seq);
CREATE INDEX chat_messages_thread ON chat_messages(parent_id, seq) WHERE parent_id IS NOT NULL;

CREATE TABLE chat_threads (
  root_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  following INTEGER NOT NULL DEFAULT 1 CHECK (following IN (0,1)),
  read_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (root_id, member_id)
);
CREATE INDEX chat_threads_person ON chat_threads(member_id, following);

-- member_id '*' addresses everyone in the conversation.
CREATE TABLE chat_mentions (
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (message_id, member_id)
);
CREATE INDEX chat_mentions_unread ON chat_mentions(conversation_id, member_id, seq);
CREATE TABLE chat_reactions (
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, member_id, emoji)
);
-- A row without a message is an upload that has not been sent. Sending it creates the workspace_files row.
CREATE TABLE chat_files (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES chat_messages(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_files_message ON chat_files(message_id, position);
CREATE INDEX chat_files_unsent ON chat_files(owner_id, created_at) WHERE message_id IS NULL;
-- Numbered list of changed messages. A returning browser asks for everything after its last number.
CREATE TABLE chat_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX chat_changes_age ON chat_changes(at);
