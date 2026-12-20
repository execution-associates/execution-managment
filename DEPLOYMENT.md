# Installation and operations

**Installing with a desktop agent?** Use a local session in Codex desktop or Claude Code and follow [First sign-in](docs/first-sign-in.md). The commands below are for your agent or deployment operator. The agent asks permission before saving your password in a text file. You sign in through your browser.

Run one workspace per installation. Use a separate test domain, sandbox keys and a separate data store when evaluating. Sending and scheduled publishing start disabled. No setup script registers DNS, buys services or transmits secrets.

## Cloudflare Workers

The Cloudflare installation is defined by the repository's Alchemy stack in `alchemy.run.ts` and `infra/config.ts`. It owns the CRM Worker, its built assets, D1 database and migrations, private R2 bucket, `EMAIL` binding, minute cron, environment variables and secrets, and the optional email relay and diagnostics receiver. `hosted-demo/wrangler.jsonc` is a separate demo and is not managed by it. A local rehearsal needs no Cloudflare account.

```sh
npm ci
npm run setup -- --worker
npm run cf:dev
```

`npm run cf:dev` builds the web app and runs `alchemy dev` against `.dev.vars` with local D1 (migrations applied), local R2, local email capture under `.alchemy/local/email/` and state in `.alchemy/`. Sign in with the local admin token. Stages named `dev_*` and `test_*` are local; every other stage deploys to Cloudflare.

For a hosted installation, authenticate Alchemy to the intended Cloudflare account with a scoped API token and account ID, or an interactive Alchemy profile:

```sh
npx alchemy profile create
# or export CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
```

Create a git-ignored `deploy.env` for the deployment's settings and secrets. Production refuses missing, short or identical `ADMIN_TOKEN` and `CREDENTIALS_KEY` values. Enabling the optional diagnostics or relay Workers also requires their respective secrets. Plain values set configuration; credentials and tokens are bound as Worker secrets. The complete list and defaults live in `infra/config.ts`. Set the production URL and origin, the two required secrets, and confirm sending and publishing remain off until tested:

```sh
PUBLIC_URL=https://crm.example.org
APP_DOMAIN=crm.example.org
ENVIRONMENT=production
EMAIL_FROM=staff@example.org
INBOX_SEND_DOMAIN=example.org
AUTOMATION_SEND_ENABLED=false
SOCIAL_PUBLISH_ENABLED=false
ADMIN_TOKEN=<independent random secret, 32+ characters>
CREDENTIALS_KEY=<independent random secret, 32+ characters>
```

`APP_DOMAIN` adds the custom domain; omit it to use the Worker's `workers.dev` URL, or set `WORKERS_DEV=false` to disable that URL. `PUBLIC_URL` remains the canonical HTTPS origin used in links and callbacks. A value removed from `deploy.env` is removed from the next deploy. Keep `deploy.env` out of source control and back up `CREDENTIALS_KEY` separately: changing it without re-encrypting or removing saved provider credentials prevents decryption. Leave `MCP_TOKEN` unset for [personal MCP keys](docs/personal-mcp.md) only; an optional shared `MCP_TOKEN` enables the legacy service connection independently of member grants. Keep `ADMIN_TOKEN` and `CREDENTIALS_KEY` separate from every provider secret.

Plan and deploy a stage. Alchemy applies all pending D1 migrations before the new Worker goes live. The minute cron, built assets and all bindings are published with it:

```sh
npx alchemy plan --stage prod --env-file deploy.env
npm run cf:deploy
```

`npm run cf:deploy` builds the web app and deploys `prod` with `deploy.env`. The Worker is `execution-managment-prod`, with database `execution-managment-prod-db` and bucket `execution-managment-prod-files`. **For an existing installation, use the [storage-only migration procedure](docs/cutover.md) before deploying the Worker.** A normal first deploy creates empty storage. `npm run check:storage -- /path/to/restored-copy.sqlite` checks the entire workspace, contact, deal and mailbox history in a read-only local copy, plus every encrypted credential against the supplied `CREDENTIALS_KEY`. Resolve any rejected rows before the move. The checker reports counts, not record contents.

Alchemy protects the production CRM Worker, both D1 databases and the R2 bucket against deletion or replacement. This includes removal of the diagnostics hostname when it would orphan its database. A plan that would remove protected resources fails. Do not bypass this to move data. For deliberate retirement only, back up, obtain approval and deploy a separate reviewed change to remove the specific protection before removing that resource.

Configure [Email Sending](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/) for the sending domain. The stack includes an unrestricted `EMAIL` binding to allow per-member senders; restrict its senders in `alchemy.run.ts` where appropriate. Use REST credentials instead if skipping the binding. Check `/api/health` and sign in via HTTPS. For a build-only check run `npm run build:web` then `npm run check`, then preview changes with `npx alchemy plan --stage prod --env-file deploy.env`. Keep secrets out of source control and out of command arguments.

