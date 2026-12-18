ALTER TABLE social_publish_attempts ADD COLUMN started_at INTEGER;
UPDATE social_publish_attempts SET started_at = updated_at WHERE status = 'sending';
