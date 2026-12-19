# Customer support

Apply migrations through `0017_support_practice.sql`. As an administrator, open **Settings → General → Customer support → Chatbot setup**. All channels start disabled. Use **Team only** to handle requests manually without an AI provider.

Open **Voice setup** for [website speech controls or inbound phone support](voice-agents.md). Phone service requires migration `0019_voice.sql`, an API model and separate activation.

## Train and test your chatbot

1. Give the assistant a name. Choose a reply engine. You can leave every customer channel off while testing.
2. Write the goal in your own words, or choose a starter and edit it. Add public business facts such as opening hours, services, booking links, tone and limits on promises. Define situations for a person to handle, such as refunds or urgent complaints.
3. Select **Add question** to teach up to eight example answers. For example, pair “Do you take walk-ins?” with “Please use our booking page to reserve a time.” Update or remove an answer when a policy changes. Leave out passwords, secrets and personal details.
4. Choose **Latest customer message only**, the default for new installations, or let AI see up to eight recent customer and AI messages from that conversation. Team replies, messages received while paused, and messages from earlier settings revisions stay out of context.
5. Enter a fictional example under **Practice privately** and click **Test reply**. Try a simple question, a question the facts cannot answer and a request for a refund. Check the proposed reply or handoff and adjust the guidance. A gateway test uses the current edits without saving them. For CLI tests, first save **Local CLI** as the engine and start the dedicated runner. It checks live work before practice questions.
6. Select a channel and choose its AI access below. Save the settings. Start with drafts and review the first real conversations before allowing automatic replies.

The assistant uses these examples as guidance on each request. It does not fine-tune a model or learn from staff replies. Handoff instructions depend on model judgment. For a direct handoff, a customer can send **human** as a separate message. An administrator can pause AI, take over or resume it on the next incoming message.

Practice sends only your example and chatbot guidance to the selected engine. It never creates a customer conversation or delivers a message. Provider usage fees may apply. Each installation allows 20 tests per 15 minutes. CLI practice holds one test per administrator session, expires it after three minutes and removes expired rows on the scheduled job. Saving settings clears pending tests. If the CLI fails, it may return a handoff.

## Set channel access

- **Team only** keeps the channel in the support desk and sends no messages to AI. Newly enabled channels start here. Changing the engine resets every channel to team only.
- **AI drafts for review** gives the engine the selected conversation context and your guidance. Review, edit or dismiss each draft. A human reply pauses automation for that conversation.
- **Send automatically** allows AI to reply directly on the selected website, SMS or Messenger channel. Add business information or an approved answer first. Email always requires human review. A provider timeout or uncertain result requires manual follow-up. Check provider history before resending.

Upgrades preserve existing channel behavior. An older global automatic setting maps to automatic on enabled web, SMS and Messenger channels. Other previously AI-enabled channels use drafts. Existing installations keep recent-message context until you change it.

For **Website**, save and open the copied chat link in a guest window. The built-in website and landing pages gain a **Chat with us** link. For a custom site, link to `https://crm.example.org/support`. The link opens a standalone page.

For Facebook Page Messenger, a dedicated Twilio number or a Cloudflare Email support inbox, follow the [channel setup guide](support-channels.md). Review provider access, consent, opt-outs and spending limits before enabling each channel. Administrators can read the selected support messages. Use a dedicated inbox and inform its owner.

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

- The selected model or CLI receives your guidance and the selected message context, including any personal data people type. It receives no CRM tools or credentials from the support API. Review the provider's data handling and disclose AI processing to customers. For sensitive cases use a person and verify identity separately.
- Each channel has separate conversations. Web chat uses a random per-tab credential. Keep the tab open to receive replies. New chat abandons access to the old session. A new message from the same number or email continues that channel's history. Avoid including sensitive account data.
- The desk lists 50 recent conversations with up to 30 messages each. Inactive threads and delivery receipts expire after 30 days through the scheduled job. Mailbox originals, backups and provider records follow their own retention settings.
- Every 15 minutes, chat accepts up to 24 messages per IP or external sender and 240 per channel. Outbound caps are 60 per external channel and 10 for email per interval. Add edge rate limits and model spending limits before going public. On a VM follow the trusted proxy instructions in [website setup](website.md).
- The app never attempts to resend an uncertain delivery automatically. A disabled or offline channel may require checking the provider's original inbox.
