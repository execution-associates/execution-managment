-- Administrator-defined objects. Object, field and access definitions are data, never SQL.
CREATE TABLE collection_objects (
 key TEXT PRIMARY KEY NOT NULL,
 name TEXT NOT NULL,
 plural TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 icon TEXT NOT NULL DEFAULT '',
 name_label TEXT NOT NULL DEFAULT 'Name',
 access TEXT NOT NULL CHECK(json_valid(access)),
 revision INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL,
 archived_at TEXT
);
CREATE TABLE collection_fields (
 object_key TEXT NOT NULL REFERENCES collection_objects(key) ON DELETE CASCADE,
 key TEXT NOT NULL,
 name TEXT NOT NULL,
 type TEXT NOT NULL,
 help TEXT NOT NULL DEFAULT '',
 required INTEGER NOT NULL DEFAULT 0,
 config TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(config)),
 access TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(access)),
 position INTEGER NOT NULL,
 archived_at TEXT,
 PRIMARY KEY(object_key,key)
);
CREATE TABLE collection_records (
 id TEXT PRIMARY KEY NOT NULL,
 object_key TEXT NOT NULL REFERENCES collection_objects(key) ON DELETE CASCADE,
 name TEXT NOT NULL,
 owner_id TEXT,
 data TEXT NOT NULL CHECK(json_valid(data)),
 revision INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL,
 created_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 deleted_at TEXT
);
CREATE INDEX collection_records_updated ON collection_records(object_key,updated_at,id);
CREATE INDEX collection_records_owner ON collection_records(object_key,owner_id);
CREATE INDEX collection_records_name ON collection_records(object_key,name COLLATE NOCASE);
-- One target column is set per link. Foreign keys remove links to purged records, contacts and deals.
CREATE TABLE collection_links (
 id INTEGER PRIMARY KEY,
 record_id TEXT NOT NULL REFERENCES collection_records(id) ON DELETE CASCADE,
 field_key TEXT NOT NULL,
 target_record_id TEXT REFERENCES collection_records(id) ON DELETE CASCADE,
 contact_id TEXT REFERENCES crm_contacts(id) ON DELETE CASCADE,
 deal_id TEXT REFERENCES crm_deals(id) ON DELETE CASCADE,
 CHECK((target_record_id IS NOT NULL)+(contact_id IS NOT NULL)+(deal_id IS NOT NULL)=1),
 UNIQUE(record_id,field_key,target_record_id),
 UNIQUE(record_id,field_key,contact_id),
 UNIQUE(record_id,field_key,deal_id)
);
CREATE INDEX collection_links_record ON collection_links(target_record_id);
CREATE INDEX collection_links_contact ON collection_links(contact_id);
CREATE INDEX collection_links_deal ON collection_links(deal_id);
CREATE TABLE collection_history (
 record_id TEXT NOT NULL REFERENCES collection_records(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 action TEXT NOT NULL,
 at TEXT NOT NULL,
 actor TEXT NOT NULL,
 changes TEXT NOT NULL CHECK(json_valid(changes)),
 PRIMARY KEY(record_id,revision)
);
CREATE TABLE collection_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 object_key TEXT NOT NULL REFERENCES collection_objects(key) ON DELETE CASCADE,
 at TEXT NOT NULL,
 actor TEXT NOT NULL,
 action TEXT NOT NULL,
 subject TEXT,
 changes TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(changes))
);
CREATE INDEX collection_audit_object ON collection_audit(object_key,id);
-- A row exists only inside one atomic batch. Later statements in the batch require it.
CREATE TABLE collection_writes (id TEXT PRIMARY KEY NOT NULL);
