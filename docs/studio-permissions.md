# Internal AI Studio permissions and rollout

## Upgrade

Apply 0057_studio_agenda.sql and 0058_studio_reviews.sql before rolling out the Worker, web assets and scheduled handler. VM startup applies migrations automatically. Keep existing provider configuration. Test with fictional members, data and a captured mail transport. Rolling back the code stops the new dispatcher. Check scheduled jobs before disabling or restoring it to avoid late sends. Retain the tables for receipt history.

## Team settings

Admins retain administration rights. For each other user or custom role, open Team, grant the appropriate CRM sections and then choose AI access & actions. Enabling API chat alone permits questions. Existing members who relied on implicit AI rights from Contacts or Inbox need explicit list, draft, campaign and appearance grants. Paired CLI access and personal MCP grants remain separate. Manual access to a CRM module is independent of Studio permissions.

- Use API chat enables provider questions. For live CRM lookups, choose Refuseless in AI Studio, enter an API key and a model ID that supports function calls, or configure the server secrets `REFUSELESS_API_KEY` and `REFUSELESS_MODEL`. Other gateways and paired clients can still propose supported drafts without these lookup tools. Users can turn off permitted record lookups in chat. Changing that switch clears the current chat. Authorized query results may be sent to the configured model. Do not attach sensitive screenshots or paste secrets.
- Read grants are separate for projects and tasks, sales pipeline, calendar, contacts and list names, mailbox summaries, individual message excerpts, files, payments, social and workflow status. File search returns metadata only for owned files, team-shared files and individual grants. Unshared files belonging to others stay private even for administrators. Sharing links, file contents and permissions cannot be changed through this lookup.
- Grant read access and the matching write action to review changes to personal tasks, personal calendar events, deal stages or unscheduled social drafts. Team access still requires its own explicit onboarding or offboarding grant. AI invitations create ordinary members with Overview and Calendar only. Only admins can edit websites. Personal appearance is browser-local.
- Other permissions cover list creation, draft email, campaigns, workflow drafts, activating eligible drafts and sending a personal agenda. Campaigns require the existing manager or admin access. Scheduling is separate from draft approval and retains consent checks.
- Saved record proposals are checked against the signed-in session, source, workspace revision, exact content and 15-minute review window. A newer chat request replaces the previous review even when model replies arrive out of order. A follow-up can revise a pending task or campaign. Always check its target, dates and contents again before confirming. If a proposal expires, request another. Personal appearance, website previews and existing admin workspace edits keep their own review paths.

## Personal agenda

Ask for an agenda email or select Personal agenda email. Choose the agenda date, delivery date and time and time zone separately. Verify the recipient and preview, then select Schedule email. This requires Inbox, Calendar, Projects and the associated agenda and read grants. It sends once to the signed-in address. The scheduler refreshes owned CRM events and unfinished tasks assigned to that user and due by the agenda date. It does not fetch external busy times. Cancel before dispatch. Check the receipt for acceptance, failure or uncertainty. An uncertain provider result is not retried automatically.

## Limits

A lookup returns a bounded page. Filter a large result before relying on it. Calendar conflict checks use local CRM events. No joint availability check, automatic video provisioning, payment refunds, attachment reading, scheduled social publishing or bulk approval bypass. Free-form language checks do not establish execution. Rely on the actual review, save and schedule receipts. Only the app's final approval controls should be treated as confirmation.
