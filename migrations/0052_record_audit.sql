CREATE TABLE record_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  entity TEXT NOT NULL CHECK (entity IN ('contacts', 'deals')),
  record_id TEXT NOT NULL,
  actor_id TEXT,
  agent TEXT CHECK (agent IN ('key','oauth','shared','playbook')),
  action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'deleted')),
  fields TEXT NOT NULL CHECK (json_valid(fields))
);
CREATE INDEX record_audit_at ON record_audit(at);
CREATE INDEX record_audit_entity ON record_audit(entity, id DESC);
CREATE INDEX record_audit_record ON record_audit(record_id, id DESC);
CREATE INDEX record_audit_actor ON record_audit(actor_id, id DESC);
