# Customer support channels

Start with a dedicated support address, phone number or Facebook Page. Keep replies in review while testing. Use your own test accounts and check what your model receives before opening a channel to customers. A support conversation does not establish marketing consent.

Configure the host values below on the [Worker](cloudflare.md) or [VM](vm.md). Store secrets as Worker secrets or in a protected VM environment file. Keep them out of repositories, agent prompts, screenshots and public site code. Restart or redeploy after changing host configuration. A configured channel still needs a working provider connection and a successful delivery test.

## Facebook Page Messenger

1. Follow [Meta's Messenger setup](https://developers.facebook.com/docs/messenger-platform/getting-started/quick-start/) for a Facebook Page you manage. Obtain a Page access token with the messaging permissions your app requires. Check live mode, app review and permission access before inviting customers.
2. Set `META_PAGE_ID` to the numeric Page ID. Set the secrets `META_APP_SECRET` and `META_PAGE_TOKEN` from Meta. Generate a separate random `META_VERIFY_TOKEN` of 32–64 URL-safe characters. Avoid logging query strings on this callback because Meta sends the verification token in the verification URL.
3. Register `https://crm.example.org/api/support/meta` as the callback, using your public CRM hostname. Supply the same verification token to Meta. Subscribe the Page to the `messages` field.
4. Message the Page from a separate test account. Confirm that one message arrives and that a reply reaches the original sender. Disclose when a bot is responding and tell customers how to reach a person.

The callback verifies the subscription challenge and checks the HMAC SHA-256 signature against the original POST body. Only text events addressed to the configured Page enter support. Echoes, read receipts, messages without text and events older than 24 hours are ignored. The [Send API](https://www.postman.com/meta/messenger-platform-api/request/0mu35la/text-message) uses [Graph API v25.0](https://developers.facebook.com/docs/graph-api/changelog/versions/) with the Page-scoped sender ID. Reply within [Meta's standard messaging window](https://developers.facebook.com/docs/messenger-platform/send-messages/). This connection covers one Facebook Page. Instagram Direct and WhatsApp require separate integrations.

## Twilio SMS

1. Follow the [inbound SMS instructions](../DEPLOYMENT.md) to connect a dedicated two-way Twilio number, its API credentials, its separate webhook authentication token and an active Inbox member. Set `TWILIO_FROM` to the exact number and `TWILIO_INBOX_EMAIL` to the member's work email.
2. Set `SUPPORT_SMS_ENABLED=true` on the host to share eligible inbound texts from that number with support. Leave it unset to keep ordinary texts in Inbox only.
3. Configure Twilio to POST incoming SMS to `https://crm.example.org/api/twilio/inbound`. Verify a normal text appears in Inbox and support. Reply to a test number you control and check the sender.

Twilio signatures, account, destination and inbox access are verified before handoff. Carrier keywords, opt-outs, self-messages and media messages are skipped. Support replies use the same Twilio number even if a Messaging Service is configured for other workflows. Replies allow up to 1,600 characters. Provider fees and segmentation apply. TextLink does not feed this two-way channel.

## Cloudflare Email

1. Create an active Inbox member dedicated to customer support. Configure receiving and sending using the [email deployment instructions](../DEPLOYMENT.md). Workers receive routed email directly. VMs use the signed email relay.
2. Set `SUPPORT_INBOX_EMAIL` to that member's exact work address, for example `support@example.org`. Set `INBOX_SEND_DOMAIN` to its verified domain, for example `example.org`. Other member mailboxes stay separate.
3. From an unrelated address, send a short plain-text question with matching envelope and From addresses. Review the draft, verify the destination and approve a test response. Confirm that the reply comes from the support address.

Support uses the subject and plain text, capped at 3,000 characters combined. Attachments stay in the original inbox. Messages over 256 KiB, ambiguous senders, Reply-To overrides, mailing lists and common automated replies are excluded. Forwarders and some email providers rewrite envelope senders, so some legitimate messages may appear only in Inbox. The relay authenticates the transport and cannot prove the customer's identity. Email drafts always require human review, even when automatic replies are enabled. Verify identity separately for sensitive requests. Replies use Cloudflare Email and a fixed support subject. Check the support conversation for sent replies.

## Delivery and privacy

The support queue is a separate copy of eligible customer text. Treat it as sensitive, especially when selecting an external model or connecting a local agent. Avoid collecting credentials or payment information in chat. The normal email and SMS inboxes still receive messages if the support handoff fails. Monitor server logs for a generic queue error and check the inbox directly if a question is missing. Email and SMS opt-outs are checked again before sending. If the provider's response is unclear, inspect its delivery history before sending another reply.
