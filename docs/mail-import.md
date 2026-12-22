# Move an existing mailbox

Use this on v0.7.1 or newer. Apply `0036_mail_import.sql` after `0035_mail_tools.sql` on D1 before publishing the Worker and Inbox together. VM startup runs both migrations. This adds import receipts and indexes. No new host secrets or source-server connection are required.

## Prepare one export per member

Keep the export on a private, encrypted drive outside any repository, web root or shared folder. Leave delivery on the old platform during rehearsal. Export from JMAP, IMAP or your provider's export tools. Use raw, byte-for-byte RFC 822 messages including MIME parts, Message-ID, References and In-Reply-To. Never put mailbox passwords in the manifest. Get the target member ID from the admin workspace. The member must be active with Inbox access.

```text
mail-export/
  manifest.jsonl
  messages/
    000001.eml
    000002.eml
```

Use UTF-8, one object per line. File paths are relative, use forward slashes and simple ASCII names with letters, digits, underscores and hyphens. Nested folders under messages are allowed. No symbolic links.

```jsonl
{"file":"messages/000001.eml","memberId":"a","sourceId":"provider-840","date":"2025-06-01T14:22:00Z","direction":"received","read":false,"flagged":true,"folder":"Projects/2025","folders":["Clients"],"role":"other","recipient":"staff@example.org"}
{"file":"messages/000002.eml","memberId":"a","sourceId":"provider-841","date":"2025-06-02T08:00:00-07:00","direction":"sent","read":true,"flagged":false,"folder":"Sent Items","role":"sent"}
```

- Use one stable sourceId per distinct message within this member, including across exports. For IMAP include account, folder identity, UIDVALIDITY and UID. Preserve a stable mapping when moving between folders. Use the same ID and metadata on retry. For a provider with multiple labels on one message, provide one row and include additional full paths in optional `folders` (up to 50). Original labels are private and stay with the message after moves. Folder paths and source IDs allow up to 512 characters each, with no control characters.
- Supply the original received or sent date with an explicit time zone. Optional recipient is the envelope recipient, useful for BCC. Direction is received or sent. Read and flagged are JSON booleans.
- Roles are inbox, sent, drafts, archive, trash, junk and other. Inbox, sent and other enter the main mailbox with direction preserved. Archive and Trash go to their own views. Historical drafts (direction sent) and junk are isolated from ordinary mail. Drafts are historical originals and cannot be sent or edited directly. Use **Inbox → Imported mail** to browse every original path, historical drafts and junk. **Flagged** excludes Trash. The active drafts editor stays separate.
- Messages with a valid References root, In-Reply-To or Message-ID are grouped by the first available identifier in that order across original folders. Trash is isolated. The viewer shows up to 50 messages per conversation. Incomplete or broken chains may split. Original headers and attachments remain downloadable even if preview parsing fails.
- Allow the current used bytes plus all new raw message bytes, rounded up to GiB with extra space for new deliveries and files. Each member's copy counts. The raw limit is 20 MiB per message, including encoded attachments. The script stops with a line number on an oversized or missing file. Preserve exceptions and reconcile them before retiring the source.

## Rehearse and resume

Use Node and private environment variables `CRM_ADMIN_EMAIL` and `CRM_ADMIN_PASSPHRASE`, or an existing `CRM_ADMIN_TOKEN`. Use the CRM HTTPS origin. Only local fixtures may use loopback HTTP.

```sh
node scripts/import-mail.mjs https://crm.example.org /private/mail-export
node scripts/import-mail.mjs https://crm.example.org /private/mail-export --apply
node scripts/import-mail.mjs https://crm.example.org /private/mail-export
```

The default authenticates, validates the manifest and originals locally, and checks quota and receipts in batches of 100. It sends only the member ID and hashed source IDs for the check. No message data is uploaded in a dry run. Check the returned memberId, newBytes, quotaBytes, usedBytes and minimumGiB. A valid export can still hit a concurrent quota or session change during apply.

Apply sends one original at a time after the full preflight. Each successful message has its own atomic receipt. Rerun the same command after interruption. Matching receipts skip the upload, including previously purged messages. Reusing an ID with changed metadata or bytes stops the run. This is an import, not a live folder synchronizer. Keep the first snapshot immutable. Use a separate delta manifest of newly arrived messages and reconcile subsequent moves and flag changes separately.

Verify that the final dry run shows zero new messages. Compare counts per member, sample original dates and folder paths, and download originals to compare bytes. Check sent mail, drafts, archive, junk, Trash, flags, threaded replies and attachments. Include the last delta before retiring the old server. The importer never changes routing, sends mail, marks workflow replies, triggers automations, requests push alerts or forwards to support.

## Admin API

Use a signed-in administrator session and same-origin POST requests. The script in [scripts/import-mail.mjs](../scripts/import-mail.mjs) is the reference client.

- `/api/mail/import/archive/check` accepts JSON with memberId and keys (up to 100 lowercase SHA-256 hex digests of UTF-8 source IDs). Returns version 1, used and limit in bytes, and a receipts map.
- `/api/mail/import/archive` accepts a message/rfc822 body and X-Mail-Metadata containing the output of the script's encode function (percent-encoded JSON, excluding the file path, at most 12,000 encoded bytes). The receipt fingerprint covers that encoded value, a newline and the lowercase SHA-256 hex digest of the raw bytes. Response is {"imported":true} or {"imported":false} for a replay. A changed source record returns 409. Invalid input or missing permission stops the request. Keep custom headers out of request logging.
- Keep the separate single-message `/api/mail/import` endpoint for basic imports only. Its deduplication scheme differs. Do not send the same export to both endpoints.
