CREATE TABLE IF NOT EXISTS personal_module_installations (
  member_id TEXT NOT NULL,
  member_email TEXT NOT NULL,
  module_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  permissions TEXT NOT NULL,
  checked TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (member_id, member_email, module_id)
);
