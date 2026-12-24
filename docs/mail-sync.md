# Gmail and Outlook mailbox sync

Mailbox sync is optional. Each member can connect one Gmail and one Outlook mailbox and see its Inbox and Sent mail in their CRM Inbox. Normal CRM mail keeps working the same way, connected or not. This is separate from [Gmail sending](direct-connections.md#send-with-gmail), which is a workspace connection that administrators set up for outgoing mail.

## Connect a mailbox

1. Open **Inbox → Sync Gmail or Outlook**. On smaller screens, open **Mail folders** first.
2. Choose 7, 30 or 90 days of history, then **Connect Gmail** or **Connect Outlook**.
3. Sign in with the provider and allow mail access. Sync starts within about a minute, newest mail first.

Synced mail appears in Inbox and Sent. To see one account, choose it under **Imported mail**, for example `Gmail · you@example.com`.

## What syncs

| Item | Behavior |
| --- | --- |
| Received mail | Gmail messages in Inbox, and the Outlook Inbox folder. Subfolders, spam, drafts and Trash are left out |
| Sent mail | Gmail Sent and Outlook Sent Items |
| Read and unread | Both ways, for received mail |
| Star | Both ways. An Outlook flag shows as a star |
| Archive, Trash and delete | Not synced. Each side keeps its own copy |
| Replies | Sent from your CRM work address, never from the connected account |

Sync checks each account about every five minutes, or about every minute while messages are waiting. **Sync now** runs one pass immediately. Mail less than a minute old waits for the next pass, so a copy forwarded to your CRM address can be recognized first.

The first listing keeps the newest 1,000 messages in the chosen period. Each pass imports up to 12 messages per account, so a full history can take a few hours. Messages over 10 MiB are not copied. The connection window counts everything it left out. Originals count toward your storage quota. When storage is full, new mail waits until you free up space.

## Privacy and safety

- Only the member who connected an account can see its mail, its address or its status. Administrators have no view of it in the CRM. People who run the server control its database, files and keys, so they could reach stored mail.
- Sync stores messages directly in the member's mailbox. It does not start workflows, reply triggers, support tickets, new mail alerts or any outgoing mail.
- The provider permissions allow more than sync does. `gmail.modify` includes sending, and `Mail.ReadWrite` includes editing and deleting. The code only reads mail and changes read and star state.
- The same message is kept once per member, matched by its `Message-ID` and sender. This covers mail that also arrives through normal routing, mail in both connected accounts, and Gmail messages the CRM sent through the same account. A message forwarded with a changed `Message-ID` or subject can still appear twice, as can one that reaches your CRM address after sync has already copied it.
- If you delete a synced message forever, sync does not bring it back.
- Access is encrypted with `CREDENTIALS_KEY`. It is deleted within about a minute if the member is suspended, loses Inbox access or changes work email. They need to connect again afterward.

## Disconnect

**Disconnect** deletes the saved access right away and keeps mail that was already copied. For Gmail the CRM also asks Google to revoke access, unless another member has connected the same mailbox. Microsoft offers no equivalent call, so remove the app under your Microsoft account's app permissions. Reconnecting the same address does not import messages twice.

## Administrator setup

Apply migration `0049_mail_sync.sql`. The server also needs `CREDENTIALS_KEY` (at least 32 characters) and `PUBLIC_URL` set to the HTTPS address people use for the CRM. Either provider can be used alone.

Register this redirect URL with each provider, using your own address:

```
https://crm.example.com/api/mail-sync/callback
```

### Google

1. In a Google Cloud project, enable the **Gmail API**.
2. Configure the consent screen and add the scope `https://www.googleapis.com/auth/gmail.modify`.
3. Create an OAuth client of type **Web application** with the redirect URL above.
4. Store `MAIL_GOOGLE_CLIENT_ID` and `MAIL_GOOGLE_CLIENT_SECRET` as server secrets.

Google classes `gmail.modify` as a restricted scope. An **Internal** app for one Google Workspace organization avoids public verification. An external app needs Google's verification for general use, and in testing mode it is limited to listed test users whose access expires after seven days. Use a different client from the one for Gmail sending.

### Microsoft

1. In Microsoft Entra, register an app that accepts accounts in any organization and personal Microsoft accounts. A single-tenant app cannot sign in through the endpoint used here.
2. Add the redirect URL above under the **Web** platform.
3. Add the delegated Microsoft Graph permissions `User.Read`, `Mail.ReadWrite` and `offline_access`.
4. Create a client secret. Store `MAIL_MICROSOFT_CLIENT_ID` and `MAIL_MICROSOFT_CLIENT_SECRET` as server secrets, and replace the secret before it expires.

Some organizations require an administrator to approve the app first.

## Troubleshooting

| Message | What to do |
| --- | --- |
| Not connected after sign-in | Allow every requested permission, use the same browser, and finish within 10 minutes |
| Connect this account again | Access was revoked or expired, or the server's app or `CREDENTIALS_KEY` changed. Choose **Reconnect** |
| The provider refused access | Check that the Gmail API is enabled and the permissions are approved |
| The provider is limiting requests | No action needed. Sync waits and tries again |
| The provider reset the sync position | No action needed. Sync lists the mailbox again without adding copies |

## Test without a mailbox

Run `npx vitest run worker/mail-sync.test.ts`. It uses invented messages and responses and never contacts a provider.

## Provider references

- [Synchronize clients with Gmail](https://developers.google.com/workspace/gmail/api/guides/sync), [history.list](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list) and [messages.modify](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/modify)
- [Microsoft Graph message delta](https://learn.microsoft.com/en-us/graph/api/message-delta), [immutable IDs](https://learn.microsoft.com/en-us/graph/outlook-immutable-id) and [MIME content](https://learn.microsoft.com/en-us/graph/outlook-get-mime-message)
