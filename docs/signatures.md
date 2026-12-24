# Signatures

Send a PDF or Word document from Files, have each person sign in a browser without a CRM account, and get one completed copy with a record of who signed and when.

This page is not legal advice. The flow is designed around the US ESIGN Act and UETA. Some documents, such as wills, some family and court papers, and certain notices, cannot be signed this way. Ask a lawyer whether an electronic signature suits your document and location.

## Send a document

1. In **Files**, open **More actions** on a `.pdf` or `.docx` file and choose **Request signatures**. The CRM makes its own fixed PDF copy. Later edits to the original do not affect it.
2. Read the copy. Add up to 10 signers by name and email, from Contacts, or with **Add me** when you sign too. Each needs a different email address.
3. Turn on **Sign in this order** to email each person after the one before has signed. Otherwise everyone is emailed at once.
4. Choose a signer and a field (**Signature**, **Name**, **Title** or **Date signed**), then click the page. Drag a field to move it, use the corner to resize it, or use the arrow keys. Every signer needs a signature field.
5. Add a message, choose how long links last, and link a contact or deal. The draft saves by itself.
6. Choose **Review and send**, check the names and addresses, then **Send now**. After this the document, signers and fields cannot change. To correct something, cancel and start again.

**Files → Signatures** lists your requests and those shared with the team. Open one to see progress, send a reminder, cancel, or read the record. A linked deal or contact also shows the request.

## Which files work

- **PDF** gives signers your exact pages. The CRM keeps the file byte for byte, except that filled form fields are turned into plain text. It refuses files with a password, an interactive XFA form or an existing digital signature.
- **Word (.docx)**, including documents written in the CRM, is converted to PDF on your server. Numbered clauses, headings, tables, tabs, signature lines, headers, footers, page numbers and inline pictures are kept. Fonts are replaced with matching free ones, so **line and page breaks can differ from Word**. Always read the copy before sending. For Word’s own layout, choose **Save as PDF** in Word and upload that.
- The CRM refuses a Word file rather than leave something out. This covers tracked changes, footnotes, text boxes, watermarks, floating pictures, equations, columns, nested tables and right-to-left or East Asian text. Accept or reject tracked changes, or use a PDF.

Documents can be up to 10 MiB and 200 pages.

## What a signer sees

The email has a private link to a page that works on a phone or computer. The signer agrees to sign electronically after reading what that means, reads the whole document, types or draws a signature, fills in their fields and chooses **Sign document**. They can download the document first, or decline and give a reason.

- Links go only to the signer’s own email address. The CRM never shows a link to the sender, the team or another signer.
- A link stops working for signing when the request is signed, declined, cancelled or expired.
- Opening a link changes nothing until the page itself loads, so mail scanners cannot sign.
- Anyone who can read the signer’s email can use the link. For higher-risk documents, confirm by phone or use a service with identity checks.

## The finished copy

When the last person signs, the CRM adds the signatures and a **Signature record** to the document, saves it in the sender’s Files as `<title> (signed).pdf`, and emails it to every signer and the sender. Copies over 10 MiB go as a link instead. Signers can also download it from their link for 30 days.

The record lists each signer’s name, email, the times they opened, agreed and signed, their IP address and browser, and the SHA-256 fingerprints of the document they saw and the file it came from. The CRM page also shows the fingerprint of the finished copy. **Check stored copies** compares the stored files with those fingerprints.

The finished copy cannot be edited or removed in Files. The CRM checks the fingerprint each time it shows, signs or sends a document, and stops if it does not match. The PDF does not carry a certificate-based digital signature, so PDF readers show no signature panel.

## Access

- **Files** access is needed to prepare documents. **Inbox** access is also needed to send, because sending emails people outside the team.
- Drafts are visible only to their creator. Sent requests are visible to their creator, or to everyone with Files access when shared.
- Only the creator can send, remind or cancel. An administrator can also cancel a shared request.
- Each person can send up to 60 signing emails an hour.

## Set up

1. Apply migration `0044_signatures.sql` on Cloudflare before publishing. A VM applies it on startup. Deploy the server and web files together, since the server reads fonts from the web files.
2. Set `PUBLIC_URL` to the HTTPS address of the CRM and connect Cloudflare Email as described in [Mail setup](mail-setup.md). Requests come from the sender’s own address when it belongs to `INBOX_SEND_DOMAIN`, otherwise from `EMAIL_FROM`.
3. On Cloudflare, use the Workers Paid plan. Converting and finishing a document takes more processor time than the free plan allows.
4. Keep the scheduled job running. It expires requests, retries mail the provider refused, and finishes a document if the server stopped partway.
5. On a VM behind a proxy, set `WEBSITE_PROXY_ADDRESS` to the proxy’s address, and make the proxy overwrite `X-Real-IP`. Without it the record says the IP address was not recorded, because the server only sees the proxy.

Mail that may or may not have been delivered is never resent automatically. The request shows it as unconfirmed, and you can send a reminder.

The sample workspace shows two made-up records and does not send. The hosted demo has no mail connection, so documents can be prepared there but not sent.

## API

Signed-in members use `/api/signatures`:

- `GET /api/signatures` lists requests, with optional `deal`, `contact` and `before` filters.
- `POST /api/signatures` with `{"fileId":"…"}` creates a draft.
- `GET /api/signatures/<id>` returns one request. Add `/document` for the fixed copy or `/signed` for the finished one.
- `POST /api/signatures/<id>` takes an `action` of `save`, `send`, `remind`, `cancel`, `discard` or `verify`. `save` and `send` need the current `revision`.

The public page uses `POST /api/sign` with the private link’s token.

## Use an AI app

An agent [signed in as you](personal-mcp.md) or using a personal key can do everything on this page that you can: list, read, prepare, edit, discard, send, remind, cancel and check. The tools call the same server code, so the same access rules and limits apply. The record notes when a connected AI app sent or cancelled a request.

Sending, reminding and cancelling take effect at once, without a second approval in the CRM. A signed-in agent has them whenever you do. Administrators’ keys include those three tools. For other keys, an administrator selects them under **Team → MCP access** or in a custom role. An AI app can never sign for someone or see a signing link.

## Check locally

Run `npx vitest run worker/signatures.test.mjs worker/docx-pdf.test.mjs` for the signing rules on SQLite and local D1 and R2, and for Word conversion. After `npm run build`, run `node scripts/pilot-signatures.mjs` to send a made-up contract to made-up signers through a local outbox. Set `CRM_E2E_TARGET=cloudflare` to run the same journey on the local Workers runtime.

`scripts/build-fonts.py` rebuilds the fonts in `public/fonts`.
