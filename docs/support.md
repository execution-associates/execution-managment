# Customer support

Apply the database migrations through 0014 and open **Settings → General → Customer support → Chatbot setup** as an administrator. All channels start disabled. You can use the desk with human replies alone.

1. Turn on **Website chat**, save and open the copied chat link in a guest window. The built-in website and landing pages gain a **Chat with us** link. For a custom site add a link to `https://crm.example.org/support`. The link opens a standalone page. There is no cross-site iframe or third-party script.
2. Send a test question. In **Conversations** reply as a person, then resume automation when ready. Typing **human** pauses the assistant for that conversation. The administrator can also pause it directly.
3. For Facebook Page Messenger, a dedicated Twilio number or a Cloudflare Email support inbox, follow the [channel setup guide](support-channels.md). Review provider access, consent, opt-outs and spending limits before enabling each channel. This desk gives administrators access to the selected support messages. Use a dedicated inbox and inform its owner.
4. Add public business information, service hours, a booking link, limits on promises and reasons to hand off. Keep credentials and customer-specific facts out of the instructions. Select an engine and leave automatic replies off while evaluating drafts. Test uncertain questions, customer requests for a human and multiple messages in succession.
5. Turn on automatic replies only when ready. This applies across enabled web, SMS and Messenger channels. Email drafts always need approval. Human replies pause the assistant. A provider timeout or uncertain result requires manual follow-up. Check provider history before resending.

## Choose the engine

**OpenRouter or CheaperInference** uses the key saved in AI studio and its configured model unless overridden here. The installation's minute job handles up to four conversations per run. Allow a minute or longer. A new message supersedes pending generation. Saving a new configuration cancels waiting jobs so existing transcripts are never silently handed to a new model. An external delivery already started may still finish.

**CLI** can run on another computer even for a Cloudflare installation. Use an isolated, low-privilege account with no access to company repositories, tools, agent services or production secrets. Install a current native [Codex CLI](https://developers.openai.com/codex/cli/reference/) or [Claude Code](https://code.claude.com/docs/en/cli-reference) and sign in directly under that account. Verify your provider plan permits unattended use. Use Linux or WSL if Windows only has npm command shims. Configure a new random `SUPPORT_TOKEN` of at least 32 characters in the CRM host and the runner's protected environment. Never reuse the admin or MCP token. Set `CRM_URL` on the runner to the HTTPS CRM origin.

From a trusted checkout with Node 24.15 or newer, start one of these commands.

```sh
npm run support:cli -- codex
npm run support:cli -- claude
```

Append `--once` for one check. The process must remain running for ongoing service. A supervisor can restart it after a connection failure. The token allows a runner to claim customer conversations and supply replies when CLI mode is active. Rotate it if compromised. The runner uses a fresh temporary directory and pipes each request through stdin. It restricts client tools and environment variables. These switches depend on the CLI version and do not provide OS isolation. Never use a privileged everyday coding agent for unattended customer input. Client startup failures hand the question to a person. Stale generation claims expire after three minutes.

## Privacy and limits

- The selected model or CLI receives the instructions and up to eight recent visible messages, including any personal data people type. It receives no CRM tools or credentials from the support API. Review the provider's data handling and disclose AI processing to customers. For sensitive cases use a person and verify identity separately.
- Each channel has separate conversations. Web chat uses a random per-tab credential. Keep the tab open to receive replies. New chat abandons access to the old session. A new message from the same number or email continues that channel's history. Avoid including sensitive account data.
- The desk lists 50 recent conversations with up to 30 messages each. Inactive threads and delivery receipts expire after 30 days through the scheduled job. Mailbox originals, backups and provider records follow their own retention settings.
- Every 15 minutes, chat accepts up to 24 messages per IP or external sender and 240 per channel. Outbound caps are 60 per external channel and 10 for email per interval. Add edge rate limits and model spending limits before going public. On a VM follow the trusted proxy instructions in [website setup](website.md).
- The app never attempts to resend an uncertain delivery automatically. A disabled or offline channel may require checking the provider's original inbox.
