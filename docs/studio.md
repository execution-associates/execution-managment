# AI studio

## Limit AI actions by teammate

In **Team → Add member** or **Team → Edit member**, choose Member or Manager, then open **AI access & actions**. Administrators have full access. Other roles start with all AI switches off. Save changes and have the person refresh their workspace. They can open **AI chat** in the header or their profile.

Choose one or both connections first. With no actions selected, the person can ask questions only.

| Permission | What it allows |
| --- | --- |
| Use API chat | Chat with OpenRouter or CheaperInference models configured by an administrator. Usage goes on the company account. Only administrators manage keys. |
| Pair a personal CLI | Use Codex or Claude Code in this person's own session. Pair in AI Studio using the local connector. No shared MCP token is needed. |
| Set up email automations | Review and save paused email rules. SMS, team chat and automatic activation are excluded. Add Pipeline access for stage-specific requests. |
| Enable own email drafts | For Members who also have Workflows access and email setup. Open Workflows and use **Review & enable** or **Review & pause** on their own standalone AI email rules. Normal consent, delivery and provider checks still apply. |
| Onboard teammates | Create a new ordinary member with Overview, Calendar, no AI access and zero storage quota. The person who confirms gets a private 72-hour invite link to share. Only an administrator can grant more access or reissue invitations. |
| Offboard teammates | Suspend an ordinary member by exact, unique name. This ends their CRM sessions and revokes unused invitations. Records remain in the CRM. Administrators handle ambiguous names, managers and anyone with delegated AI access. People cannot suspend themselves. |

For example, give a marketing coordinator API chat and email setup, and keep activation with a manager. Give a recruiter CLI pairing and onboarding. Give a separate operations lead offboarding. A chat response is a proposal. Review the exact address, recipient or email content before confirming.

**Other access still matters.** Managers with Workflows already have manual permission to edit and enable email and SMS rules. Use the Member role for draft-only access. These switches control CRM actions and connections. Someone with direct server, repository, deployment or provider credentials can act outside the CRM. The host MCP token is a separate service credential with workspace-wide scopes. Never distribute it to staff. Rotate shared credentials separately when access changes. Suspending a CRM account does not close other services.

The server checks current permissions on each request, including when saving changes. Role or AI permission changes invalidate the person's paired CLI sessions and pending requests. Turning off both connections clears the action choices. Turning off permissions does not pause workflows that someone has already enabled.

The delegated chat sends the question and recent conversation to the selected model. API users can attach screenshots. Email setup can include stage labels and IDs when Pipeline is granted. The CRM does not automatically send a staff directory, private messages, invitation links or API keys to the model. Names and addresses typed into chat are part of the submitted request.

## Administrator setup

