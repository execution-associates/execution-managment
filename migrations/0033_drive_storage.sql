-- Null denotes non-Drive objects such as mail originals and receipts.
ALTER TABLE workspace_files ADD COLUMN drive_shared INTEGER CHECK (drive_shared IN (0,1));
WITH visible AS (
 SELECT json_extract(f.value,'$.id') AS id,json_extract(f.value,'$.shared') AS shared
 FROM workspace_state w,json_each(w.document,'$.files') f WHERE w.id=1
)
UPDATE workspace_files SET drive_shared=visible.shared FROM visible WHERE workspace_files.id=visible.id;
UPDATE workspace_state SET document=json_set(document,'$.files',json('[]')) WHERE id=1;
CREATE INDEX drive_recent ON workspace_files(created_at DESC,id DESC) WHERE drive_shared IS NOT NULL;
CREATE INDEX drive_owner ON workspace_files(owner_id,drive_shared);

-- The receipt outlives Trash. A replay never resurrects a discarded file.
CREATE TABLE file_sources (
 blob_id TEXT PRIMARY KEY, object_key TEXT NOT NULL UNIQUE, etag TEXT NOT NULL,
 registration TEXT NOT NULL
);

CREATE TABLE file_uploads (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, upload_id TEXT NOT NULL,
 name TEXT NOT NULL, media_type TEXT NOT NULL, size INTEGER NOT NULL, shared INTEGER NOT NULL,
 next_part INTEGER NOT NULL DEFAULT 1, part_size INTEGER NOT NULL,
 expires INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0, nonce TEXT,
 state TEXT NOT NULL DEFAULT 'open'
);
CREATE INDEX file_uploads_expiry ON file_uploads(expires);
CREATE INDEX file_uploads_owner ON file_uploads(owner_id,state);
CREATE TABLE file_parts (
 id TEXT NOT NULL REFERENCES file_uploads(id) ON DELETE CASCADE,
 part INTEGER NOT NULL, etag TEXT NOT NULL, PRIMARY KEY(id,part)
);
