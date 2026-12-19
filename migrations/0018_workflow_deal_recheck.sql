-- Delayed deal workflows recheck the deal at delivery time. Rows queued before
-- this migration keep NULL here. The worker then derives the deal from the
-- event ID and rechecks what it can.
ALTER TABLE automation_outbox ADD COLUMN deal_id TEXT;
ALTER TABLE automation_outbox ADD COLUMN stage_id TEXT;

CREATE INDEX automation_outbox_rule ON automation_outbox (rule_id, created_at);
