ALTER TABLE automation_outbox ADD COLUMN condition_fingerprint TEXT;
ALTER TABLE automation_outbox ADD COLUMN reply_mode TEXT;
ALTER TABLE automation_outbox ADD COLUMN reply_member_id TEXT;
ALTER TABLE automation_outbox ADD COLUMN reply_after INTEGER;
ALTER TABLE automation_outbox ADD COLUMN reply_received INTEGER;
CREATE INDEX workflow_inbox_waits ON automation_outbox(reply_member_id, channel, recipient, status)
  WHERE reply_member_id IS NOT NULL AND reply_received IS NULL;
