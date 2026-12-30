# AI studio

## AI Studio permissions and reviews

Back up the database and apply pending migrations in filename order, including `0057_studio_agenda.sql`, `0058_studio_reviews.sql` and `0060_ai_connections.sql`, before upgrading all server processes. VM startup applies migrations automatically. Check [Studio permissions and rollout](studio-permissions.md) before enabling lookups. Review existing Team and custom role grants for contact lists, email drafts, campaigns and personal appearance. Non-admin users now need explicit grants for those features. Existing personal MCP keys do not gain tools.

## Limit AI actions by teammate

In **Team → Add member** or **Team → Edit member**, choose Member or Manager, then open **AI access & actions**. Administrators have full access. Other roles start with all AI switches off. Save changes and have the person refresh their workspace. They can open **AI chat** in the header or their profile.

Choose one or both connections first. With no actions selected, the person can ask questions only.

| Permission | What it allows |
| --- | --- |
| Use API chat | Chat using your own Refuseless, OpenRouter or CheaperInference connection, or the team connection configured by an administrator. Usage is billed to the account that owns the key. |
| Pair a personal CLI | Use Codex or Claude Code in this person's own session. Pair in AI Studio using the local connector. No shared MCP token is needed. |
| Read CRM records | Grant access separately for each section. Reading message text also requires Inbox summaries. |
| Change CRM records | Grant each action separately. Task, event, deal and social changes require matching read access. |
| Prepare lists, drafts and campaigns | Each needs its own grant. Only managers and admins can prepare campaigns. Scheduling needs another approval. |
| Schedule my agenda | Schedule a one-time email to the signed-in address. Requires Inbox, Calendar, Projects and the calendar and project read grants. |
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

Open **AI chat** and choose Refuseless, OpenRouter or CheaperInference. Administrators can also start from **Overview → Connect AI** or **Settings → AI agents**. For subscription-based chat, pick Codex CLI or Claude Code.

1. Choose **Copy chat setup instructions** and paste them into your trusted desktop agent. It checks whether your chosen app is installed and signed in. Complete any sign-in in the app. If this is unavailable, use an API connection if allowed, or ask the administrator for help.
2. When the desktop agent is ready, choose **Get pairing code**. Check the workspace address and enter the code only in the agent’s secure input. If it expires after five minutes, use **Replace code**. Never send the code in a chat or use a personal MCP key here.
3. Your agent starts the reviewed chat connector in the background on your computer. AI studio shows the connection. The agent needs the native client, Node 24.15+ and a protected input channel. If the computer disconnects, return here and pair again. The session lasts up to eight hours. Choose **Disconnect CLI** or sign out to revoke it.
4. For CRM tools inside an external client, use [Personal MCP](personal-mcp.md) instead. The two connections have separate permissions.

Administrator API and CLI requests include the screen name, recent conversation, workspace record counts and pipeline stage labels. CLI chat excludes screenshots. Refuseless can also request permitted CRM records when **Use permitted CRM records in replies** is checked. This starts on for people with read grants. The model can receive matching contact details, personal message excerpts or file metadata within those grants. Studio file lookups exclude contents and share links. Turning off lookups clears the conversation. Your chosen provider processes the submitted context.

## Start without a model key

- **Local commands** work in the default mode. Try “turn this black”, “make the buttons blue”, “use dark mode” or “move the menu to the top”. Approve the proposed preference for this browser. Use “default accent” to reset the color.
- **Claude or ChatGPT** prepares a prompt you can inspect and copy to your existing chat. Paste the JSON response back and review it. This also works for a client without MCP support. Check the included stage labels before sharing.
- **Paired agent (MCP)** lets your signed-in agent read a pending question and send its proposal back for review. Use the official client under your own plan and limits. Keep subscription credentials in the official client. See [Codex authentication](https://developers.openai.com/codex/auth/) and [Claude Code authentication and usage terms](https://code.claude.com/docs/en/legal-and-compliance).

## Shared service pairing for administrators

1. On the CRM host, set a separate `MCP_TOKEN` with at least 32 random characters. Enable `studio:chat` in the comma-separated `MCP_SCOPES`. Keep other optional scopes off unless needed. Anyone holding the token shares the [default and enabled workspace tools](../README.md#connect-a-preferred-ai-assistant). Rotate it when access changes.
2. On your computer, make that same token available to your trusted client as `EXECUTION_CRM_TOKEN` via its protected environment. Never include it in prompts, a repository, command arguments or screenshots. Verify the CRM hostname. Use one of the configurations below or the [connection guide](ai-setup.md#4-optional-direct-connection).
3. In **AI studio → Paired agent (MCP)**, send a request, then **Copy pairing instruction** into your trusted agent. The agent uses `studio_read` with the chat code and `studio_reply` with the matching turn ID. Ask the agent to check again for each new request. It must be awake and connected. This mode does not run a background listener or send screenshots.
4. Review the answer in the CRM. Only one pending request is available per browser session. The agent sees the current question, screen name, record counts, schema and pipeline labels, so keep follow-ups in the same agent conversation. The code alone gives no access. A reply is accepted once while the admin session is valid. Requests expire after 15 minutes. The browser asks the host to delete the turn when answered or canceled. The scheduled job removes expired rows. Start a new chat to rotate the code.

Use a client with a protected bearer credential field. If it is unavailable, choose one of the options in **Connect AI**. Members who need tools in their own assistant should follow the personal connection instructions.

## Direct in-app chat

Choose **Just me** for a personal API key. It takes priority for your requests to that provider. Administrators can choose **Whole team** for shared billing and manage access in **Team → AI access & actions → Use API chat**. Background services such as support, voice and workflow playbooks use the shared configuration. Existing saved keys remain team connections.

Enter the key and choose **Load models** to populate the model dropdown, then choose a model and save. When you reopen **Manage connection**, the list loads with the saved key and you can switch models without entering the key again. Use a custom model ID if your model is missing or the list is unavailable. Use a model that supports images for a PNG or JPEG screenshot up to 1.5 MB. Send a test question to check access and billing.

Set a protected `CREDENTIALS_KEY` of at least 32 random characters on the host before saving keys in the app. Back it up securely. The encrypted team settings take precedence over host settings. For host defaults, use `REFUSELESS_API_KEY` and `REFUSELESS_MODEL`, `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` or `CHEAPERINFERENCE_API_KEY` and `CHEAPERINFERENCE_MODEL`. Disconnecting a personal key returns you to the team connection when one is available. Disconnecting a saved team connection restores its host defaults.

The provider receives the current request, up to eight recent messages, page name, workspace record counts, the supported schema, pipeline and stage labels and IDs, and the screenshot you attach for this turn. Review screenshots for private data. Chat history stays in the open panel and clears on close or mode change. Provider retention terms apply. Live lookups allow up to three rounds of five read requests per question. Saving a proposed change requires a separate review. A personal agenda requires approval before scheduling and refreshes your calendar and task details at delivery.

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

### Giving everyone API chat

In **Connect AI**, choose a provider and **Whole team**. Existing keys can load models without entering the key again. Check the access count before saving. If anyone is excluded, administrators can review names and explicitly enable **API chat** for everyone in one save. This permits all shared chat providers and any AI actions already granted. Named custom roles shown in the confirmation also enable API chat for future assignees. Inactive accounts stay inactive. For more limited access leave the box clear and manage grants individually in **Team**. A personal connection only overrides that person's chat for that provider.
