# Execution Managment

A self-hosted CRM and team workspace by Execution Associates. Each installation runs one company. Choose Cloudflare Workers with D1 and private R2, or one VM with SQLite and a private data directory. Both use the same React UI, HTTP API, authorization checks, and scheduled jobs.

## Start here

Use the [interactive setup guide](https://execution.associates/crm) or pick a walkthrough below. A GitHub account is optional for downloading the public source.

- [Cloudflare Workers](docs/cloudflare.md) covers account setup, storage, deployment and first sign-in.
- [New Ubuntu VM](docs/vm.md) covers SSH access, Docker, a domain and HTTPS.
- [Existing VM](docs/existing-vm.md) covers reusing your login, checking existing services and adding the CRM alongside them.
- [Claude and ChatGPT](docs/ai-setup.md) includes prompts for deployment and planning your workspace.

This is an early release. Try the sample workspace before connecting real providers. Keep your private deployment configuration and all credentials outside public repositories.

## Try it locally

Use Node 24.15 or newer. From this directory run

```sh
npm ci
npm run setup
npm run build
npm start
```

Open [the local workspace](http://127.0.0.1:8787). Choose **Explore with sample data** for a browser-only tour, or **Admin sign in** with `ADMIN_TOKEN` from the newly created `.env`. On Windows PowerShell, use `npm.cmd` if script execution is restricted. The setup command generates independent random secrets and refuses to overwrite an existing file. Keep it private.

On first sign-in, choose guided setup, connect an AI agent, or start blank. Return to **Settings → General → Open setup** later. The guided flow adds a new pipeline alongside existing ones. **Pipeline → Edit stages** controls stage names, colors, order and open, won or lost outcomes. Move deals by dragging or by editing the stage on a deal. Link a new project to a deal and manage tasks, milestones and deadlines.

## Choose an appearance

Use the moon or sun in the header to switch between Pacific (light) and After Hours (dark). Open your profile and choose **System** to follow the device. Preferences are saved per member in this browser. The sample workspace has its own preference. The sign-in screen sets the default for people who haven't chosen one yet.

Use the menu layout button beside the sun or moon to switch between top navigation and a side rail. In your profile, **Menu position** lets you choose **Top**, **Side** or **Theme default**. Top and Side stay fixed when the theme changes. Theme default uses top navigation for Pacific and the side rail for After Hours. On smaller screens, the menu opens from your chosen edge. Change the position from your profile.

## Connect accounts from the workspace

Admins can reopen setup from Overview while the workspace has no pipeline. Settings → General keeps the setup shortcut available after that.

- **Inbox → Connect accounts** opens Cloudflare Email, Twilio or TextLink setup. **All messages** combines your incoming and sent messages. Choose Email or Texts to narrow the list, then filter or search within that channel. Admins also see workflow sends accepted by providers, including historical sends. Acceptance does not confirm delivery. Other members' private messages stay in their own inboxes.
- **Compose** and **Reply** send email. Text sending runs through Workflows. Twilio can route incoming texts to a designated member after [webhook setup](DEPLOYMENT.md#receive-text-messages-in-inbox). TextLink supports outgoing workflow texts only.
- **Social calendar → Connect accounts** opens LinkedIn publishing setup through Composio. **Payments → Connect Stripe** opens Checkout setup. These dialogs keep your draft in place. Publishing and payments each require provider configuration. Connecting a publishing account does not import direct messages.

## Add an employee

1. Configure mail delivery for a dedicated domain or subdomain using [the installation guide](DEPLOYMENT.md). This is a one-time operation when using a catch-all route. Leave existing production MX records alone during a trial.
2. In **Team → Add member**, enter their name and address, select a role, review module access and set the storage allowance. The defaults give members Inbox, Calendar, Files, Contacts and Projects.
3. Save and share the one-time invitation through a secure channel the employee can already access. It expires after 72 hours. On acceptance the employee chooses a passphrase. A replacement invitation invalidates the previous pending link.
4. Verify the employee can see only the intended records. Members see assigned deals and tasks. Managers can work across those records for the enabled modules. Contacts are shared with everyone granted Contacts access. Team and Settings require an administrator. Personal mail, private files and private calendar events stay scoped to the member in the app. Infrastructure owners still control the underlying storage.

Mail routes to the exact address of an active member with Inbox access. The workspace supplies an application inbox and calendar. R2 stores bytes. No Google account, IMAP server or Google Calendar sync is created. Turning off a member revokes sessions and pending invitations. Existing records remain stored.

## Connect a preferred AI assistant

Set a separate `MCP_TOKEN` of at least 32 random characters. Use a client that supports remote MCP over HTTP with a custom bearer credential. Set the endpoint to `https://your-host/mcp`, with the token in its credential store. A local assistant can use the loopback URL. A hosted assistant must be able to reach the endpoint over HTTPS. If the client sends an Origin header from a different site, allow the exact trusted origin with `MCP_ORIGIN`.

**Settings → AI agents** supplies a copyable prompt. By default the assistant can call `workspace_schema`, `workspace_context`, `propose_onboarding` and `integration_setup`. A proposal waits for administrator review. Refresh the setup screen to see it. One pending proposal is allowed. `integration_setup` supplies instructions, field names, and any callback URL for a selected provider. The admin enters credentials and approves Google access directly.

Optional `MCP_SCOPES` grants workspace-wide permissions, comma-separated. Enable only what the assistant needs.

| Scope | Tools |
| --- | --- |
| `contacts:read` | list_contacts |
| `contacts:write` | create_contact with consent disabled |
| `tasks:read` | list_projects and list_tasks |
| `tasks:write` | create_task |

The MCP client has no direct mail, payment, publish or credential tools. Keep the bootstrap token and provider secrets out of prompts. No model is bundled.

## Run and extend

- [Deployment, providers and operations](DEPLOYMENT.md) covers the Worker, native VM, Compose, Gmail, Resend, SMS, Composio and Stripe.
- `npm run dev` starts Vite with sample data by default. Use the built VM or `npm run cf:dev` for authenticated testing.
- `npm run check` checks TypeScript. `npm test` exercises SQLite, Miniflare D1 and R2, authorization and mocked provider responses.
- `npm run smoke` builds the production app and uses a temporary VM database. Install a matching Playwright Chromium headless shell or point `CHROME_PATH` at an existing Chromium executable. It exercises desktop and mobile navigation, a real invitation, signed fixture mail, OAuth initiation, agent proposals and a restart without connecting live accounts.
- `npm run pilot` runs all checks, the smoke test and detailed browser scenarios covering appearance, sales, employees and integrations. It uses disposable loopback servers with generated credentials, fake contacts and provider responses. No cloud credentials are needed. If Chromium is missing, install the matching headless shell with `npx playwright-core install chromium --only-shell` or set `CHROME_PATH`. Screenshots from the smoke test stay in the ignored `test-results/` directory.
- `src/` contains UI and shared types. `worker/` contains handlers and integrations. `vm/` implements the Node server and local storage. Numbered SQL migrations run on both databases.

## Pilot limits

The non-mail workspace records share a revisioned JSON document capped at 1,500,000 bytes. Concurrent edits can require refreshing and retrying. Mail is paginated in its own table. Original messages and uploaded files are stored separately, limited to 20 MiB each. Back up the database, files and credential key before upgrades. For larger organizations, move CRM collections to individually indexed tables before scaling up.

## License

The source is available under the [Apache License 2.0](LICENSE). Keep the [notice](NOTICE) and [third-party licenses](THIRD-PARTY-NOTICES.txt) with distributions. The license does not grant rights to use the Execution Associates name or logo as your own brand. Replace the logo files in `public/` when offering a separately branded service.
