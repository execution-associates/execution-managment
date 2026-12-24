-- Reviewed contact merges and bulk edits. Before and after values are kept only for the undo window.
CREATE TABLE crm_cleanup_ops (
 id TEXT PRIMARY KEY NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('merge','bulk')),
 status TEXT NOT NULL CHECK(status IN ('ready','applied','undone')),
 actor_id TEXT NOT NULL,
 actor TEXT NOT NULL,
 created INTEGER NOT NULL,
 applied INTEGER,
 undone INTEGER,
 undone_by TEXT,
 plan TEXT NOT NULL CHECK(json_valid(plan)),
 summary TEXT NOT NULL CHECK(json_valid(summary))
);
CREATE INDEX crm_cleanup_recent ON crm_cleanup_ops(status,created);
-- Merges keep whole records. Bulk edits keep only the edited fields.
CREATE TABLE crm_cleanup_items (
 op_id TEXT NOT NULL REFERENCES crm_cleanup_ops(id) ON DELETE CASCADE,
 contact_id TEXT NOT NULL,
 before TEXT NOT NULL,
 after TEXT,
 restored INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(op_id,contact_id)
) WITHOUT ROWID;
-- Each reference a merge moved, with the contact that held it before.
CREATE TABLE crm_cleanup_refs (
 op_id TEXT NOT NULL REFERENCES crm_cleanup_ops(id) ON DELETE CASCADE,
 kind TEXT NOT NULL,
 ref TEXT NOT NULL,
 contact_id TEXT NOT NULL,
 n INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(op_id,kind,ref,contact_id)
) WITHOUT ROWID;
-- Groups an administrator reviewed and kept. A changed group is shown again.
CREATE TABLE crm_cleanup_kept (
 kind TEXT NOT NULL,
 match_key TEXT NOT NULL,
 signature TEXT NOT NULL,
 PRIMARY KEY(kind,match_key)
);
