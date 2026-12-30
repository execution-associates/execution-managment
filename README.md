# Execution Managment

A self-hosted CRM and team workspace by Execution Associates. Each installation runs one company. Choose Cloudflare Workers with D1 and private R2, or one VM with SQLite and a private data directory. Both use the same React UI, HTTP API, authorization checks, and scheduled jobs.

## Already installed?

In v0.4.1 or later, search for **upgrade** or open **Settings → General → Software updates**. Check the latest release, copy a prompt for Claude or Codex, and [compare record counts](docs/updates.md#check-a-release-and-compare-record-counts) before and after updating.

[Copy the upgrade prompt](https://execution.associates/crm/#update) for Claude Code or Codex, or read the [upgrade guide](docs/updates.md). Version 0.4.0 adds [guided CRM imports](docs/import.md), indexed contacts and deals, and an optional [Reporting studio and Operations center](docs/reports.md). **Back up and coordinate the database cutover before upgrading.** Connect an API key or a local CLI in **Overview → Connect AI**.

## Start here

For a new installation, use **Codex or Claude Code on your desktop** in a local session. Your agent can do the command-line work and ask before saving a [password file](docs/first-sign-in.md). Sign in with your email and the saved password. It stays valid until you change it in your profile.

We recommend a **private GitHub repository** for your company’s CRM code. [Create a GitHub account](https://github.com/signup) or sign in. Your desktop agent can [set up a private copy](docs/github.md), track AI edits and review updates with you. Keep customer data, secrets and backups separate. Invited teammates only need a CRM login.

Use the [interactive setup guide](https://execution.associates/crm) or [copy one prompt](docs/ai-setup.md#2-ask-your-assistant-to-guide-the-installation) for any hosting option. Already installed? Search **GitHub** in the CRM.

- [Cloudflare Workers](docs/cloudflare.md) covers account setup, storage, deployment and first sign-in.
- [New Ubuntu VM](docs/vm.md) covers SSH access, Docker, a domain and HTTPS.
- [Existing VM](docs/existing-vm.md) covers reusing your login, checking existing services and adding the CRM alongside them.
- [Claude and ChatGPT](docs/ai-setup.md) includes prompts for deployment and planning your workspace.

This is an early release. Try the sample workspace before connecting real providers. Keep your private deployment configuration and all credentials outside public repositories.

## Make the CRM fit your business

Track memberships, equipment or applications with **Contacts → Custom objects**. Give each role access to the records and fields it needs. Save a table, board or calendar layout, review duplicate contacts and let your assistant draft a playbook for approval.

[Try a membership workflow and see the v0.15 upgrade guide](docs/platform-0.15.md). The guide also covers importing from Twenty, connecting an assistant through browser sign-in and syncing individual Google and Microsoft accounts.

## Try it locally

Use Node 24.15 or newer. From this directory run

```sh
npm ci
npm run setup
npm run build
npm start
```

Open [the local workspace](http://127.0.0.1:8787). Choose **Explore with sample data** for a browser-only tour. For a fresh installation, use [First sign-in](docs/first-sign-in.md). Developers can still use **Admin sign in** with their private local development token. On Windows PowerShell, use `npm.cmd` if script execution is restricted. The setup command generates independent random secrets and refuses to overwrite an existing file. Keep it private.

On first sign-in, choose guided setup, connect an AI agent, or start blank. Return to **Settings → General → Open setup** later. The guided flow adds a new pipeline alongside existing ones. **Pipeline → Edit stages** controls stage names, colors, order and open, won or lost outcomes. Move deals by dragging or by editing the stage on a deal. Link a new project to a deal and manage tasks, milestones and deadlines.

## Choose an appearance

Use the moon or sun in the header to switch between Pacific (light) and After Hours (dark). Open your profile and choose **System** to follow the device. Preferences are saved per member in this browser. The sample workspace has its own preference. The sign-in screen sets the default for people who haven't chosen one yet.

Use the menu layout button beside the sun or moon to switch between top navigation and a side rail. In your profile, **Menu position** lets you choose **Top**, **Side** or **Theme default**. Top and Side stay fixed when the theme changes. Theme default uses top navigation for Pacific and the side rail for After Hours. On smaller screens, the menu opens from your chosen edge. Change the position from your profile.

### Custom branding

The dashboard and dark page headers share `--workspace-image`. In a branded build, load your CSS after the app styles. Set `--workspace-image: url('/brand.webp')` on `:root` for both themes. Use `:root[data-theme='dark']` for a dark palette. The workspace inherits `--canvas`, `--paper`, `--wash`, `--line`, `--muted`, `--accent-bg` and `--accent-line`. Set `--workspace-rail` and `--workspace-topbar` to your own colors or gradients to customize dark navigation. Keep enough contrast for white type over the banner.

## Connect accounts from the workspace

[Projects](docs/projects.md) shows the next milestone, schedule health and who can move blocked work forward. Link prerequisites, record outside approvals and use **Waiting on me** to find handoffs. Your connected assistant can read the same status with project and task permissions.

Admins can reopen setup from Overview while the workspace has no pipeline. Settings → General keeps the setup shortcut available after that.

- **Calendar → Connect Zoom** lets each host [connect their own account](docs/zoom.md), add a Zoom meeting to an event, copy its participant link, reschedule or cancel it. Works on Cloudflare and VM installations.
- **Inbox → Connect accounts** opens Cloudflare Email, Twilio or TextLink setup. **All messages** combines your incoming and sent messages. Choose Email or Texts to narrow the list, then filter or search within that channel. Admins also see workflow sends accepted by providers, including historical sends. Acceptance does not confirm delivery. Other members' private messages stay in their own inboxes.
- **[Inbox](docs/inbox.md)** supports formatted reading, downloads, composing, replying and forwarding. Attach private uploads or files you can access. Text sending runs through Workflows. Twilio can route incoming texts to a designated member after [webhook setup](DEPLOYMENT.md#receive-text-messages-in-inbox). TextLink supports outgoing workflow texts only.
- **Optional [Finance](docs/finance.md)** lives in Create → Module marketplace. Track invoices, partial payments, receipts and paid costs. Import opening balances, match bank statement CSVs and export reports. Off by default, with separate team and personal AI permissions.
- **Social calendar → Connect accounts** offers AdaptlyPost, RobinReach and Zernio for Instagram, Facebook Pages, LinkedIn, TikTok, X and Google Business Profile. Check pricing, open **Help me decide** or copy a comparison prompt for your own AI. [Compare publishing and Gmail options](docs/direct-connections.md), including direct connections for Facebook Pages, Instagram, LinkedIn and X, or use Composio for LinkedIn text. **Payments → Connect Stripe** opens Checkout setup. See the [social publishing guide](docs/social.md).

## Add an employee

1. Configure mail delivery for a dedicated domain or subdomain using [the installation guide](DEPLOYMENT.md). This is a one-time operation when using a catch-all route. Leave existing production MX records alone during a trial.
2. In **Team → Add member**, enter their name and address, select a role, review module access and set the storage allowance. The defaults give members Inbox, Calendar, Files, Contacts and Projects.
3. If they cannot open their work inbox yet, verify and enter their personal email for invitations and recovery. Choose **Add member and send invite**. Team shows the destination and [email handoff result](docs/mail-setup.md#team-invitations). If email is unavailable, share the fallback link privately. It expires after 72 hours. A replacement invitation invalidates the previous pending link. Accepting an invitation sets a new passphrase and signs that member out of previous sessions.
4. Under **Team → Edit member → [AI access & actions](docs/studio.md#limit-ai-actions-by-teammate)**, grant API chat or personal CLI access if needed. Choose email drafting, activation, onboarding and offboarding separately. Keep the workspace MCP token private.
5. Verify the employee can see only the intended records. Members see assigned deals and tasks. Managers can work across those records for the enabled modules. Contacts are shared with everyone granted Contacts access. Team and Settings require an administrator. Personal mail, private files and private calendar events stay scoped to the member in the app. Infrastructure owners still control the underlying storage.

When an invited administrator changes their own sign-in address, their passphrase still works with the new email. Other sessions end. When an administrator changes another member’s email, sign-in resets and any outstanding invitation expires. Issue a fresh invitation. The mailbox and files remain attached to that member, so create a separate account for a new employee.

Install [Mail](docs/mail-setup.md) to open Inbox directly. Mail routes to active Inbox members, with optional aliases, group delivery, domain aliases and a catch-all in Settings → Mail. The workspace supplies an application inbox and calendar. R2 stores bytes. Members can [import, subscribe to or share calendars](docs/calendar-sync.md). No external accounts are created. Turning off a member revokes sessions and pending invitations. Existing records remain stored.

## Connect a preferred AI assistant

Administrators can open **AI studio** in the header or **Settings → General**. Try “Make the buttons blue” locally, pair an agent with MCP, or connect a model through OpenRouter or CheaperInference. Review changes before saving. [Set up AI studio](docs/studio.md).

Open **Settings → General → [Module marketplace](docs/marketplace.md)** for industry starter kits, agent handoffs and module setup. The [visual workflow designer](docs/workflows.md) lets you branch, preview and save paused sequences.

**[Customer support](docs/support.md)** brings website chat, Facebook Messenger, Twilio SMS and Cloudflare Email into one admin desk. Set goals, add approved answers and practice with your API model or CLI before granting access per channel. Email always requires review. Other channels support optional automatic replies and human takeover.

Open **Contacts → Upload CSV** for a spreadsheet with optional tags, list placement and a duplicate check. Choose **Import from CRM** to [plan a transfer with AI](docs/import.md), use a [custom read-only API](docs/custom-import.md) with a local agent, or connect HubSpot or HighLevel. Preview fields and stages, resume interrupted batches and draft paused workflows with AI. See [Overview](docs/dashboard.md) for setup, notifications and integration checks.

For optional dashboards, enable [Reporting studio](docs/reports.md) in **Create → Module marketplace**. Build charts from full CRM totals, describe a metric, or adapt exported Tableau, Power BI and Looker charts. Export Excel workbooks, open editable private spreadsheets or connect another reporting tool through [read-only CSV and JSON feeds](docs/reports.md#refresh-an-external-report).

The [Operations center](docs/reports.md#operations-center) is a separate opt-in under **Create → Module marketplace**. Enable it to compare paid checkouts, review quiet deals or prepare team reminders. Both modules work independently.

Use **Files → New document** or **New spreadsheet** to open a [full-page editor](docs/office.md) in a new tab. Save in place, bookmark a file, or share it with the team. [Personal folders, stars and search](docs/files.md) organize R2 or VM storage.

In **Settings → Integrations → Voice setup**, [enable website voice controls or connect an inbound number](docs/voice-agents.md) with Twilio or Vonage. Choose **Guide me with AI** for a walkthrough. Phone calls require an API model and provider service.

[Bring an existing site](docs/site-migration.md) by pasting its public URL. [Publish an existing build](docs/website-releases.md) through CRM storage with preview and rollback. Generate campaign pages at `/landing/<slug>`. Open **Edit with AI** beside a page to change its copy and colors using your CLI or API model. Optionally [connect a private GitHub repository](docs/website.md#keep-page-history-on-github) to compare, import and commit page files.

For an exported site, [preview and verify CRM link changes](docs/site-links.md) before switching hosts.

[Diagnostics](docs/diagnostics.md) keeps counts local by default. Sharing requires a configured endpoint and administrator opt-in. [Stable release updates](docs/updates.md) are optional for Cloudflare and VM installations. Customized forks can check releases and merge changes manually.

The optional [website builder](docs/website.md) in **Create → Website** publishes a site with inquiry capture, sales pipeline routing and booking requests. Try the public page at `/site` or plan separate website and CRM addresses in **Domains**. No model or separate website subscription is required. Hosting, domain and third-party charges may apply.

Use [Workflows](docs/workflows.md) to build delayed email, SMS, Slack and Mattermost sequences. A new trigger or action can be developed in a trusted checkout with the Advanced CLI export.

**For staff, use [personal MCP keys](docs/personal-mcp.md).** Tools follow each person's role and modules automatically. Administrators can create roles in Team → Roles and set individual exceptions in Team → MCP access. Members connect from Profile → Personal MCP. No CLI or shared token is needed. Disable any existing shared token after migrating its clients.

**Optional shared service connection for administrator setup.** Set a separate `MCP_TOKEN` of at least 32 random characters. Use a client that supports remote MCP over HTTP with a custom bearer credential. Set the endpoint to `https://your-host/mcp`, with the token in its credential store. A local assistant can use the loopback URL. A hosted assistant must be able to reach the endpoint over HTTPS. If the client sends an Origin header from a different site, allow the exact trusted origin with `MCP_ORIGIN`.

**Settings → AI agents** supplies a copyable prompt. By default the assistant can call `workspace_schema`, `workspace_context`, `propose_onboarding` and `integration_setup`. A proposal waits for administrator review. Refresh the setup screen to see it. One pending proposal is allowed. `integration_setup` supplies instructions, field names, and any callback URL for a selected provider. The admin enters credentials and approves Google access directly.

Optional `MCP_SCOPES` grants workspace-wide permissions, comma-separated. Enable only what the assistant needs.

| Scope | Tools |
| --- | --- |
| `contacts:read` | list_contacts |
| `contacts:write` | create_contact with consent disabled |
| `tasks:read` | list_projects and list_tasks |
| `tasks:write` | create_task |
| `reports:read` | [run_report](docs/reports.md) for aggregate deal, contact and payment metrics without owner or company grouping |
| `operations:read` | [operations_summary](docs/reports.md#operations-center) for checkout comparisons and open stage summaries |
| `deals:read` | list_deals with optional stage filter |
| `modules:read` | module_catalog and module_guide |
| `website:draft` | draft_landing_page for new campaign drafts |
| `studio:chat` | studio_read and studio_reply for a paired admin request |
| `workflows:draft` | workflow_schema and draft_workflows, paused only |
| `social:draft` | draft_social_post, without scheduling |
| `slack:read` | read_slack_channel for one configured channel through Composio |

The MCP client has no direct mail, payment, publish or credential tools. Keep the bootstrap token and provider secrets out of prompts. No model is bundled.

## Run and extend

- [Deployment, providers and operations](DEPLOYMENT.md) covers the Worker, native VM, Compose, Gmail, Resend, SMS, Composio and Stripe.
- `npm run dev` starts Vite with sample data by default. Use the built VM or `npm run cf:dev` for authenticated testing.
- `npm run check` checks TypeScript. `npm test` exercises SQLite, Miniflare D1 and R2, authorization and mocked provider responses.
- `npm run smoke` builds the production app and uses a temporary VM database. Install a matching Playwright Chromium headless shell or point `CHROME_PATH` at an existing Chromium executable. It exercises desktop and mobile navigation, a real invitation, signed fixture mail, OAuth initiation, agent proposals and a restart without connecting live accounts.
- `npm run pilot` runs all checks, the smoke test and detailed browser scenarios covering appearance, sales, employees and integrations. It uses disposable loopback servers with generated credentials, fake contacts and provider responses. No cloud credentials are needed. If Chromium is missing, install the matching headless shell with `npx playwright-core install chromium --only-shell` or set `CHROME_PATH`. Screenshots from the smoke test stay in the ignored `test-results/` directory.
- `src/` contains UI and shared types. `worker/` contains handlers and integrations. `vm/` implements the Node server and local storage. Numbered SQL migrations run on both databases.

## Pilot limits

Contacts, deals and Drive files live in indexed tables with paged reads. Other workspace collections still share a revisioned JSON document capped at 1,500,000 bytes. Concurrent edits can require refreshing and retrying. Mail is paginated in its own table. Files supports [resumable uploads](docs/files.md) and [registration of existing storage objects](docs/file-adoption.md). Original messages keep their own size limit. Back up the database, files and credential key before upgrades. Run `npm run pilot:scale` to exercise the migration, 52,000 synthetic contacts and 201 deals on VM SQLite and local D1 emulation. This measures local behavior only.

## License

The source is available under the [Apache License 2.0](LICENSE). Keep the [notice](NOTICE) and [third-party licenses](THIRD-PARTY-NOTICES.txt) with distributions. The license does not grant rights to use the Execution Associates name or logo as your own brand. Replace the logo files in `public/` when offering a separately branded service.
