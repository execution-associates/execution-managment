-- Contact and deal identity is stable across the old document and the new tables.
CREATE TABLE crm_contacts (
 id TEXT PRIMARY KEY NOT NULL,
 data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data,'$.id')=id),
 email TEXT GENERATED ALWAYS AS (lower(trim(json_extract(data,'$.email')))) STORED,
 phone TEXT GENERATED ALWAYS AS (replace(replace(replace(replace(replace(replace(json_extract(data,'$.phone'),' ',''),'-',''),'(',''),')',''),'+',''),'.','')) STORED,
 name TEXT GENERATED ALWAYS AS (json_extract(data,'$.name')) STORED,
 company TEXT GENERATED ALWAYS AS (json_extract(data,'$.company')) STORED,
 updated TEXT NOT NULL
);
CREATE INDEX crm_contacts_email ON crm_contacts(email);
CREATE INDEX crm_contacts_phone ON crm_contacts(phone);
CREATE INDEX crm_contacts_name ON crm_contacts(name COLLATE NOCASE);
CREATE INDEX crm_contacts_company ON crm_contacts(company COLLATE NOCASE);
CREATE TABLE crm_deals (
 id TEXT PRIMARY KEY NOT NULL,
 data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data,'$.id')=id),
 contact_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.contactId')) STORED,
 owner_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.ownerId')) STORED,
 stage_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.stageId')) STORED,
 amount REAL GENERATED ALWAYS AS (json_extract(data,'$.value')) STORED,
 updated TEXT NOT NULL
);
CREATE INDEX crm_deals_contact ON crm_deals(contact_id);
CREATE INDEX crm_deals_stage ON crm_deals(stage_id);
CREATE INDEX crm_deals_owner_stage ON crm_deals(owner_id,stage_id);
CREATE TABLE crm_import_links (
 source TEXT NOT NULL,
 entity TEXT NOT NULL,
 external_id TEXT NOT NULL,
 record_id TEXT NOT NULL,
 PRIMARY KEY(source,entity,external_id)
);
CREATE INDEX crm_link_record ON crm_import_links(record_id,entity);
CREATE TABLE crm_import_batches (
 run TEXT NOT NULL,
 batch INTEGER NOT NULL,
 entity TEXT NOT NULL,
 digest TEXT NOT NULL,
 source TEXT NOT NULL,
 result TEXT NOT NULL,
 created TEXT NOT NULL,
 PRIMARY KEY(run,entity,batch)
);
CREATE TABLE crm_activity (
 contact_id TEXT NOT NULL,
 at TEXT NOT NULL,
 kind TEXT NOT NULL,
 text TEXT NOT NULL
);
CREATE INDEX crm_activity_contact ON crm_activity(contact_id,at DESC);
CREATE INDEX crm_site_contact ON website_submissions(contact_id,created_at DESC);
INSERT INTO crm_contacts(id,data,updated)
 SELECT json_extract(c.value,'$.id'),c.value,w.updated_at FROM workspace_state w,json_each(w.document,'$.contacts') c;
INSERT INTO crm_deals(id,data,updated)
 SELECT json_extract(d.value,'$.id'),d.value,w.updated_at FROM workspace_state w,json_each(w.document,'$.deals') d;
UPDATE workspace_state SET document=json_set(document,'$.contacts',json('[]'),'$.deals',json('[]')),revision=revision+1 WHERE id=1;
