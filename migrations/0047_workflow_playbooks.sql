-- Playbooks are separate from message rules. Each run keeps the approved definition it started with.
CREATE TABLE workflow_playbooks (
  id TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'paused')),
  trigger TEXT NOT NULL,
  stage_id TEXT NOT NULL DEFAULT '',
  daily_limit INTEGER NOT NULL CHECK (daily_limit BETWEEN 1 AND 1000),
  definition TEXT NOT NULL CHECK (json_valid(definition)),
  owner_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  notice TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE INDEX workflow_playbooks_trigger ON workflow_playbooks (status, trigger);

CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  playbook_id TEXT NOT NULL REFERENCES workflow_playbooks (id) ON DELETE CASCADE,
  event_key TEXT NOT NULL,
  record_key TEXT NOT NULL,
  definition TEXT NOT NULL CHECK (json_valid(definition)),
  contact_id TEXT NOT NULL,
  deal_id TEXT NOT NULL,
  amount REAL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'attention', 'done', 'cancelled')),
  notice TEXT NOT NULL DEFAULT '',
  lease TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL,
  started_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (playbook_id, event_key)
);
CREATE INDEX workflow_runs_due ON workflow_runs (playbook_id, status, due_at);
CREATE INDEX workflow_runs_resumed ON workflow_runs (playbook_id, status, started_at);
CREATE INDEX workflow_runs_started ON workflow_runs (playbook_id, started_at);
CREATE INDEX workflow_runs_state ON workflow_runs (status, updated_at);
CREATE INDEX workflow_runs_record ON workflow_runs (playbook_id, record_key, created_at);
CREATE INDEX workflow_runs_recent ON workflow_runs (updated_at DESC);

CREATE TABLE workflow_run_steps (
  run_id TEXT NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  node_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('done', 'skipped', 'waiting', 'approved', 'sending', 'uncertain', 'failed')),
  output TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  decided_by TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, step_key)
);

-- The URL and signing secret are encrypted together. Only the host is readable.
CREATE TABLE workflow_destinations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  revision TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