## VM or Docker Compose

For a new host use Node 24.15+ to generate the private environment file. Replace the example URL with the exact public HTTPS origin, with no path.

```sh
npm ci
npm run setup -- https://crm.example.org
npm run build
npm start
```

For Docker, generate the same environment file and use `docker compose up --build -d` instead of the last two commands. The image runs as a non-root user. Compose maps the app only to loopback port 8787 and persists its data in the `execution-data` named volume. Native Node defaults to `./data`. Use a single process with persistent local storage. Migrations apply on startup.

Terminate TLS at a reverse proxy and forward to `http://127.0.0.1:8787`. Preserve the public origin, allow individual upload requests of at least 50 MiB, preserve Content-Length for raw PUT parts, allow sufficient time for slower connections, and bypass caching for `/api/*` and `/mcp`. The VM ignores incoming IP forwarding headers. Clients behind a proxy share its login rate limit for token attempts. Apply client rate limits at the proxy. Set restrictive filesystem permissions and configure your service manager to restart the native process automatically. The process runs scheduled work once per minute while online.

## Better Auth and Cloudflare Access

`npm run setup` creates a separate `BETTER_AUTH_SECRET`. For an existing installation, supply a stable random secret of at least 32 characters in the private VM environment or Alchemy's `deploy.env`. Keep it distinct from the admin token and credential encryption key. The CRM's numbered migrations install Better Auth's tables on SQLite and D1. Existing installations without this setting keep their current login method. Enabling it signs new sessions with Better Auth; old sessions retain only their original lifetime. Rotation invalidates signed sessions.

To accept **Continue with Cloudflare**, put a self-hosted Cloudflare Access application in front of the CRM hostname and allow only intended users. Configure `PUBLIC_URL` as that exact HTTPS origin, `ACCESS_TEAM_DOMAIN` as the team's hostname (for example `example.cloudflareaccess.com`), and `ACCESS_AUD` as the application's audience tag. Do not use a client secret or an Access service token for the audience. Preserve `Cf-Access-Jwt-Assertion` through the proxy. Restrict the origin to the trusted ingress.

Use Team to add the exact email and assign the appropriate role before sign-in. There is no public registration or automatic administrator grant. A verified Access assertion links the subject to the active member; roles and revocation still come from the workspace. Signing out ends the CRM session, not the upstream identity-provider session. An Access rule over the entire hostname also covers MCP and webhook clients; plan those routes separately before enabling external clients.

## Mail for employees

