-- No history until an administrator explicitly starts tracking.
CREATE TABLE crm_timing_settings (
 id INTEGER PRIMARY KEY CHECK(id=1),
 started_at INTEGER NOT NULL
);
CREATE TABLE crm_stage_visits (
 id INTEGER PRIMARY KEY,
 deal_id TEXT NOT NULL,
 stage_id TEXT NOT NULL,
 entered_at INTEGER NOT NULL,
 exited_at INTEGER
);
CREATE UNIQUE INDEX crm_one_open_visit ON crm_stage_visits(deal_id) WHERE exited_at IS NULL;
CREATE INDEX crm_visit_deal ON crm_stage_visits(deal_id);
CREATE INDEX crm_visit_exit ON crm_stage_visits(exited_at,stage_id);
