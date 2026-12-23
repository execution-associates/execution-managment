# Installation and operations

**Installing with a desktop agent?** Use a local session in Codex desktop or Claude Code and follow [First sign-in](docs/first-sign-in.md). The commands below are for your agent or deployment operator. The agent asks permission before saving your password in a text file. You sign in through your browser.

Run one workspace per installation. Use a separate test domain, sandbox keys and a separate data store when evaluating. Sending and scheduled publishing start disabled. No setup script registers DNS, buys services or transmits secrets.

Before configuring either host, recommend a [company-owned private GitHub repository](docs/github.md). Verify its owner, visibility and stable starting commit before deploying the reviewed source. Keep credentials, data and backups separate. Skip provisioning for invited teammates.

## Cloudflare Workers

Use the repository's pinned Wrangler dependency for Worker builds, bindings, migrations and deployment. A local rehearsal needs no Cloudflare account.

```sh
npm ci
npm run setup -- --worker
npm run cf:dev
```

Local development uses `.dev.vars` and local D1 and R2. Sign in with the local admin token. For a first hosted installation, authenticate Wrangler in the desired account, enable R2 and create two resources.

```sh
npx wrangler login
npx wrangler whoami
npx wrangler d1 create execution-managment
npx wrangler r2 bucket create execution-managment-files
```

Set `database_id` on the existing `DB` entry in `wrangler.jsonc` to the returned UUID. Keep `FILES` private. Use unique Worker, database and bucket names for multiple installations. Configure [Email Sending](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/) for the sending domain. The default config includes an unrestricted `EMAIL` binding to allow per-member senders. Restrict its senders where appropriate. Remove the `send_email` entry if using REST credentials or skipping mail.

```sh
npm run cf:deploy
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put CREDENTIALS_KEY
```

The deploy script applies remote D1 migrations and publishes the Worker, built assets and minute cron. Set independent, high-entropy production secrets using your password manager. The admin token and encryption key each require at least 32 characters. Leave MCP_TOKEN unset for [personal MCP keys](docs/personal-mcp.md) only. An optional shared MCP_TOKEN enables the legacy service connection independently of member grants. Local development secrets are separate. Check `/api/health` and sign in via HTTPS. Set non-secret configuration under `vars` in the Wrangler file and redeploy. Keep secrets out of source control. For a build-only check run `npm run build:web` then `npx wrangler deploy --dry-run`.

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

## Mail for employees

For the installable app, per-device alerts, aliases, groups, recovery, starter passwords and mail imports, follow [Mail setup](docs/mail-setup.md).

