# Make the CRM fit your business

## Try a membership directory

1. Open **Contacts → Custom objects** as an administrator. Create a Membership object with a name, renewal date, status choice and a link to Contacts. Set role and field access before adding real records. Check [object permissions](collections.md) and [editing and recovery](collections-ui.md).
2. Add a few sample memberships. Show them on a board by status or a calendar by renewal date. Drag table columns to reorder them and change a status inline. Open a record to arrange its detail fields.
3. Save the layout. Personal views live in the browser. Share a custom layout with [view JSON](record-views.md). For Contacts, Pipeline and Projects, an administrator can also publish a team layout. Review filter values before sharing. Sharing a layout never grants access to records.
4. Search or filter the directory first. View calculations, including grouped totals, use the rows loaded into the view. Use [Reporting](reports.md) for broader analysis.

## Give your assistant a specific job

In **Profile → Personal MCP**, copy the server address into a compatible assistant. [Browser sign-in](mcp-oauth.md) lets you select tools within your current permissions. Administrators must explicitly grant the new [object tools](collections-mcp.md) and [playbook tools](playbook-tools.md). Reissue an existing key when expanding its grants.

> Show me the fields on Membership. Preview a bulk update for the records I select. Show me exactly what would change and wait for my approval.

For automation, try a separate job in **Workflows → Playbooks**.

> Draft a playbook for a new deal. Branch on its value and create a follow-up task for a teammate. Ask who should own the task. Run a preview with sample data and leave it inactive.

The preview uses synthetic data. Inspect the steps, recipients and destinations in the builder before activation. [Playbooks](workflows.md#playbooks) use predefined actions. [AI Studio](assistant-customization.md) also shows proposed changes and offers undo for eligible changes while the panel is open.

## Bring over existing work

- [Import from Twenty](import-sources.md) for People and Opportunities. For a self-hosted source, set `TWENTY_IMPORT_ALLOWED_ORIGINS` to the approved HTTPS origins. Use CSV mapping for other contact fields.
- [Review duplicates and bulk edits](contact-cleanup.md) in Contacts. Administrators can preview changes, resolve disagreements and undo eligible changes for up to 30 days. Check [Record history](record-audit.md) for contact and deal changes after the upgrade.
- [Sync Gmail or Outlook](mail-sync.md) from Inbox. The first pass lists up to 1,000 recent Inbox and Sent messages. Messages over 10 MiB are skipped. Stars and received read state sync both ways. For a full migration, use [mail import](mail-import.md).
- [Connect Google or Microsoft calendars](calendar-native-sync.md) from Calendar. Choose a calendar you own. Upcoming event titles and times can sync both ways. Events with guests, recurring events and all-day events are protected from writes.
- Choose English, Spanish or French for navigation, setup and parts of Contacts. Some screens still use English.
- To package a reusable checklist, follow the [module SDK guide](module-sdk.md). Modules use reviewed manifests and built-in components.

## Upgrade from v0.14

Follow [the update guide](updates.md) and back up the database and files first. Apply all ten new migrations before serving traffic with the new Worker. The VM runs migrations at startup. The sequence skips 0050.

| Migration | Adds |
| --- | --- |
| 0044_collections.sql | Custom records, fields, links and history |
| 0045_mcp_oauth.sql | Personal app authorization |
| 0046_contact_cleanup.sql | Merge and bulk change receipts |
| 0047_workflow_playbooks.sql | Playbook definitions, runs and destinations |
| 0048_calendar_native_sync.sql | Calendar connections and sync state |
| 0049_mail_sync.sql | Mailbox connections and sync state |
| 0051_modules.sql | Module settings |
| 0052_record_audit.sql | Contact and deal audit log |
| 0053_team_views.sql | Shared layouts |
| 0054_dashboard_drafts.sql | Dashboard proposals |

New connections are optional. Keep the existing `CREDENTIALS_KEY` and set `PUBLIC_URL` to the public HTTPS CRM origin. For mail and calendar sync, follow the individual guides above to configure the provider's client ID, secret and callback for each service. Test with a dedicated account before enabling team use.

Playbooks run when `AUTOMATION_SEND_ENABLED=true`. Only configure `AUTOMATION_WEBHOOK_HOSTS` for approved destinations. Existing installations with the switch enabled should review new playbooks before activating them.
