CREATE TABLE mail_devices (
 endpoint TEXT PRIMARY KEY, member_id TEXT NOT NULL, session_hash TEXT NOT NULL, subscription TEXT NOT NULL
);
CREATE INDEX mail_devices_owner ON mail_devices(member_id);
CREATE TABLE mail_routes (id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL, version TEXT NOT NULL);
ALTER TABLE mailbox ADD COLUMN folder TEXT NOT NULL DEFAULT 'inbox';
CREATE INDEX mailbox_folder ON mailbox(member_id,folder,sent,is_read);
CREATE TABLE mail_drafts(id TEXT PRIMARY KEY, member_id TEXT NOT NULL, draft TEXT NOT NULL, updated TEXT NOT NULL);
CREATE INDEX mail_draft_owner ON mail_drafts(member_id,updated);
CREATE TABLE recovery_addresses(member_id TEXT PRIMARY KEY, work TEXT NOT NULL, personal TEXT NOT NULL UNIQUE);
CREATE TABLE recovery_grants(
 member_id TEXT NOT NULL, kind TEXT NOT NULL, work TEXT NOT NULL, verifier TEXT NOT NULL, salt TEXT NOT NULL,
 expires INTEGER NOT NULL, credential TEXT NOT NULL, claim TEXT, PRIMARY KEY(member_id,kind)
);
CREATE INDEX recovery_token ON recovery_grants(verifier);
