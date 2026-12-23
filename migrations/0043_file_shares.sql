CREATE TABLE file_shares (
  file_id TEXT NOT NULL REFERENCES workspace_files(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  version TEXT NOT NULL,
  PRIMARY KEY(file_id, member_id)
);
CREATE INDEX files_for_member ON file_shares(member_id,file_id);
