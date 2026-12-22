# Inbox, contacts and attachments

See [Mail setup](mail-setup.md) for the installable app, device alerts, aliases and groups, personal recovery, drafts, HTML compose, Trash and historical imports.

Set up the [Cloudflare sending domain and mail routing](../DEPLOYMENT.md) first. The Inbox uses the signed-in member’s address. Each email has one **To** address and can add people in **Cc** and **Bcc**, up to 20 recipients in total. Plain-text sends, replies and forwards all use the same limit of 20 attempts per member per rolling hour. Cloudflare’s account limits also apply.

## Gmail sending

Admins can [connect Gmail](direct-connections.md#send-with-gmail) using send-only OAuth or an eligible app password. Choose **Send with** in a new message to send plain text to one recipient. Replies go to Gmail. Mailbox history stays in Google.

## Read and forward

1. **Inbox** shows received mail and texts. The number beside Inbox counts unread messages. Use the filter next to search to see only read or unread items, or switch to **Email** or **Texts**. Use **Sent** for outbound messages and **Inbox & sent** for both directions. Search covers addresses, subjects and the stored text preview. On smaller screens, open **Mail folders** for folders, imported labels, device alerts, signatures and connection settings.
2. Select a conversation to read the latest matching message. Opening it marks that message read and loads its original automatically when available. The preview stays visible while the email loads. **Mark unread** returns you to the list. Use **Show plain text** or **Show HTML** to switch views when available. The formatted view keeps basic headings, emphasis, lists, tables and web links. It strips sender styles, forms and scripts, skips images and displays link destinations. Check a link’s host before opening it.
3. Choose a file by name to download an attachment. **Original email** downloads the entire `.eml` file. Treat attachments as untrusted. The app does not scan their contents for malware.
4. **Reply** uses the sender’s Reply-To address when present. **Forward** opens an editable quote with an empty recipient. Open the full email first to forward the full text and choose from its attachments. Otherwise the quote uses the preview. Review the quote and add the files you intend to share. Forwarding never includes files automatically. Long quotes are shortened to leave room for your note.
5. **Reply all** appears on a sent message with Cc recipients, and on a received message after you open the full email. The original sender goes in To and the other visible recipients go in Cc. You are left out, and Bcc recipients are never copied.
6. With Contacts access, type part of a name, company or address in To, Cc or Bcc to see suggestions. You can also use the contact button on a matching message to open that person’s record. A reply or forward never changes a contact’s marketing consent. Workflow opt-outs still apply only to automated messages.

## Writing in the Inbox

**Reply**, **Reply all** and **Forward** open under the message. Expand the recipient line to edit the addresses and subject. **Compose** opens the editor in the reading pane. **Pop out** opens the same editor over the inbox. Use **Return to Inbox pane** to put it back. **Minimize draft** lets you check another conversation and **Resume draft** brings your work back. One draft stays open at a time. Before leaving Inbox or reloading, use **Save draft** to keep the text. Attachments need to be added again when reopening a saved draft.

## Conversations

The message list groups email by subject, ignoring `Re:` and `Fwd:` prefixes, and by the other person in the exchange. It groups texts by number. A row shows the newest message and how many messages the conversation has. Expand **Conversation** below the current message to switch between messages. The reader starts at the top on each selection. Expand the recipient line to see addresses and the contact shortcut. Older messages from other pages are included. Conversations only ever contain messages from your own mailbox.

Replies to received email carry the original’s `In-Reply-To` and `References` headers. Recipients’ mail apps then keep the thread together. The server reads these headers from the stored original. If the original is unavailable, the reply is sent without them.

## Cc, Bcc and privacy

Choose **Add Cc or Bcc** in the composer and separate addresses with commas. Everyone on the email can see To and Cc. Bcc recipients receive the message, but no header lists them. Bcc addresses appear only in your own Sent copy, which nobody else in the workspace can open. They are never added to a Reply all or quoted in a forward. An invalid, repeated or excess address blocks the whole send, with a message naming the problem. The Inbox never silently drops a recipient. Cc and Bcc require a sending provider that supports them. Cloudflare Email Sending does. If the provider cannot carry them, the send is refused and nothing is delivered.

## Signature

Choose **Email signature** in the sidebar or the **Mail folders** menu. You can also choose **Add signature** or **Edit signature** beside Message while composing. Saving updates your current draft and future messages. An individually edited footer stays intact. Each member can save one plain-text signature of up to 1,000 characters. New messages, replies and forwards start with it below a standard `-- ` line. Clear it and save to stop adding it. In the sample workspace a signature is saved only in this browser. On a hosted workspace, saving a signature requires migration `0025_mail.sql`.

Received mail can be up to 20 MiB and counts against the recipient’s storage quota. Very large or complex messages may have a limited preview. The browser limits formatted HTML and plain text to 512 Ki characters each and falls back to text for deeply nested or complex HTML. If parsing fails, download the original.

## Attach files to outgoing email

Members with **Files** access can choose **Attach files** to pick from their device or **Choose from Files** to attach a private or shared workspace file. When forwarding a fully opened message, use **Add original or saved file** to select an incoming attachment. Check the file names before sending. Click a selected file to remove it. The combined limit is **8 files and 10 MiB**.

Pressing **Send email** saves new attachments privately in Files, including attachments selected from received mail. They consume storage even if delivery fails. Reusing a file already in Files avoids another upload. Sent copies reference these files. Deleting a file or losing access removes its availability from Sent. The recipient keeps the copy already sent to them. In the sample workspace, add test files in Files first.

The sender uses the same Cloudflare attachment format on [Workers](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/) and [REST](https://developers.cloudflare.com/email-service/api/send-emails/rest-api/). When retrying the unchanged draft in the same composer, the browser reuses uploaded file IDs and the request ID. If delivery is uncertain, check Cloudflare Email Activity before starting a new draft.

## Test without external delivery

Run `npx vitest run worker/mail worker/providers worker/platform` for provider, scoping, retry, Cc/Bcc, threading and signature tests. With a Playwright Chromium headless shell installed, run `node scripts/pilot-inbox.mjs` to exercise an HTML email, a download, forwarding, private uploads and a retry in a browser. Set `CHROME_PATH` if needed. The pilot intercepts all network requests.
