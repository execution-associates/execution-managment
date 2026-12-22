# Give each person their own MCP access

For [optional Finance](finance.md), grant `finance_summary` separately from checkout and reporting permissions. It requires current Finance access, returns totals in cents and cannot make changes.

The **Integrations** read permission grants `integration_setup` for [connection guidance](direct-connections.md). It exposes setup steps and field names only. It cannot view credentials, save a key or publish.

Use this when teammates already work in an AI app that supports remote MCP over Streamable HTTP with a bearer token. Everyone connects to the same URL. Each account has its own key. No local CLI, model subscription on the host or shared company API key is required for this connection.

## Connect from your profile

1. Open **Profile → Personal MCP** in the workspace you want to use. If tools are missing, ask your admin to grant them under **Team → MCP access**. If you already have a key, keep it. Only create a new key if you need one. Replacing a key disconnects all its previous clients.
2. Select your app or let your desktop agent detect it. Choose **Copy connection instructions**. Paste those instructions into the assistant. If the workspace differs from the one you mentioned, confirm the correct address once. Enter your existing key only in the private input for that workspace.
3. **Check key** tests the current profile on this host with a read-only tool listing. The field clears immediately. A verified key alone does not mean your client is connected. Confirm the tool names in your app. If the desktop agent lacks private input, use a compatible app's remote MCP connection screen with the exact URL, Streamable HTTP and Bearer credentials.
4. To chat inside the CRM instead, use **AI studio → Connect AI → Codex CLI** or **Claude Code**. This uses a separate, short-lived pairing code. Ask for **Pair a personal CLI** if the option is missing.

## Desktop agent behavior

The browser cannot inspect installed software. A trusted local desktop agent can verify the released `public/crm-mcp.mjs` helper and run it with Node 24.15+ for standalone native Codex or Claude Code. T3-managed agent connections use T3's protected MCP settings instead. The helper checks CLI availability, verifies the server and tool list without calling any business tool, stores the key in Windows current-user protection, macOS Keychain or Linux Secret Service, and registers an individually named user-level stdio connector. Only use this option on your own account. Other projects using that client can access its registered tools. The client may require a refresh. A new connection adds a separate server, never overwrites another workspace, and does not sign you in to an AI subscription.

The desktop agent should report any failure without exposing credential contents. Use the app’s sign-in screen, unlock its credential store or use a protected remote MCP field if the native client is missing. A missing module, revoked key or empty tool list needs a permissions check, never a shared token. Remove old registrations from the app and revoke the key in Profile when retiring the connection. The helper’s protected local files live under `~/.execution-managment/<server-name>`.

## Admin setup

1. Open **Team → MCP access**, choose the member and select the individual tools their AI needs. Click **Save permissions**. Even an admin starts with zero personal tools. A member can use the tools for a module only if they also have that module. Website and team requests are independent delegations. The two analytics tools require administrator status.
2. Have the member open **Profile → Personal MCP** from their avatar, copy the endpoint and create a key. Only the member can issue their key. The app displays it once and retains a hash. Put it in the client's secure bearer credential field. Never put it in a prompt or a URL. Use HTTPS outside loopback. Use a client that supports custom bearer credentials, as an OAuth-only client cannot connect this way.
3. Have the AI list tools. No business data needs to be opened for verification. Changes apply on the next request, even when a client caches the list. Refresh the list if new tools are missing.
4. For existing installations, inventory integrations using the host's shared token. When ready, click **Disable shared token** under **Team → MCP access**. This disconnects shared integrations, including shared Studio MCP pairing. Remove the secret from the host to retire it permanently. The admin setup prompt that uses `workspace_context` and `propose_onboarding` requires the shared service connection. Personal keys never receive those tools.

Keep built-in API chat and CLI permissions off in **Team → Edit member** for members who only use external MCP. Administrators still control the deployment through the admin UI. Personal MCP controls only calls made with a personal key. A shared token, browser session, host shell, source repository, independent integration or database account has its own permissions.

## What to grant

| If someone needs to | Give their AI |
| --- | --- |
| Find customers without opening private notes | Search names and companies. Add contact details only when necessary. |
| Prepare email automations | Workflows module and paused email drafts. Add pipeline names to use stage filters. Another step in the CRM enables automation. |
| Manage assigned tasks | Project names, list tasks, create tasks and complete their own tasks. Each is independent. |
| Triage email | List message senders and subjects. Body access requires a second grant. Neither permits sending or downloading attachments. |
| Work on the website | Read drafts, create unpublished landing pages or edit draft text and colors. Editing requires the current revision. Publishing, lead routing, form submissions and site code stay outside MCP. |
| Help hire staff | Request invitations. A pending request appears under the requesting member's **Profile → Personal MCP**. They confirm there and privately deliver the invitation. New accounts start with Overview and Calendar. |
| Handle departures | Request suspensions. The requesting member must confirm the exact ordinary member in their profile. The tool cannot suspend the requester, managers, admins or people with built-in agent access. |

**Read**, **Write** and **Review** identify different permissions. A write returns a receipt, such as an ID and status. It does not grant a record read. Writes can still reveal whether a matching record exists. Moving a deal can trigger its configured workflows. Social posts stay unscheduled. The files tool only lists visible metadata. Permissions apply across the records visible to the member in each tool, with no extra per-record or custom field filters. The list is closed. Unsupported actions remain unavailable.

**Review** means that a person must approve in the CRM. The AI cannot approve its own request. Only one team request can wait per key. Changing permissions, replacing or revoking the key cancels pending requests.

## Disconnecting

- **Revoke key** disconnects existing clients. The member can issue a replacement if permissions remain. Replacing a key also invalidates the previous one. Ordinary sign-out leaves the key working.
- **Clear all → Save permissions** revokes the key and prevents another from being issued. Suspending or removing a member, changing email or role, or taking away module access clears their personal grants too. Revoking all sessions invalidates the key but preserves grants.
- The panel shows the last permitted tool requested and its time, including failed attempts at that tool. This is not a full activity history. Revocation cannot remove data already returned to the AI client or reverse completed writes.

Cloudflare operators must apply migration `0028_member_mcp.sql` before deploying. The VM applies pending migrations at startup. The public sample does not issue personal keys.
