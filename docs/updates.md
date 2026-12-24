# Updating an existing CRM

## v0.16.0 Team chat

Back up first. Apply `0045_team_chat.sql`, `0047_chat_alerts.sql`, `0048_chat_bots.sql` and `0049_bot_access.sql` on D1 before publishing the Worker. VM startup applies them automatically. They only add tables and columns for Chat. [Chat](chat.md) stays off until an administrator turns it on in **Create → Module marketplace**.

**Cloudflare needs one configuration change for live messages.** The automatic updater pauses because `wrangler.jsonc` changed. Keep your own IDs, routes and secrets, and add these top-level entries. If your file already has either key, add to its list.

```json
"durable_objects": { "bindings": [{ "name": "CHAT_HUB", "class_name": "ChatHub" }] },
"migrations": [{ "tag": "chat-hub", "new_sqlite_classes": ["ChatHub"] }]
```

Behind a proxy other than Caddy, allow WebSocket upgrades on `/api/chat/live`. Without either change Chat checks for messages on a timer.

**Sign-in change for everyone.** Using the CRM now keeps you signed in for up to 30 days after signing in. Seven days without use still signs you out. Suspending someone or signing them out in Team still takes effect at once.

**Bots work with their person's access.** A [bot](chat.md#bots) can use the email, files and records of the person in charge of it. Only that person can create its key.

No existing AI key gains chat access. Granting the new Chat tools in a custom role saves names that older versions reject, so remove them from custom roles before rolling back.

To roll back, deploy the older version and keep the database migrations. Older versions ignore Chat.

**On Cloudflare, adding those entries ends one-click rollback.** `wrangler rollback` and the dashboard cannot return to a version from before a Durable Object was added. To keep that option at first, publish this version without the two entries. Chat then checks for messages on a timer. Add them in a separate `wrangler deploy` once you are happy with the release.

After adding them, go back by deploying the older code with no `CHAT_HUB` binding and this `migrations` list. The object holds only open connections, so no messages are lost.

```json
"migrations": [
  { "tag": "chat-hub", "new_sqlite_classes": ["ChatHub"] },
  { "tag": "chat-hub-removed", "deleted_classes": ["ChatHub"] }
]
```

To return to Chat later, keep both entries, append `{ "tag": "chat-hub-2", "new_sqlite_classes": ["ChatHub"] }` and restore the binding.

## v0.15.0 Signatures

Back up the database and files. Apply `0044_signatures.sql` after `0043_file_shares.sql` on D1 before publishing. The VM applies it on startup. Deploy the server and web files together: the server reads its document fonts from the web files. Nothing is sent by the upgrade.

[Signatures](signatures.md) adds **Request signatures** to PDF and Word files. Sending needs an HTTPS `PUBLIC_URL`, Cloudflare Email, and Files plus Inbox access. On a VM behind a proxy, set `WEBSITE_PROXY_ADDRESS` so the record holds each signer’s own IP address.

Before rolling back, let open requests finish or cancel them. An older server does not answer signing links, and its cleanup and Files pages do not protect signed documents. Keep the migration and restore the newer version to reach the records again.

## v0.14.0 Project health and blockers

Update the server and web app together. No new migration or credentials are needed after v0.13.1. Existing tasks and milestones keep their dates and completion state. [Projects](projects.md) calculates schedule health immediately. Personal MCP clients can request health with project and task read access.

Back up before upgrading. New prerequisites and blockers are optional task fields in the workspace document. Older servers can reject these fields. If rolling back after using them, export the current state and remove the new fields with the newer version before switching back, or restore a verified compatible backup and reconcile subsequent changes.

## v0.13.1 Private GitHub setup