**Receiving.** Configure [Cloudflare Email Routing](https://developers.cloudflare.com/email-routing/email-workers/) to send messages to the main Worker. A catch-all on a dedicated domain enables automatic routing when a member is created. Unknown or inactive addresses are rejected. Individual routing rules also work and require updating when addresses change. Receiving is independent of outbound provider choice.

**Receiving on a VM.** Use the optional relay Worker in the same Alchemy stack as the routing destination. Set `INBOUND_EMAIL_URL=https://crm.example.org/api/inbound` and a separate, random 32+ character `INBOUND_EMAIL_SECRET` in `deploy.env`. Add the same `INBOUND_EMAIL_SECRET` to the VM environment and restart the VM, then deploy the stack. The relay is created only when `INBOUND_EMAIL_URL` is set; it has no public route, and Email Routing targets it directly. Its name is `execution-managment-<stage>-email-relay` (for example `execution-managment-prod-email-relay`). Do not use this relay when Email Routing points directly at the Cloudflare CRM Worker.

The VM verifies the signed timestamp, envelope and message digest. Keep the server clock synchronized. Original messages remain private and count toward the member quota. Messages up to 3 MiB get a text preview of up to 10,000 characters when parsing succeeds. [Inbox](docs/inbox.md) opens the original for formatted reading and individual attachment downloads. Sending attachments requires Files access.

**Sending.** Connect Cloudflare Email in Settings and set `INBOX_SEND_DOMAIN` to the exact verified domain, such as `staff.example.org`. This enables one-recipient plain-text messages from each eligible member's own address. The local guard allows 20 attempts per member per rolling hour. The provider's account and sending rules also apply. There is no bulk sending from the inbox.

**First delivery check.** Give new routing rules time to propagate before triggering a workflow. Test between two dedicated inboxes, verify receipt and reply to the original sender. Check [Cloudflare Email Activity](https://developers.cloudflare.com/email-service/observability/logs/) for any bounce. A failed first delivery can cause the address to appear on the [suppression list](https://developers.cloudflare.com/email-service/reference/troubleshooting/). Investigate the exact address and reason before retrying. Respect opt-outs and complaints. Provider changes can take time to take effect.

## Connect providers

Use **Settings → Integrations** to enter credentials or set these server variables in `deploy.env` for Cloudflare, or the private environment for a VM. Configured means the fields are present. Verify the provider accepts your account and domain before using real data. Stored values take precedence over deployment variables, are encrypted using AES-GCM with `CREDENTIALS_KEY`, and are never displayed by the API. Removing a saved key restores any underlying environment configuration. Back up the key separately. Changing it without re-encrypting or removing existing credentials prevents decryption.

- **Cloudflare Email** uses `EMAIL_FROM` with the Worker binding. On a VM or without a binding, also supply `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_EMAIL_API_TOKEN` scoped to Email Sending Write. Free accounts can send to verified destinations. Workers Paid includes 3,000 per account each month and charges $0.35 per additional 1,000 as of December 2026. Check [pricing](https://developers.cloudflare.com/email-service/platform/pricing/) and [daily limits or increase requests](https://developers.cloudflare.com/email-service/platform/limits/).
- **Resend** uses `RESEND_FROM` and `RESEND_API_KEY`. [Verify the domain](https://resend.com/docs/dashboard/domains/introduction), issue a sending-only key and choose Resend on the desired workflow. Providers are chosen explicitly to avoid duplicate delivery.
- **Gmail OAuth** is recommended for a self-hosted Google connection. Enable Gmail API, configure the consent audience, and create a Web application OAuth client in [Google Cloud](https://console.cloud.google.com/apis/credentials). Register the exact URI displayed in Settings, ending in `/api/providers/google/callback`. Save `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then select **Authorize Gmail**. The account owner approves [send-only access](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send). The app stores the refresh token encrypted. A pre-provisioned `GMAIL_REFRESH_TOKEN` also works with the same client. Use the permanent host before registering callback URLs.
- **Gmail app password** uses `GMAIL_USER` and `GMAIL_APP_PASSWORD` on eligible accounts with [2-Step Verification](https://support.google.com/accounts/answer/185833). Allow outbound TLS to smtp.gmail.com on port 465. OAuth takes priority when both methods are configured. Gmail is a single workspace workflow sender. It does not synchronize Google mail or calendars.
- **Twilio** uses `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` and `TWILIO_FROM`. Alternatively provide `TWILIO_MESSAGING_SERVICE_SID` on the host. **TextLink** uses `TEXTLINK_API_KEY` and requires a connected sending device.
- **Social publishing** supports `ADAPTLYPOST_API_KEY`, `ROBINREACH_API_KEY` or `ZERNIO_API_KEY` for TikTok videos, Instagram, Facebook Pages and LinkedIn. For [direct publishing](docs/direct-connections.md), configure `FACEBOOK_PAGE_TOKEN`, `INSTAGRAM_USER_TOKEN`, `LINKEDIN_MEMBER_TOKEN` or `X_USER_TOKEN` individually, preferably through Settings. Existing Composio LinkedIn text publishing uses `COMPOSIO_API_KEY`, `COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID` and `COMPOSIO_LINKEDIN_AUTHOR_URN`. Set `SOCIAL_PUBLISH_ENABLED=true` to dispatch scheduled posts. Review pending dates before enabling. See the [social publishing guide](docs/social.md).
- **Upgrades** can be scheduled on a trusted host using the [stable release updater](docs/updates.md). Cloudflare deployments now go through Alchemy; confirm the updater's Cloudflare target supports the Alchemy deployment before enabling unattended upgrades. Source customizations require manual review. Ensure backup and restore work before enabling unattended upgrades.
- **Optional voice** uses the existing `CREDENTIALS_KEY` and public HTTPS CRM URL. Allow POST to the selected carrier’s `/api/voice/<provider>/answer` and `/api/voice/<provider>/turn` callbacks. Preserve query strings, signed headers and the exact body. Keep the admin route `/api/voice` private. Follow the [voice setup guide](docs/voice-agents.md) before routing calls.
- **Upgrade requirements** include migrations 0016 for [scheduled media](docs/social.md), 0017 for private chatbot practice, 0018 for delayed workflow checks, 0019 for [voice](docs/voice-agents.md), 0020 for [personal folders](docs/files.md) 0021 for [in-place document saves](docs/office.md), 0022 for [contact and deal records](docs/import.md), 0023 for Drive history, 0024 for workflow conditions, 0025 for signatures, 0026 for [report feeds](docs/reports.md) and 0027 for [stage timing](docs/reports.md#stage-timing). Apply 0027 even when tracking is off because deal writes check the timing setting. Back up data and apply all migrations before using this build. Route `/social-media/*` to the application over public HTTPS and allow 96 MiB requests on `/api/social/media` for video uploads.
- **Customer support** uses [chat configuration](docs/support.md) and [channel credentials](docs/support-channels.md). Keep public routes `/support` and `/support/chat` accessible and keep the admin API private. See [diagnostics](docs/diagnostics.md) before enabling external counts. The optional diagnostics collector is part of the same Alchemy stack: set `DIAGNOSTICS_HOST=diagnostics.example.org` and a random 32+ character `READ_TOKEN` in `deploy.env` before deploying, then point the CRM's `DIAGNOSTICS_URL` at `https://diagnostics.example.org/v1/report`. It creates a database and a logs-off Worker with a daily cleanup cron; add a Cloudflare rate limit for `/v1/report`. Remove `DIAGNOSTICS_HOST` only when you also intend to retire that receiver and its database.
- **Optional modules** include [the website builder and domain planner](docs/website.md), [AI studio and MCP permissions](docs/studio.md) and [team chat workflows](docs/workflows.md). Back up your database and apply all pending migrations when upgrading. For a dedicated public hostname, configure both HTTPS origins and set `runWorkerFirst` to `true` in `alchemy.run.ts` before routing public traffic, then redeploy.
- **Stripe** uses `STRIPE_SECRET_KEY` with Checkout Session creation permission and `STRIPE_WEBHOOK_SECRET`. Configure the signed webhook at `/api/stripe/webhook` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` and `checkout.session.async_payment_failed`. The last two mark an unpaid request `failed` so its link stops being offered; a paid record is never downgraded. Start with test keys. Link a contact to a deal to request USD payments. Share the generated link manually. Only a verified paid event updates payment status.

## Receive text messages in Inbox

Incoming Twilio messages are optional and disabled by default. One phone number routes to one active member with Inbox access. Pick the member who should see replies before connecting the number.

1. Set `TWILIO_ACCOUNT_SID` and `TWILIO_FROM` in the environment or through the Twilio sending settings. Use the actual destination phone number in international format, for example `+12025550121`. A Messaging Service SID alone cannot identify the receiving number.
2. Set `TWILIO_INBOX_EMAIL` on the host to the member's exact work email. Set `PUBLIC_URL` to the public HTTPS origin, such as `https://crm.example.org`. The Worker can use `AUTOMATION_PUBLIC_URL` if `PUBLIC_URL` is unset.
3. Store that Twilio account's primary Auth Token separately as `TWILIO_AUTH_TOKEN` in `deploy.env` (Cloudflare) or the VM's private environment. The [Twilio signature check](https://www.twilio.com/docs/usage/security) requires this token. Keep the sending API key separate. Restart or redeploy after updating the environment.
4. In Twilio, configure the number's [incoming message webhook](https://www.twilio.com/docs/messaging/guides/webhook-request) to use HTTP POST to `https://crm.example.org/api/twilio/inbound`, substituting the exact configured origin. Omit query parameters and redirects. Test with a consenting sender, then refresh the designated member's Inbox.

The app stores text from international-format phone numbers, omits media, and ignores duplicate deliveries by message SID. It sends no automatic reply. Configure carrier STOP handling at the provider. When Twilio forwards a STOP keyword or [Advanced Opt-Out](https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out) STOP event, this workspace also suppresses SMS workflows for that number across providers. START does not automatically restore consent. TextLink supports workflow sending only.

## Workflows and operations

Record channel-specific consent in Contacts and create a rule for contact creation, deal stage changes, linked project creation or payment receipt. Preview the rendered subject and body. Provide `AUTOMATION_PUBLIC_URL` as the public HTTPS origin and set `AUTOMATION_UNSUBSCRIBE_SECRET` to an independent random secret for signed opt-out links. Use `AUTOMATION_SEND_ENABLED=true` only after confirming consent, provider configuration and applicable messaging requirements. Restart or redeploy after environment changes.

Rules triggered with delivery disabled are recorded as skipped. Pausing delivery keeps previously queued messages for later. The minute job checks current consent and opt-outs before submitting. Provider acceptance does not guarantee delivery. Check uncertain outcomes in provider logs before resending.

For a new Worker, [Cron Trigger propagation](https://developers.cloudflare.com/workers/configuration/cron-triggers/) can take several minutes. Look for a scheduled invocation in the Worker logs, then check **Workflows → Delivery log**. A queued job with zero attempts is still waiting for processing. Avoid creating another event while the original job is queued.

Back up D1 and R2 together on Cloudflare. For VM backups, stop writes and snapshot the entire data directory or volume including SQLite sidecar files and blobs. Restore to an isolated installation with the same encryption key, disable publishing, mail and automation, and verify private records before changing traffic.
