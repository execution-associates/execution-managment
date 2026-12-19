# Inbox, contacts and attachments

Set up the [Cloudflare sending domain and mail routing](../DEPLOYMENT.md) first. The Inbox uses the signed-in member’s address and accepts one recipient per message. Plain-text sends, replies and forwards all use the same limit of 20 attempts per member per rolling hour. Cloudflare’s account limits also apply.

## Read and forward

1. Choose **Inbox → Email**, then select a message. Search covers addresses, subjects and the stored text preview. The message list also includes sent messages. Choose **Incoming** to focus on received mail.
2. Select **Read full email & attachments** for a received message with an original. The browser reads your private email file on demand. Use **Show plain text** or **Show HTML** to switch views when available. The formatted view keeps basic headings, emphasis, lists, tables and web links. It strips sender styles, forms and scripts, skips images and displays link destinations. Check a link’s host before opening it.
3. Choose a file by name to download an attachment. **Original email** downloads the entire `.eml` file. Treat attachments as untrusted. The app does not scan their contents for malware.
4. **Reply** uses the sender’s Reply-To address when present. **Forward** opens an editable quote with an empty recipient. Open the full email first to forward the full text and choose from its attachments. Otherwise the quote uses the preview. Review the quote and add the files you intend to share. Forwarding never includes files automatically. Long quotes are shortened to leave room for your note.
5. With Contacts access, choose a suggested address in **To** or use the contact button on a matching message to open that person’s record. A reply or forward never changes a contact’s marketing consent.

Incoming mail can be up to 20 MiB and counts against the recipient’s storage quota. Very large or complex messages may have a limited preview. The browser limits formatted HTML and plain text to 512 Ki characters each and falls back to text for deeply nested or complex HTML. If parsing fails, download the original.

## Attach files to outgoing email

Members with **Files** access can choose **Attach files** to pick from their device or **Choose from Files** to attach a private or shared workspace file. When forwarding a fully opened message, use **Add original or saved file** to select an incoming attachment. Check the file names before sending. Click a selected file to remove it. The combined limit is **8 files and 10 MiB**.

Pressing **Send email** saves new attachments privately in Files, including attachments selected from received mail. They consume storage even if delivery fails. Reusing a file already in Files avoids another upload. Sent copies reference these files. Deleting a file or losing access removes its availability from Sent. The recipient keeps the copy already sent to them. In the sample workspace, add test files in Files first.

The sender uses the same Cloudflare attachment format on [Workers](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/) and [REST](https://developers.cloudflare.com/email-service/api/send-emails/rest-api/). When retrying the unchanged draft in the same composer, the browser reuses uploaded file IDs and the request ID. If delivery is uncertain, check Cloudflare Email Activity before starting a new draft.

## Test without external delivery

Run `npx vitest run worker/mail worker/providers worker/platform` for provider, scoping and retry tests. With a Playwright Chromium headless shell installed, run `node scripts/pilot-inbox.mjs` to exercise an HTML email, a download, forwarding, private uploads and a retry in a browser. Set `CHROME_PATH` if needed. The pilot intercepts all network requests.