No migration or new credentials required. Administrators can search **GitHub** or open **Settings → General → Software updates → Keep your CRM code on GitHub**. Copy the prompt for your desktop agent to [adopt an existing installation](github.md#already-installed). Your running site and data stay in place. Use check-only updates and review releases in a branch when using your company’s repository.

## v0.13.0 Team invitations and individual file sharing

Back up the database and deploy the server and web app together. Apply `0042_invite_delivery.sql` and `0043_file_shares.sql` after `0041_email_campaigns.sql` on Cloudflare. The VM applies them on startup. Neither migration sends invitations or changes file visibility.

**Team** now sends [transactional invitations](mail-setup.md#team-invitations) on add, send and resend. Check your HTTPS `PUBLIC_URL` and Cloudflare Email configuration. API clients that need to create a private link without sending must explicitly pass `manual: true`. An accepted email returns no token.

File owners can [share an individual file](files.md#share-with-people) with selected teammates. Keep both migrations during rollback. Older versions ignore individual shares, so review grants before re-enabling a newer version after a rollback.

## v0.12.0 Email campaigns

Back up the database and deploy the web app and server together. Apply `0041_email_campaigns.sql` after `0040_contact_lists.sql` on D1. The VM applies it on restart. No lists are changed and the upgrade launches no campaigns. Existing workflows keep their settings.

Open **Contacts → Filter by list → Start campaign**, or **Email campaigns** in Inbox or Workflows. Review [campaign permissions, sending limits and unsubscribe settings](workflows.md#email-campaigns) before enabling delivery. Pause active campaigns before rolling back. An older server cannot process the queue and overdue emails could resume after a later upgrade.

## v0.11.0 Contact uploads and guided transfers

Deploy the web assets and server together. No new migrations or secrets are required after v0.10.0. Resume existing transfers through **Contacts → Import from CRM**. Use **Upload CSV** for a separate spreadsheet import. [See the guide](import.md) for label placement, sample checks and MCP field mapping.

Adding tools to an active personal MCP key, including by restoring broader role defaults, now disconnects the old key. Create a replacement from Profile → Personal MCP. Removing some tools takes effect immediately.

## v0.10.0 Roles and automatic personal MCP access

Back up the workspace before upgrading. Update the server and web assets together. No additional migrations, settings or credentials are needed after v0.9.0. Custom roles are stored in the workspace. Use the pre-upgrade backup if rolling back after roles are saved.

**Access change** — accounts without a saved MCP selection can now create their own key with [role defaults](personal-mcp.md#role-defaults). Members get read tools in assigned modules, managers also get module writes, and administrators get all personal tools. Review Inbox access and workflow triggers before rollout. The upgrade creates no keys. Existing individual selections, including empty selections, stay in place. Use Team → MCP access → Follow role to remove an override. Shared service tokens and AI studio connections remain separate.

## v0.9.0 Personal AI connections, Contacts lists and calendar sync

Back up your workspace. Apply all pending D1 migrations through `0040_contact_lists.sql` before publishing on Cloudflare. The VM applies pending migrations automatically at startup. Install the locked dependencies and deploy the server and web assets together. The migration adds the shared contact list tables and membership index if missing. It does not replace existing lists.

Members can check their [Personal MCP](personal-mcp.md) key and copy connection instructions from Profile. [AI studio chat](studio.md#live-chat-after-sign-in) uses a separate code. Grants do not change on upgrade. [Contact filters and lists](contact-lists.md) are available to Contacts users. [Calendar sync](calendar-sync.md) is included for Calendar users. Keep the existing `CREDENTIALS_KEY` and `PUBLIC_URL`. Only set `CALENDAR_FEED_ORIGINS` for additional trusted public calendar origins. No subscriptions or feed links are created automatically.

## v0.8.2 Inbox reader

No new migrations or settings since v0.8.1. Publish the new client assets with the application. [Inbox](inbox.md) opens messages in a separate reader, marks the selected message read and loads the original automatically. Earlier messages and quoted replies remain available. On a phone, open **Mail folders** for additional folders and settings. Existing mail, signatures, drafts and routing are unchanged. Reply in the conversation, compose in the reader, and set a signature from either editor.

## v0.8.1 Optional Zoom meetings

Back up first. Apply `0039_zoom.sql` on D1 before publishing the new Worker. VM startup applies it automatically. Calendar stays usable without a Zoom account. For the optional connection, follow the [Zoom setup guide](zoom.md) to configure a user-managed app, then have each host connect in Calendar. Existing events stay unchanged.

## v0.8.0 Website releases

Back up first. Apply `0038_site_releases.sql` after `0036_mail_import.sql` on D1. There is no core migration numbered 0037. VM startup runs the migration automatically. Keep the dedicated website and optional preview on separate HTTPS origins from the CRM. Merge `assets.run_worker_first: true` carefully on Workers, preserving deployment-specific IDs, secrets and routes. A changed Wrangler file may pause automatic upgrades. The [website release guide](website-releases.md) covers enabling, publishing, cost considerations and rollback. Existing sites stay on their current content until an operator enables bundles and activates a release.

## v0.7.1 Historical mailbox import

Back up first. Apply `0036_mail_import.sql` on D1 before publishing the Worker and UI. VM startup migrates automatically. Follow the [mailbox transfer guide](mail-import.md) for the per-member export, dry run, quota check, resumable apply and verification. No additional service credentials are needed.

## v0.7.0 Mail app, routing and recovery

From v0.6.0 apply `0035_mail_tools.sql` before updating the Worker. VM startup applies it automatically. Existing accounts continue to work. Follow the [mail rollout guide](mail-setup.md) for activation, private recovery addresses, notifications and historical imports.

## v0.6.0 resumable Files and storage adoption

Back up the database and storage together. Pause writes during rollout. Apply migration 0033 before starting the new Worker. VM startup applies the migration. It transfers Drive visibility from the workspace document to indexed file rows and leaves mail originals and finance receipts outside Drive. Rolling back to an older server also requires restoring a matching database backup. Check owner and team counts through the paginated Files API, download a private file and verify the scheduler. Existing installations need no adoption step.

To register existing objects in a different system's namespace, follow the [adoption guide](file-adoption.md). Registration is disabled by default. No public share links are created.

## v0.5.1 social publishing

No new migrations since 0.5.0. In **Social calendar**, open **Connect accounts** or **Manage accounts** for pricing and a guided comparison. AdaptlyPost, RobinReach and Zernio can now show X accounts and Google Business Profile locations. Check which accounts are in scope for your API keys before granting Social access. Review X fees and the selected location before scheduling. Existing drafts and connections are unchanged. See [publishing options](social.md).

## v0.5.0 optional Finance

Back up the database and stored files. Apply migrations 0029–0032 before deploying the Worker. VM startup applies the migrations. [Finance](finance.md) stays off until a workspace admin enables it. No historical activity is posted. Review permissions, opening balances and reports before using it for live bookkeeping.

## v0.4.7 connection choices

No migration is needed from v0.4.6. [Compare the connection options](direct-connections.md) for TikTok, direct social publishing and sending from Gmail. Existing connections stay in place. Check scheduled destinations before changing tokens. Grant the optional `integration_setup` tool to members who want setup guidance from their AI.

## v0.4.6 personal AI permissions

Apply migration `0028_member_mcp.sql` before deploying the Worker. VM startup applies it automatically. Existing shared integrations keep working. Start each person with the tools you select in **Team → MCP access**, then connect them through **Profile → Personal MCP**. Disable the shared token once its users have switched. See [personal MCP access](personal-mcp.md).

## Upgrade with your agent

For v0.1.0 and older checkouts, open the [upgrade prompt](https://execution.associates/crm/#update) in the setup guide, or copy the text below to Claude Code or Codex in the existing checkout. Use a deployment operator who can access the host. Older versions lack the update script.

> Update my existing Execution Managment CRM to the newest stable release at https://github.com/execution-associates/execution-managment/releases/latest. Preserve my private GitHub origin if present. Verify the official upstream and review changes on a private branch. Ask before pushing. Identify my current version, deployment target (Cloudflare or VM), and any custom changes. Keep my existing domain, database, files, secrets, integrations and branding. Never display secrets or ask for them in chat. Verify a restorable backup and show me a rollback plan. Review the release notes and migrations, merge safely in a separate branch, and test before deploying. Ask before changing production. After approval, upgrade the existing deployment, verify /api/health, sign-in, existing data, Connect AI and Files, and tell me the installed version. Help me connect my preferred AI privately and test chat with a harmless question. If you lack access, tell me exactly what is missing.

## Check a release and compare record counts

From v0.4.1 an admin can search for **upgrade** or open **Settings → General → Software updates**. Opening the panel reads the running server version, host type and ten workspace counts. **Check for updates** asks GitHub for the latest public stable tag of the official repository. GitHub sees a standard request from the deployment server. No workspace records, incoming cookies, credentials or installed version go with it. A failed lookup leaves the latest version unverified. Demo workspaces cannot run the check.

Use **Copy upgrade prompt for Claude or Codex** with an agent that has access to the deployment. It includes the version and host when available, and omits the counts. The check compares version numbers only. For customized builds review the Git diff and release notes before deploying. The panel cannot apply changes or verify your backup.

Before the upgrade, pause writers, take a restorable backup and choose **Download counts**. Keep that JSON file with the matching backup. After deploying, use **Compare a saved counts file** on the same installation. The comparison runs locally in your browser. The file has no workspace identifier. It records totals for contacts, deals, pipelines, stages, projects, tasks, members, file entries, workflows and payments, plus the version and timestamp. Compare the differences with expected writes and sample a few older records and private files. Matching counts cannot prove the contents survived intact. If the old version predates this panel, record totals manually before the upgrade.

## Upgrading to v0.4.5

No schema changes from v0.4.x. Non-admin AI permissions start off. See [AI access by teammate](studio.md#limit-ai-actions-by-teammate). Update both the app and server together. After granting permissions or saving delegated email rules, older versions cannot read the new workspace fields. Use your pre-upgrade backup for a rollback.

## Upgrading to v0.4.4

New installations use a [generated password](first-sign-in.md) that stays valid until the owner changes it. Existing accounts keep their passwords. Files created with v0.4.3 retain the original time limit for first use. If an unused v0.4.3 file expired, ask your desktop agent to replace it with your permission on the upgraded, unclaimed installation. Never replace an existing login this way. There is no new database migration from v0.4.x.

## Upgrading to v0.4.3

Existing users keep their usual login. Leave the temporary first sign-in setting unset on an existing installation. [Desktop-assisted first sign-in](first-sign-in.md) is for new workspaces only. This release adds no database migration from v0.4.x. If you skipped a version, review the changes below as well.

## Upgrading to v0.4.2

[Operations center](reports.md#operations-center) now starts off independently of Reporting studio. Admins who want it can enable it under **Create → Module marketplace**. If your agent used `operations_summary`, explicitly add `operations:read` to the host’s `MCP_SCOPES` only if the agent should keep that access. Existing tracking choices and saved work are preserved. No additional database migrations are required from v0.4.0 or v0.4.1.

## Upgrading from v0.4.0 to v0.4.1

This patch adds no database migrations. Preserve existing configuration and data, take a backup, build the web app and deploy the matching server. For Workers keep the D1, R2, domain and email bindings in place. For a VM rebuild with the existing data directory mounted. Refresh the browser after deploying, then confirm the version in Settings. If the panel reports different browser and server versions, check the deployed assets and server build before proceeding.

## Upgrading from v0.3.0 to v0.4.x

This schema change requires a coordinated cutover. Pause writers including scheduled jobs, capture a matching backup of the database, files and private configuration, and record your current contact and deal totals. Rehearse the upgrade against a copy. Apply all pending migrations through `0027_stage_timing.sql` in order, even when optional reporting is off. The VM applies them on startup. On Cloudflare, keep the old Worker from writing while D1 is migrated and the new build is deployed.

Cloudflare operators should expect the automatic updater to stop for a configuration review on this release. The D1 migration notice in `wrangler.jsonc` is intentional. Preserve your database ID, bucket, domains and bindings when reconciling the configuration. Review the cutover with your deployment agent and upgrade manually. Self-hosted VM operators should schedule their backups and service restart together.

Migration 0022 moves the existing contact and deal arrays to indexed tables and empties those arrays in the workspace document. IDs and relationships are preserved. The following migrations support file history and recovery, workflow reply conditions, mail signatures, reporting feeds and stage timing. Verify contact and stage totals, search for an older record, check a linked deal and test the public lead form before reopening access. To roll back, restore the matching backup and code together. Older code alone cannot see the moved data. Reconcile any later writes before restoring a backup.

## Upgrading to v0.3.0

Back up the database, storage and private configuration together. Record the current deployment version. Apply all pending migrations through `0021_file_versions.sql`. Version 0.2.0 installations have six new migrations. After someone saves a document in place, older code cannot reliably locate the current file contents. Plan a matched restore before rolling back and preserve any work created after the backup.

**Cloudflare** — The automatic updater pauses because `wrangler.jsonc` changed. Merge the new `/social-media/*` pattern into `assets.run_worker_first` manually. Keep `run_worker_first: true` if already set or using a dedicated website hostname. Preserve the Worker name, production D1 ID, R2 bucket, domains, secrets and email bindings. Confirm the account and database before applying pending migrations with `npm run cf:deploy`.

**VM** — Preserve the private environment, storage volume, compose project name and proxy. Rebuild the existing deployment using its original method. The VM applies pending migrations on startup. Keep the existing data directory mounted. Never reset storage or re-run first-time provisioning to upgrade.

Verify sign-in and the current version. Open an existing file, then save and reopen a new test document. See [deployment notes](../DEPLOYMENT.md) for scheduled media, phone callbacks and the additional Stripe webhook events.

After upgrading, check **Settings → General → Software updates**. The first tagged release with **Connect AI**, live CLI chat and **Create → New document / New spreadsheet** is v0.2.0. Follow GitHub releases for notifications.

## Optional automatic updates

A deployment operator can schedule stable releases on a VM or on the Linux machine that deploys a Cloudflare Worker. Updates start disabled. The web app has no access to the deployment machine or its credentials.

## Check without deploying

From the installed Git checkout, with Node 24.15+ and Git on your path, run the following command.

```sh
node scripts/release-update.mjs check
```

The command reads your current commit and calls the public [latest GitHub release endpoint](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) and GitHub Git service. It prints JSON with the installed version and any available release. It leaves the checkout, dependencies and deployment alone. A 404 means no public stable release was visible. An available release still needs to pass the deployment checks.

This channel follows [official releases](https://github.com/execution-associates/execution-managment/releases) tagged `vX.Y.Z`. Maintainers must publish a full GitHub Release, bump the package version and keep tags immutable. Pushing code to main alone won't trigger an update. The updater uses the highest stable tag at HEAD, falling back to the version in package.json. It accepts only newer versions within the current major version and pins the advertised commit during the run. This trusts GitHub and the project's release maintainers to run code on your deployment host. There is no independent signing key verification. Use check-only mode for manual review, especially on 0.x releases where changes can still break compatibility.

## Prepare the deployment host once

1. Use a dedicated, persistent Linux checkout on `main` with origin `https://github.com/execution-associates/execution-managment.git`. Keep your private files ignored. The updater rejects forks, divergent history, local edits and untracked files. It permits one unstaged deployment config change in `wrangler.jsonc` for Cloudflare or `compose.yaml` for Compose. An upstream change to the relevant config pauses the upgrade for manual reconciliation. If your agent modifies the product source, schedule `check` and have it review and merge upstream changes in a separate branch.
2. Set `CRM_UPDATE_ORIGIN` to the exact HTTPS CRM origin. The updater requires an unauthenticated `/api/health` response with `{"ok":true}` and follows no redirects. This confirms availability only. Verify the deployed version and test sign-in, files and key workflows separately.
3. Set `CRM_UPDATE_BACKUP` to the absolute path of an executable backup script outside the checkout. It receives three arguments in order, the target (`vm` or `cloudflare`), previous commit SHA and candidate commit SHA. It runs before the checkout advances. Exit zero only after a verified snapshot. A missing or failing hook blocks the upgrade. For VM snapshots, pause writes, preserve the full SQLite data directory or volume including sidecars and blobs, then resume service even on error. For Cloudflare, coordinate backups of D1 and R2. Protect credentials, encryption keys and deployment configuration separately. Test a restore before enabling unattended updates. See the [operations guide](../DEPLOYMENT.md).
4. Use a dedicated deployment account with the necessary permissions. Keep secrets in the host's private scheduler environment. The updater does not read CRM settings or load the app's .env file. Don't run the updater as root. Schedule a maintenance window and arrange alerts for failures. Test on an isolated installation first.

### VM

Use the [VM guide](vm.md) or [existing VM guide](existing-vm.md). Keep the original checkout directory and storage location. The example below assumes you already have a tested executable at the backup path.

```sh
export CRM_UPDATE_ORIGIN=https://crm.example.org
export CRM_UPDATE_BACKUP=/opt/backups/snapshot-crm
node scripts/release-update.mjs apply vm
```

- **Docker Compose** is the default. The deployment account needs noninteractive Docker access. Keep the original project name. If you previously ran with `-p exa-crm`, set `COMPOSE_PROJECT_NAME=exa-crm` in the scheduler environment. Verify the running workspace and its volume first. The updater requires a running workspace in that project, rebuilds the workspace image, then runs `docker compose up --no-build -d workspace`. It leaves the data volume in place.
- **Native Node** requires npm and a running systemd system service. Set `CRM_UPDATE_SERVICE=execution-crm.service` before running the same command. Grant the deployment user noninteractive restart rights for that service only. The script uses `npm ci`, typechecks, builds, then restarts the service. VM migrations run at startup.

### Cloudflare

Follow the [Cloudflare guide](cloudflare.md) first. Use a trusted deployment machine with npm and the installation's existing Wrangler configuration, including the D1 UUID. Supply `CLOUDFLARE_ACCOUNT_ID` and a scoped `CLOUDFLARE_API_TOKEN` through the runner's secret store. Confirm the account, Worker, routes, R2 bucket and database manually. Use a persistent checkout that tracks what this runner has actually deployed. Avoid tasks that start by cloning the latest main branch each time.

```sh
export CRM_UPDATE_ORIGIN=https://crm.example.org
export CRM_UPDATE_BACKUP=/opt/backups/snapshot-cloudflare
node scripts/release-update.mjs apply cloudflare
```

After backup and fast-forward, the updater runs `npm ci`, typechecks and calls the project's `npm run cf:deploy`. This builds the web app, applies remote D1 migrations and deploys using the repository's Wrangler dependency. Worker cron cannot perform this job.

## Opt in to a schedule

After a successful rehearsal, use a daily timer on the deployment machine. For example, put the following in the deployment user's crontab after setting up that job's private environment and PATH. Change the checkout path and choose exactly one target. The example checks at 03:17 in the host timezone. Capture output through your scheduler and monitor nonzero exit codes.

```cron
17 3 * * * cd /srv/execution-managment && node scripts/release-update.mjs apply vm
```

Use `apply cloudflare` for Workers or `check` for notification-only monitoring. Remove the job to stop future checks. No GitHub token or CRM administrator token is needed for the release lookup.

## Recovery and rollback

The updater uses a fast-forward merge and an exclusive `crm-update.lock` in the Git directory. A failed deployment or health check leaves the recovery record in place. Scheduled runs stop until you investigate. No automatic database downgrade or destructive reset occurs.

1. Disable the schedule and confirm no deployment process is still active. Inspect the record using `cat "$(git rev-parse --git-path crm-update.lock)"`. Save the previous commit in `current`, the candidate in `commit` and the backup reference from the hook log.
2. Check actual service status, migration state and logs. A failed Worker deployment may have already applied migrations. If the new schema is healthy, finish the build and deployment manually from the verified candidate and test the application.
3. To roll back, stop writes and preserve any post-upgrade data. Rebuild the previous commit in a separate clean checkout with the original private configuration. Keep the same data volume and project name on Compose. For Workers, restore the prior Worker version or deploy its prior build with the original bindings. Restore a matched database and files snapshot if required for schema compatibility. Reconcile any writes since the backup before reopening traffic.
4. Confirm the running version matches the checkout used for scheduling, then test health, login and a private file download. Only after recovery, archive the lock outside the checkout. Leave the schedule disabled until the problematic release is resolved.
