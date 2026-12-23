# Mail setup for v0.7.0 and later

For a full mailbox transfer, use the [v0.7.1 export and import workflow](mail-import.md) before switching mail routing.

This release uses the same application and session system on Workers and VM installations. The Inbox web app needs an online connection. Existing passwords, invitations and sign-in continue to work.

## Upgrade

1. Back up the database, file storage, credential key and current deployment configuration together. Retain the old mail system during the handoff.
2. Fetch the v0.7.0 release and run `npm ci`. Preserve local bindings and secrets. For Workers, apply D1 migration `0035_mail_tools.sql` before publishing the new Worker and web assets together. The normal deployment commands are in [Deployment](../DEPLOYMENT.md). For a VM, rebuild the image or application and restart it using the original persistent data directory. Startup applies the migration automatically.
3. Check health, sign-in, an existing message and its original attachment. Rehearse new routes with synthetic messages. If rolling back, preserve new messages and their originals first. An old server will ignore new routing, folders and recovery settings.

## Domain and addresses

Use the canonical HTTPS CRM origin for `PUBLIC_URL`. Set `INBOX_SEND_DOMAIN` to the primary mail domain without an @. Keep the existing Cloudflare Email binding (`EMAIL`) on Workers. VM installs use `CLOUDFLARE_ACCOUNT_ID` and the secret `CLOUDFLARE_EMAIL_API_TOKEN` for Cloudflare Email Sending. Keep the [signed inbound relay](../DEPLOYMENT.md#mail-for-employees) on VMs.

1. Create each active work identity in **Team** and grant Inbox access. Assign storage. Primary addresses receive mail automatically.
2. In **Settings → Mail**, enter the primary domain and any comma-separated alias domains. For example, if the primary is example.org and the alias is example.com, sam@example.com routes to sam@example.org. Exact member addresses win. Inactive members and members without Inbox access do not receive mail.
3. Choose **Add alias or group**. Enter a primary-domain address such as info@example.org. Check **Receive** for each recipient and **Send as** only for authorized senders. Select one member for a personal alias or several for a group. Repeat for service addresses. Use up to 100 rules, 10 recipients per rule and 20 alias domains. Recheck rules after a member changes address or leaves.
4. Choose the catch-all from the existing primary-domain inboxes or groups, then **Save mail routing**. Unknown addresses are rejected by default. The catch-all applies only to the configured domains. It does not grant permission to send as an arbitrary recipient.
5. The operator must separately route each incoming domain to the CRM Worker or VM relay, including unmatched recipients for catch-all delivery. The form does not edit DNS. Configure Cloudflare Email Sending for each sending domain and allow the authorized senders in any binding restrictions. Choose **From** when composing. Eligible primary addresses and send-as aliases are mirrored on the configured alias domains.

Group recipients receive independent copies. Reading, deleting and replying are private to each member. There is no shared read state. Storage is charged against each recipient. A full mailbox can reject the group delivery, so check all quotas. The CRM accepts original messages up to 20 MiB and permits 20 manual sends per member per rolling hour. Route a test message to a primary address, a group, a mirrored alias and an unknown address. Check both copies and reply from an approved identity.

## Install Mail and enable alerts

Generate a separate VAPID key pair once per installation. Run `node scripts/mail-push-keys.mjs <new-private-file-outside-checkout>` on a trusted operator machine. This creates a new two-line file without printing keys. Keep the file private. Supply its values to the server and retain them across releases.

- `VAPID_PUBLIC_KEY` is the URL-safe public key.
- `VAPID_PRIVATE_KEY` is a server secret. Use the Worker secret store or protected VM environment.
- `VAPID_SUBJECT` is an operator contact such as `mailto:ops@example.org`.

Serve the CRM over HTTPS. Allow the manifest, icons and service worker from the CRM origin. On iPhone and iPad, use [Safari → Share → Add to Home Screen](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) on iOS or iPadOS 16.4 or later. Launch the icon before enabling alerts. On other supported browsers choose Install app or Add to Home screen.

Sign in on each device, open **Inbox → Mail app → Enable new mail alerts** and grant permission. Send a test while the app is closed. Tapping the notification opens Inbox. Use the same button to disable alerts. Only the generic new mail notice appears on the lock screen. The worker does not cache messages or attachments. Subscriptions are tied to the signed-in session, which lasts seven days. Re-enable alerts after signing in again. Gateways returning 404 or 410 are removed. Push is best effort. Mail delivery does not depend on push success.

## Team invitations

Admins use **Team → Add member and send invite**, **Send invite** or **Resend invite**. The CRM sends to the member's saved outside recovery address when present, otherwise to their work address. If the work inbox lives inside the CRM, verify a personal address first. The optional personal email field on Add member also enables recovery for that account. Administrators manage their own recovery addresses. For an invited admin who cannot access the work inbox, choose **More actions → Create private invite link** and give them the new link privately.

Invitations require the CRM's HTTPS origin in `PUBLIC_URL` and a Cloudflare Email binding or Cloudflare Email REST credentials. The sender is `RECOVERY_FROM`, falling back to `EMAIL_FROM` when unset. Team can use Cloudflare settings saved through the CRM. Transactional invitations are independent of the campaign delivery switch.

Team displays the destination and reports provider acceptance separately from the member accepting the invitation. Provider acceptance does not confirm inbox delivery. If sending is unavailable, fails or cannot be confirmed, the issuing admin gets a single-use link to share privately. An unconfirmed email could still arrive with that same link. Do not post links in chat or tickets.

Invitations expire after 72 hours. Replacing, revoking or changing the personal address invalidates the pending link. Acceptance sets the password and retires prior sessions. The admin-only `POST /api/invites` takes `memberId`. Optional `work` and `destination` must match the server's records. They cannot redirect an invitation. The response contains `delivery`, `destination`, `id` and `expiresAt`. Only manual and fallback responses include a `token`. Pass `manual: true` for link-only delivery.

## Personal recovery and first sign-in

Set `RECOVERY_FROM` to a verified sender address. The public recovery endpoint uses the server's Cloudflare Email binding or host-provided REST credentials. Settings-only REST credentials are insufficient for this path. `PUBLIC_URL` must match the HTTPS sign-in origin.

- In **Settings → Mail → Sign-in and recovery**, choose the member. Independently confirm the personal email with them before saving. The person who controls that address can access the account. It must be unique and outside the work mail domains. Administrators set their own addresses. Clear the field and save to remove recovery. Saving cancels outstanding recovery links and starter passwords.
- At sign-in choose **Email sign-in · Forgot password · Starter password**, enter the work address and request a sign-in link or select **Forgot password?**. Open the link from personal mail and explicitly continue. Links are single use, valid for 15 minutes, and never consumed by a GET. Resetting the password revokes prior sessions and the member's personal MCP credential. Link expiry does not expire the account password.
- For a new non-admin member without a password, an admin can instead **Issue starter password**. Share the unique eight-character value privately. The member selects **Use a starter password** within 24 hours, enters their work address and code, and chooses a permanent password of at least 16 characters before gaining access. This does not replace existing passwords. The ordinary invitation flow remains available.

## Daily use

**Compose → Format as HTML** supports bold, italic, headings and bullets with a preview and a text alternative. The sender cannot inject raw markup. **Save draft** stores the text, addressing and formatting privately. Open **Drafts** to resume or discard. Up to 40 drafts per member. Remove attachments before saving and attach them again before sending. Closing a composer without saving discards unsaved changes.

Archive or delete individual messages. Archive and Trash have separate views. Restore returns the message to Inbox or Sent. **Delete forever** in Trash removes that copy and schedules its private original for cleanup. It does not delete separate Drive files or other people's copies. Automated delivery records stay in the delivery log.

## Import original messages

Use an authenticated administrator session on the CRM origin. POST one original RFC 822 message as the raw request body to `/api/mail/import`, with content type `message/rfc822`. Do not use the inbound webhook for history. Keep cookies and mail files out of logs. Header names and example values follow.

| Header | Value |
| --- | --- |
| X-Mail-Member | Required target member ID from the workspace, with active Inbox access |
| X-Mail-Direction | Required, either received or sent |
| X-Mail-Date | Optional ISO timestamp with timezone, otherwise the original Date header |
| X-Mail-Recipient | Optional envelope address, otherwise first To header. Required on sent mail missing To |
| X-Mail-Read | Optional 0 for unread received mail, default 1 |

The original needs a From address and a valid date or date override. Keep each message under 20 MiB. Import serially and retry a 409 after refreshing the session or waiting for concurrent writes. Responses include `{"imported":true}` for a new copy and `{"imported":false}` for an identical original already present in the same mailbox and direction. Replays do not overwrite dates. Import skips address expansion, push, support dispatch, reply triggers and outbound delivery. The original retains all MIME headers and attachments. The list uses a limited preview and one primary recipient.

Reconcile source counts, date ranges and sample attachments per member and direction, including a final incremental pass. Preserve the source until reconciliation is complete. This endpoint accepts exported messages, it does not fetch mail from an external server.
