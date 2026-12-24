-- Chat alerts. One browser subscription can serve Mail and Chat, so each keeps its own list of devices.
CREATE TABLE chat_devices (
  endpoint TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  subscription TEXT NOT NULL
);
CREATE INDEX chat_devices_member ON chat_devices(member_id);
-- Direct messages and mentions waiting to become an email if they stay unread.
CREATE TABLE chat_notices (
  member_id TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('dm','mention')),
  due INTEGER NOT NULL,
  PRIMARY KEY (member_id, message_id)
);
CREATE INDEX chat_notices_due ON chat_notices(due);
