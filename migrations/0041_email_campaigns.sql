CREATE TABLE email_campaigns (
 id TEXT PRIMARY KEY NOT NULL,
 owner_id TEXT NOT NULL,
 owner_email TEXT NOT NULL,
 revision TEXT NOT NULL,
 notice TEXT NOT NULL DEFAULT '',
 config TEXT NOT NULL CHECK(json_valid(config)),
 status TEXT NOT NULL CHECK(status IN ('draft','active','paused','cancelled','complete')),
 updated INTEGER NOT NULL
);
CREATE INDEX email_campaigns_status ON email_campaigns(status,updated);
CREATE TABLE campaign_recipients (
 campaign_id TEXT NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
 contact_id TEXT NOT NULL,
 address TEXT,
 step INTEGER NOT NULL DEFAULT 0,
 due INTEGER NOT NULL,
 claimed INTEGER,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','skipped','failed','uncertain')),
 PRIMARY KEY(campaign_id,contact_id),
 UNIQUE(campaign_id,address)
);
CREATE INDEX campaign_due ON campaign_recipients(campaign_id,status,due);
CREATE INDEX campaign_claimed ON campaign_recipients(claimed) WHERE status='sending';