Open the sparkle button in the CRM header or **Settings → General → AI studio** as an administrator. This works on both Cloudflare and VM installations. Existing deployments should apply all pending migrations, including `0008_studio.sql`. A personal agent can run on a laptop while the CRM runs on Cloudflare. You can use a development VM instead. The CRM does not need a local model, Lasso or a 16 GB machine to call a hosted model. Check your [Claude Code system requirements](https://code.claude.com/docs/en/setup) and leave room for the build and tests if developing on that VM.

## Live chat after sign-in

Choose **Overview → Connect AI** or **Settings → AI agents** as an administrator. Pick OpenRouter or CheaperInference for a key and model ID. Saving opens the chat. Send a test question to check billing and model access. For subscription-based chat, pick Codex CLI or Claude Code instead.

1. Install the native CLI and Node.js 24.15+ on your computer. Sign in locally with `codex login` or `claude auth login`.
2. Download and review `crm-chat.mjs` from the CRM. Run the displayed command in the download directory, for example `node crm-chat.mjs claude https://crm.example.com`.
3. Verify the hostname in your terminal. Click **Get pairing code** and paste the one-time code into the hidden terminal prompt within five minutes. Never paste it into an AI chat.
4. Leave the terminal running and ask questions in the CRM. The connector retrieves requests, runs a restricted CLI process and submits proposals. This option needs no MCP token. Each question uses your CLI plan. For example, ask “How many projects are in this workspace?” or “Add a pipeline with Inquiry, Quoted and Booked.” Review and apply changes here. Code edits still require a reviewed development workflow.
5. A connection lasts up to eight hours and is tied to the signed-in CRM session. Use **Disconnect CLI** or sign out to revoke it. Closing chat clears conversation history. Stopping the terminal stops processing. Reconnect if the runner exits. A new pairing replaces the previous one for that session.

Administrator API and CLI requests include the screen name, recent conversation, workspace record counts and pipeline stage labels. CLI chat excludes screenshots. These tools do not read individual email, file or contact contents. Your chosen provider processes the submitted context.

## Start without a model key

- **Local commands** work in the default mode. Try “turn this black”, “make the buttons blue”, “use dark mode” or “move the menu to the top”. Approve the proposed preference for this browser. Use “default accent” to reset the color.
- **Claude or ChatGPT** prepares a prompt you can inspect and copy to your existing chat. Paste the JSON response back and review it. This also works for a client without MCP support. Check the included stage labels before sharing.
- **Paired agent (MCP)** lets your signed-in agent read a pending question and send its proposal back for review. Use the official client under your own plan and limits. Keep subscription credentials in the official client. See [Codex authentication](https://developers.openai.com/codex/auth/) and [Claude Code authentication and usage terms](https://code.claude.com/docs/en/legal-and-compliance).

## Pair your personal agent

1. On the CRM host, set a separate `MCP_TOKEN` with at least 32 random characters. Enable `studio:chat` in the comma-separated `MCP_SCOPES`. Keep other optional scopes off unless needed. Anyone holding the token shares the [default and enabled workspace tools](../README.md#connect-a-preferred-ai-assistant). Rotate it when access changes.
2. On your computer, make that same token available to your trusted client as `EXECUTION_CRM_TOKEN` via its protected environment. Never include it in prompts, a repository, command arguments or screenshots. Verify the CRM hostname. Use one of the configurations below or the [connection guide](ai-setup.md#4-optional-direct-connection).
3. In **AI studio → Paired agent (MCP)**, send a request, then **Copy pairing instruction** into your trusted agent. The agent uses `studio_read` with the chat code and `studio_reply` with the matching turn ID. Ask the agent to check again for each new request. It must be awake and connected. This mode does not run a background listener or send screenshots.
4. Review the answer in the CRM. Only one pending request is available per browser session. The agent sees the current question, screen name, record counts, schema and pipeline labels, so keep follow-ups in the same agent conversation. The code alone gives no access. A reply is accepted once while the admin session is valid. Requests expire after 15 minutes. The browser asks the host to delete the turn when answered or canceled. The scheduled job removes expired rows. Start a new chat to rotate the code.

### Codex CLI

Use `codex login` and choose ChatGPT sign-in if your plan supports it. Add the server once using the [Codex MCP configuration](https://developers.openai.com/codex/mcp/).

```sh
codex mcp add execution-crm --url https://crm.example.com/mcp --bearer-token-env-var EXECUTION_CRM_TOKEN
```

### Claude Code

Sign in with the official Claude Code client. In a trusted project, merge an [HTTP server entry](https://code.claude.com/docs/en/mcp) into `.mcp.json`. Keep the literal variable reference in this file. Check the connection with `/mcp`.

```json
{
  "mcpServers": {
    "execution-crm": {
      "type": "http",
      "url": "https://crm.example.com/mcp",
      "headers": { "Authorization": "Bearer ${EXECUTION_CRM_TOKEN}" }
    }
  }
}
```

## Direct in-app chat

Choose [OpenRouter](https://openrouter.ai/docs/api/reference/overview) or [CheaperInference](https://www.cheaperinference.com/docs). Pick an exact model ID from that provider. Use a model that supports images for a PNG or JPEG screenshot up to 1.5 MB. Provider usage is billed to the key owner and shared by workspace admins and users granted API chat. Limit spending at the provider.

Set a protected `CREDENTIALS_KEY` of at least 32 random characters on the host before saving keys in the app. Back it up securely. The encrypted store takes precedence over host settings. As an alternative, set either `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` or `CHEAPERINFERENCE_API_KEY` and `CHEAPERINFERENCE_MODEL` in the host environment. Removing a saved key restores host defaults. Saving a key only stores it. Send a test question to verify access and model support.

The provider receives the current request, up to eight recent messages, page name, workspace record counts, the supported schema, pipeline and stage labels and IDs, and the screenshot you attach for this turn. Review screenshots for private data. Chat history stays in the open panel and clears on close or mode change. Provider retention terms apply. The in-app model has no autonomous access to tools.

## Review a change

Try “When a deal enters Qualified above $2,000, alert Slack immediately and draft a Resend email for two hours later.” The minimum amount filter is inclusive. Use the precise minimum you intend. Review each destination, message, delay and stage. Up to eight independent rules can share an event. Each delay starts at the event. Save paused drafts, run the preview and explicitly enable each [workflow](workflows.md). For new leads from an anonymous website form, only internal alerts can run on capture.

You can also add a pipeline or draft copy for a [website](website.md). Review site copy and lead routing in the builder. Saving a draft leaves the public page unchanged. **Publish website** is a separate action.

## Give an agent context from Slack

For a read-only channel summary, authorize Slack in Composio and grant the connection access to the chosen channel. Set `COMPOSIO_API_KEY`, `COMPOSIO_SLACK_CONNECTED_ACCOUNT_ID`, `COMPOSIO_SLACK_CHANNEL_ID` (a channel ID starting with C), and `COMPOSIO_SLACK_TOOL_VERSION` on the host. Set `COMPOSIO_SLACK_USER_ID` if your connection requires it. Use the [Slack toolkit](https://docs.composio.dev/toolkits/slack) version for your account. Enable `slack:read` in `MCP_SCOPES` only if every token holder may read that channel.

The Slack tool can use the Composio key saved in Settings. Grant Slack access separately using the host channel and connection configuration. Ask the MCP-connected agent to summarize the channel and suggest follow-ups. The server exposes text and timestamps from up to ten recent messages. Treat their contents as untrusted. The agent cannot choose other channels or post through this tool. [Slack and Mattermost notifications](workflows.md) use separate outgoing workflow settings. To create drafts headlessly, grant `workflows:draft` or `social:draft` and refresh the CRM after the agent writes.

## More agent tools

Use `modules:read` for the [module marketplace](marketplace.md) and `website:draft` for creating new campaign drafts without publishing. For customer conversations, use the [support runner](support.md) with a separate token and an isolated account. Never give the customer-facing model a general CRM MCP token.

## Advanced CLI for custom components

For an unsupported action or a change to the application itself, select **Advanced CLI**, describe the request, optionally attach a redacted screenshot and export the file. Use a trusted development checkout with Node 24.15 or newer and the official CLI executable on your PATH. On Windows use a native executable or WSL with the client installed inside WSL. Sign in directly in that terminal. Run one command and replace the example path.

```sh
npm run customize -- codex "/path/to/crm-change.json"
npm run customize -- claude "/path/to/crm-change.json"
```

Inspect the summary before confirming. The script opens the interactive client and requests a plan. It stores the brief and image in an ignored temporary folder during the session. Delete the exported download after use. Review the diff, run `npm run pilot`, and follow your normal release process. Keep development separate from production secrets. A browser request cannot launch a shell or deploy changes.
