CREATE TABLE IF NOT EXISTS crm_contact_lists (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  created_by TEXT NOT NULL,
  criteria TEXT CHECK (criteria IS NULL OR json_valid(criteria))
);
CREATE TABLE IF NOT EXISTS crm_contact_list_members (
  list_id TEXT NOT NULL REFERENCES crm_contact_lists(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES crm_contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (list_id, contact_id)
);
CREATE INDEX IF NOT EXISTS crm_contact_members_contact ON crm_contact_list_members(contact_id);
