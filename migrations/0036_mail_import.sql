-- Keep receipts when mail is purged so a resumed migration cannot resurrect it.
CREATE TABLE mail_imports (
 member_id TEXT NOT NULL,
 source_hash TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 attempt TEXT NOT NULL,
 message_id TEXT NOT NULL UNIQUE,
 PRIMARY KEY(member_id,source_hash)
);
CREATE INDEX mailbox_import_thread ON mailbox(member_id,json_extract(message,'$.threadRoot'));
CREATE INDEX mailbox_import_date ON mailbox(member_id,folder,
 coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(message, '$.createdAt')), '1970-01-01T00:00:00.000Z') || printf('m%020d',position));
CREATE TABLE mail_import_labels (
 member_id TEXT NOT NULL,
 label TEXT NOT NULL,
 message_id TEXT NOT NULL REFERENCES mailbox(id) ON DELETE CASCADE,
 PRIMARY KEY(member_id,label,message_id)
);
CREATE INDEX mail_label_message ON mail_import_labels(message_id);
CREATE INDEX files_quota_size ON workspace_files(owner_id,size);
