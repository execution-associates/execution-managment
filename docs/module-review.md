# CRM functionality review

December 18, 2026 · Standalone CRM, after v0.2.0 · Local validation

The review used synthetic records, temporary VM databases, emulated Cloudflare bindings and intercepted provider requests. No customer messages, payments, calls, GitHub writes or public posts were made. No installation was upgraded.

## What to test first

| Area | Working path | Limits and next steps |
| --- | --- | --- |
| [Inbox and Files](inbox.md) | Open the full email, switch between HTML and text, download an attachment, forward it or add a file from the device. Contact suggestions respect Contacts access. | One recipient and plain-text composition. Forwarding requires selecting the attachments. Images are blocked. No malware scanner, threading, CC/BCC or automatic forwarding rules. |
| [Chatbots](support.md) | Settings → General → Customer support → Chatbot setup. Set the goal, business facts, handoff criteria and up to eight example answers. Test privately. Grant each channel its own access. | Email requires review. The model sees only permitted messages and guidance. It has no customer record or payment tools. Practice uses a connected model or support CLI. |
| [Social and Calendar](social.md) | Upload a photo or video directly in the composer. Preview, approve, pick a date, schedule, edit or reschedule. Files stay in R2 or on the VM while scheduled. | One upload per post. Requires a reachable public HTTPS host. Provider formats and approval requirements still apply. Test a real provider account before campaigns. |
| [Website and bookings](website.md) | Select a homepage or landing page, use Edit with AI and choose an area. Preview, undo, save or publish. Verify a guest inquiry, routing and booking approval. | Public fields only. Optional private GitHub sync covers page JSON. Other layouts and application code need a coding agent with separate repository access. |
| [Sales and projects](module-audit-sales.md) | Search by contact email or phone, find a project or payment and open linked tasks. Server checks protect references and hidden tasks. | Prioritize contact activity history, import, duplicate handling, and per-deal balance tracking. |
| [Payments](../DEPLOYMENT.md) | Pending, paid and failed checkout handling. The UI hides expired or failed links. | Register checkout expiration and asynchronous failure webhooks. Existing stale payments have no backfill. |
| [Workflows](workflows.md) | Visual editor, branches, dry preview, paused rules, opt-outs and delayed stage checks. | Steps run independently. Queued text stays as written when the event occurred. |
| [Documents and spreadsheets](office.md) | Full-page tabs, direct links, owner updates, copy and export. [Files](files.md) adds personal folders and stars. | Manual saving. Other users save private copies. No live co-editing or version history. |
| [Operations](module-audit-operations.md) | Onboarding, Teams, Settings, AI pairing, marketplace, scoped MCP, diagnostics, demos and updates. | A saved provider key still requires a live check. The updater checks service health without proving the installed version. |
| [Voice](voice-agents.md) | Browser dictation and playback, inbound Twilio or Vonage, signed callbacks, daily limits and human transfer. | Phone service needs an API model. Verify speech and transfers on an approved test number. |

## Verification and rollout

Run `npm run pilot` with a headless Chromium installation. The pilot uses simulated remote services. Cloudflare D1 and R2 are emulated locally, including ranged video playback requests. To exercise the local Alchemy stack, follow the [Cloudflare rehearsal](cloudflare.md#3-rehearse-locally).

Back up the database and storage before rollout. Apply migrations **0016–0021** and the route and webhook changes in [Deployment](../DEPLOYMENT.md). New Google or GitHub credentials belong in the relevant connection screens. Keep separate test and production credentials. Test one controlled delivery per enabled integration before turning on unattended automation.
