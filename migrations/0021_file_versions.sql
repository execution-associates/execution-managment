-- An unchanged file still uses its original file ID as its storage key.
ALTER TABLE workspace_files ADD COLUMN blob_id TEXT;
CREATE UNIQUE INDEX workspace_live_blobs ON workspace_files(coalesce(blob_id,id));

-- Reserve attachments at send claim time, including the window before the Sent copy exists.
ALTER TABLE inbox_mail_deliveries ADD COLUMN file_ids TEXT CHECK(file_ids IS NULL OR json_valid(file_ids));
CREATE INDEX inbox_attachment_claims ON inbox_mail_deliveries(status)
  WHERE file_ids IS NOT NULL AND status <> 'failed';
