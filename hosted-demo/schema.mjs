import bundleEdits from '../migrations/0059_bundle_edits.sql'
import personalAI from '../migrations/0060_ai_connections.sql'
import studioAgenda from '../migrations/0057_studio_agenda.sql'
import studioReviews from '../migrations/0058_studio_reviews.sql'
import m0 from '../migrations/0001_core.sql'
import m1 from '../migrations/0002_automation.sql'
import m2 from '../migrations/0003_providers.sql'
import m3 from '../migrations/0004_mail.sql'
import m4 from '../migrations/0005_mailbox.sql'
import m5 from '../migrations/0006_workflow_chat.sql'
import m6 from '../migrations/0007_social_publishing.sql'
import m7 from '../migrations/0008_studio.sql'
import m8 from '../migrations/0009_social_deadline.sql'
import m9 from '../migrations/0011_website.sql'
import m10 from '../migrations/0012_landing_pages.sql'
import m11 from '../migrations/0013_diagnostics.sql'
import m12 from '../migrations/0014_support.sql'
import m13 from '../migrations/0015_studio_clients.sql'
import m14 from '../migrations/0016_social_media.sql'
import m15 from '../migrations/0017_support_practice.sql'
import m16 from '../migrations/0018_workflow_deal_recheck.sql'
import m17 from '../migrations/0019_voice.sql'
import m18 from '../migrations/0020_drive.sql'
import m19 from '../migrations/0021_file_versions.sql'
import m20 from '../migrations/0022_crm_records.sql'
import m21 from '../migrations/0023_drive_history.sql'
import m22 from '../migrations/0024_workflow_conditions.sql'
import m23 from '../migrations/0025_mail.sql'
import m24 from '../migrations/0026_report_feeds.sql'
import m25 from '../migrations/0027_stage_timing.sql'
import m26 from '../migrations/0028_member_mcp.sql'
import m27 from '../migrations/0029_finance.sql'
import m28 from '../migrations/0030_ledger.sql'
import m29 from '../migrations/0031_invoices.sql'
import m30 from '../migrations/0032_spending.sql'
import m31 from '../migrations/0033_drive_storage.sql'
import m34 from '../migrations/0038_site_releases.sql'
import m35 from '../migrations/0039_zoom.sql'
import m36 from '../migrations/0040_contact_lists.sql'
import m37 from '../migrations/0041_email_campaigns.sql'
import m38 from '../migrations/0042_invite_delivery.sql'
import m39 from '../migrations/0043_file_shares.sql'
import m40 from '../migrations/0044_collections.sql'
import m41 from '../migrations/0045_mcp_oauth.sql'
import m42 from '../migrations/0046_contact_cleanup.sql'
import m43 from '../migrations/0047_workflow_playbooks.sql'
import m44 from '../migrations/0048_calendar_native_sync.sql'
import m45 from '../migrations/0049_mail_sync.sql'
import m46 from '../migrations/0051_modules.sql'
import m47 from '../migrations/0052_record_audit.sql'
import m48 from '../migrations/0053_team_views.sql'
import m49 from '../migrations/0054_dashboard_drafts.sql'
import m33 from '../migrations/0036_mail_import.sql'
import m32 from '../migrations/0035_mail_tools.sql'
export default [
  m0,
  m1,
  m2,
  m3,
  m4,
  m5,
  m6,
  m7,
  m8,
  m9,
  m10,
  m11,
  m12,
  m13,
  m14,
  m15,
  m16,
  m17,
  m18,
  m19,
  m20,
  m21,
  m22,
  m23,
  m24,
  m25,
  m26,
  m27,
  m28,
  m29,
  m30,
  m31,
  m32,
  m33,
  m34,
  m35,
  m36,
  m37,
  m38,
  m39,
  m40,
  m41,
  m42,
  m43,
  m44,
  m45,
  m46,
  m47,
  m48,
  m49,
]
// Keep the legacy numeric cursor stable while the earlier Files migrations
// roll out independently. Studio runs after all available core migrations.
export const studioSchema = [studioAgenda, studioReviews, bundleEdits, personalAI]