**Receiving.** Configure [Cloudflare Email Routing](https://developers.cloudflare.com/email-routing/email-workers/) to send messages to the main Worker. A catch-all on a dedicated domain enables automatic routing when a member is created. Unknown addresses are rejected unless an administrator chooses a catch-all in Settings → Mail. Individual routing rules also work and require updating when addresses change. Receiving is independent of outbound provider choice.

**Receiving on a VM.** Use the included relay Worker as the routing destination. Set `INBOUND_EMAIL_URL` in the relay's `vars` to `https://crm.example.org/api/inbound`. Generate a separate, random 32+ character `INBOUND_EMAIL_SECRET` and add it to the VM environment. Restart the VM, then publish the relay and provide the same secret.

```sh
npx wrangler deploy --config relay/wrangler.jsonc
npx wrangler secret put INBOUND_EMAIL_SECRET --config relay/wrangler.jsonc
```

The VM verifies the signed timestamp, envelope and message digest. Keep the server clock synchronized. Original messages remain private and count toward the member quota. Messages up to 3 MiB get a text preview of up to 10,000 characters when parsing succeeds. [Inbox](docs/inbox.md) opens the original for formatted reading and individual attachment downloads. Sending attachments requires Files access.

**Sending.** Connect Cloudflare Email in Settings and set `INBOX_SEND_DOMAIN` to the exact verified domain, such as `staff.example.org`. This enables plain text and formatted messages from each eligible member’s own address and permitted send-as identities. The local guard allows 20 attempts per member per rolling hour. The provider's account and sending rules also apply. There is no bulk sending from the inbox.

**First delivery check.** Give new routing rules time to propagate before triggering a workflow. Test between two dedicated inboxes, verify receipt and reply to the original sender. Check [Cloudflare Email Activity](https://developers.cloudflare.com/email-service/observability/logs/) for any bounce. A failed first delivery can cause the address to appear on the [suppression list](https://developers.cloudflare.com/email-service/reference/troubleshooting/). Investigate the exact address and reason before retrying. Respect opt-outs and complaints. Provider changes can take time to take effect.

## Connect providers

Use **Settings → Integrations** to enter credentials or set these server variables. Configured means the fields are present. Verify the provider accepts your account and domain before using real data. Stored values take precedence over deployment variables, are encrypted using AES-GCM with `CREDENTIALS_KEY`, and are never displayed by the API. Removing a saved key restores any underlying environment configuration. Back up the key separately. Changing it without re-encrypting or removing existing credentials prevents decryption.

- **Cloudflare Email** uses `EMAIL_FROM` with the Worker binding. On a VM or without a binding, also supply `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_EMAIL_API_TOKEN` scoped to Email Sending Write. Free accounts can send to verified destinations. Workers Paid includes 3,000 per account each month and charges $0.35 per additional 1,000 as of December 2026. Check [pricing](https://developers.cloudflare.com/email-service/platform/pricing/) and [daily limits or increase requests](https://developers.cloudflare.com/email-service/platform/limits/).
- **Resend** uses `RESEND_FROM` and `RESEND_API_KEY`. [Verify the domain](https://resend.com/docs/dashboard/domains/introduction), issue a sending-only key and choose Resend on the desired workflow. Providers are chosen explicitly to avoid duplicate delivery.
- **Gmail OAuth** is recommended for a self-hosted Google connection. Enable Gmail API, configure the consent audience, and create a Web application OAuth client in [Google Cloud](https://console.cloud.google.com/apis/credentials). Register the exact URI displayed in Settings, ending in `/api/providers/google/callback`. Save `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then select **Authorize Gmail**. The account owner approves [send-only access](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send). The app stores the refresh token encrypted. A pre-provisioned `GMAIL_REFRESH_TOKEN` also works with the same client. Use the permanent host before registering callback URLs.
- **Gmail app password** uses `GMAIL_USER` and `GMAIL_APP_PASSWORD` on eligible accounts with [2-Step Verification](https://support.google.com/accounts/answer/185833). Allow outbound TLS to smtp.gmail.com on port 465. OAuth takes priority when both methods are configured. Gmail is a single workspace workflow sender. It does not synchronize Google mail or calendars.
- **Twilio** uses `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` and `TWILIO_FROM`. Alternatively provide `TWILIO_MESSAGING_SERVICE_SID` on the host. **TextLink** uses `TEXTLINK_API_KEY` and requires a connected sending device.
- **Social publishing** supports `ADAPTLYPOST_API_KEY`, `ROBINREACH_API_KEY` or `ZERNIO_API_KEY` for TikTok videos, Instagram, Facebook Pages and LinkedIn. For [direct publishing](docs/direct-connections.md), configure `FACEBOOK_PAGE_TOKEN`, `INSTAGRAM_USER_TOKEN`, `LINKEDIN_MEMBER_TOKEN` or `X_USER_TOKEN` individually, preferably through Settings. Existing Composio LinkedIn text publishing uses `COMPOSIO_API_KEY`, `COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID` and `COMPOSIO_LINKEDIN_AUTHOR_URN`. Set `SOCIAL_PUBLISH_ENABLED=true` to dispatch scheduled posts. Review pending dates before enabling. See the [social publishing guide](docs/social.md).
- **Upgrades** can be scheduled on a trusted host using the [stable release updater](docs/updates.md). Source customizations require manual review. Ensure backup and restore work before enabling unattended upgrades.
- **Optional voice** uses the existing `CREDENTIALS_KEY` and public HTTPS CRM URL. Allow POST to the selected carrier’s `/api/voice/<provider>/answer` and `/api/voice/<provider>/turn` callbacks. Preserve query strings, signed headers and the exact body. Keep the admin route `/api/voice` private. Follow the [voice setup guide](docs/voice-agents.md) before routing calls.
- **Upgrade requirements** include migrations 0016 for [scheduled media](docs/social.md), 0017 for private chatbot practice, 0018 for delayed workflow checks, 0019 for [voice](docs/voice-agents.md), 0020 for [personal folders](docs/files.md) 0021 for [in-place document saves](docs/office.md), 0022 for [contact and deal records](docs/import.md), 0023 for Drive history, 0024 for workflow conditions, 0025 for signatures, 0026 for [report feeds](docs/reports.md) and 0027 for [stage timing](docs/reports.md#stage-timing). Apply 0027 even when tracking is off because deal writes check the timing setting. Back up data and apply all migrations before using this build. Route `/social-media/*` to the application over public HTTPS and allow 96 MiB requests on `/api/social/media` for video uploads.
- **Customer support** uses [chat configuration](docs/support.md) and [channel credentials](docs/support-channels.md). Keep public routes `/support` and `/support/chat` accessible and keep the admin API private. See [diagnostics](docs/diagnostics.md) before enabling external counts.
- **Optional modules** include [the website builder and domain planner](docs/website.md), [AI studio and MCP permissions](docs/studio.md) and [team chat workflows](docs/workflows.md). Back up your database and apply all pending migrations when upgrading. For a dedicated public hostname, configure both HTTPS origins and set `assets.run_worker_first` to `true` on Workers before routing public traffic.
- **Stripe** uses `STRIPE_SECRET_KEY` with Checkout Session creation permission and `STRIPE_WEBHOOK_SECRET`. Configure the signed webhook at `/api/stripe/webhook` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` and `checkout.session.async_payment_failed`. The last two mark an unpaid request `failed` so its link stops being offered; a paid record is never downgraded. Start with test keys. Link a contact to a deal to request USD payments. Share the generated link manually. Only a verified paid event updates payment status.

## Receive text messages in Inbox

Incoming Twilio messages are optional and disabled by default. One phone number routes to one active member with Inbox access. Pick the member who should see replies before connecting the number.

1. Set `TWILIO_ACCOUNT_SID` and `TWILIO_FROM` in the environment or through the Twilio sending settings. Use the actual destination phone number in international format, for example `+12025550121`. A Messaging Service SID alone cannot identify the receiving number.
2. Set `TWILIO_INBOX_EMAIL` on the host to the member's exact work email. Set `PUBLIC_URL` to the public HTTPS origin, such as `https://crm.example.org`. The Worker can use `AUTOMATION_PUBLIC_URL` if `PUBLIC_URL` is unset.
3. Store that Twilio account's primary Auth Token separately as `TWILIO_AUTH_TOKEN` using `npx wrangler secret put TWILIO_AUTH_TOKEN` or the VM's private environment. The [Twilio signature check](https://www.twilio.com/docs/usage/security) requires this token. Keep the sending API key separate. Restart or redeploy after updating the environment.
4. In Twilio, configure the number's [incoming message webhook](https://www.twilio.com/docs/messaging/guides/webhook-request) to use HTTP POST to `https://crm.example.org/api/twilio/inbound`, substituting the exact configured origin. Omit query parameters and redirects. Test with a consenting sender, then refresh the designated member's Inbox.

The app stores text from international-format phone numbers, omits media, and ignores duplicate deliveries by message SID. It sends no automatic reply. Configure carrier STOP handling at the provider. When Twilio forwards a STOP keyword or [Advanced Opt-Out](https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out) STOP event, this workspace also suppresses SMS workflows for that number across providers. START does not automatically restore consent. TextLink supports workflow sending only.

## Workflows and operations

Record channel-specific consent in Contacts and create a rule for contact creation, deal stage changes, linked project creation or payment receipt. Preview the rendered subject and body. Provide `AUTOMATION_PUBLIC_URL` as the public HTTPS origin and set `AUTOMATION_UNSUBSCRIBE_SECRET` to an independent random secret for signed opt-out links. Use `AUTOMATION_SEND_ENABLED=true` only after confirming consent, provider configuration and applicable messaging requirements. Restart or redeploy after environment changes.

Rules triggered with delivery disabled are recorded as skipped. Pausing delivery keeps previously queued messages for later. The minute job checks current consent and opt-outs before submitting. Provider acceptance does not guarantee delivery. Check uncertain outcomes in provider logs before resending.

For a new Worker, [Cron Trigger propagation](https://developers.cloudflare.com/workers/configuration/cron-triggers/) can take several minutes. Look for a scheduled invocation in the Worker logs, then check **Workflows → Delivery log**. A queued job with zero attempts is still waiting for processing. Avoid creating another event while the original job is queued.

Back up D1 and R2 together on Cloudflare. For VM backups, stop writes and snapshot the entire data directory or volume including SQLite sidecar files and blobs. Restore to an isolated installation with the same encryption key, disable publishing, mail and automation, and verify private records before changing traffic.
