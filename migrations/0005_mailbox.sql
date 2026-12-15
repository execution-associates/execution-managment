CREATE TABLE mailbox (
  position INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  member_id TEXT NOT NULL,
  sent INTEGER NOT NULL,
  is_read INTEGER NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX mailbox_recent ON mailbox(member_id,sent,position);
CREATE INDEX mailbox_unread ON mailbox(member_id,sent,is_read,position);
INSERT INTO mailbox (id,member_id,sent,is_read,message)
SELECT json_extract(value,'$.id'),json_extract(value,'$.memberId'),
  coalesce(json_extract(value,'$.direction')='sent',0),json_extract(value,'$.read'),value
FROM workspace_state, json_each(document,'$.messages');
UPDATE workspace_state SET document=json_set(document,'$.messages',json_array()),revision=revision+1;
