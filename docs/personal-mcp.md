# Give each person their own MCP access

## Sign in with your agent

An agent that supports remote MCP with OAuth acts as you. It can do everything you can in the web interface, and nothing you cannot. An administrator's agent is an administrator.

1. Copy the address from **Profile → Personal MCP → Connect your agent**. It ends in `/mcp`.
2. Add it as a custom connector or remote MCP server in your AI app. Leave any client ID or secret empty, since the app registers itself.
3. The app opens the CRM. Sign in if asked, check the app and return address, and choose **Allow**. Continue only if you started this yourself.

There are no separate agent permissions. Your role and modules apply on every request, so a change to your access applies to your agent at once.

- **It acts at once.** Sending email, launching campaigns, publishing and inviting people do not wait for a second approval in the CRM. The tools tell agents to check such actions with you first, but the CRM does not enforce that. Set your AI app to ask before using tools if you want a firm stop.
- **Disconnect** an agent in the same place. Suspending a member, changing their email, resetting their password or signing them out everywhere also disconnects their agents.
- **What stays in a browser.** Approving Zoom or Google sign-in needs your own browser, because those services return to it.
- An agent works for an hour on each token and renews it by itself. After 30 days without use, sign in again. The CRM stores only digests of tokens.

| Tool | Use |
| --- | --- |
| `whoami` | The person, role and modules |
| `read_records`, `change_records` | Contacts, deals, projects, tasks, events, posts, workflows, members, roles and settings |
| `find_actions`, `run_action` | Everything else, such as email, files, signatures, campaigns, website, finance, support and connections |

The named tools below are also available. Files over 10 MiB go up in parts with `start_large_upload`. If the CRM is behind a login proxy such as Cloudflare Access, that proxy must let the agent reach `/mcp`, `/oauth/` and `/.well-known/`.

## Use a personal key instead

The rest of this page covers personal keys, for apps that cannot sign in. A key has only the limited tools chosen for it.

For [optional Finance](finance.md), `finance_summary` requires current Finance access as well as Payments. It returns totals in cents and cannot make changes.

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

## Role defaults

Personal tools follow each person's assigned role. This works for new teammates and existing accounts that have never had individual permissions saved. Each person still chooses whether to create a private key.

| Role | Automatic personal MCP access |
| --- | --- |
| Member | Read tools for assigned modules, including personal mail when Inbox is enabled |
| Manager | Member tools plus module writes such as creating contacts and moving deals. Sending, reminding and cancelling signature requests need explicit selection. |
| Administrator | All personal tools, subject to feature availability and review requirements |
| Custom | Exactly the selected tools, within the base role's eligibility and enabled modules |

**Team → Roles → New role** starts from Member or Manager. Choose the base first, then modules, in-app AI actions and personal tools. For example, a booking coordinator could have Calendar with only private event creation and event search. Use **Clear tools** to create a role without MCP. Website tools, integration guidance and team requests require explicit selection for non-admins. Team and Settings stay admin-only.

Assign the role from **Add member** or **Edit member**. Editing the role updates everyone assigned to it, including suspended accounts. Reassign everyone before deleting a role. A change to role assignment, module access or role tools disconnects affected keys. Members can create a new key from their profile if tools remain.

## Admin setup

1. For an exception, open **Team → MCP access**, choose the member and click **Save permissions** after editing their selection. The individual override replaces automatic defaults. Custom roles set a hard limit. Reassigning someone keeps only the override tools allowed by their new role. Select **Follow role** to resume automatic updates. The two analytics tools require administrator status.
2. Have the member open **Profile → Personal MCP** from their avatar, copy the endpoint and create a key. Only the member can issue their key. The app displays it once and retains a hash. Put it in the client's secure bearer credential field. Never put it in a prompt or a URL. Use HTTPS outside loopback. Use a client that supports custom bearer credentials. For one that supports OAuth, sign in instead.
3. Have the AI list tools. No business data needs to be opened for verification. Changes apply on the next request, even when a client caches the list. Refresh the list if new tools are missing.
4. For existing installations, inventory integrations using the host's shared token. When ready, click **Disable shared token** under **Team → MCP access**. This disconnects shared integrations, including shared Studio MCP pairing. Remove the secret from the host to retire it permanently. The admin setup prompt that uses `workspace_context` and `propose_onboarding` requires the shared service connection. Personal keys never receive those tools.

Keep built-in API chat and CLI permissions off in **Team → Edit member** for members who only use external MCP. Administrators still control the deployment through the admin UI. These choices control only calls made with a personal key. An agent signed in through OAuth has the member's full access. A shared token, browser session, host shell, source repository, independent integration or database account has its own permissions.

## What to grant

| If someone needs to | Give their AI |
| --- | --- |
| Find customers without opening private notes | Search names and companies. Add contact details only when necessary. |
| Prepare email automations | Workflows module and paused email drafts. Add pipeline names to use stage filters. Another step in the CRM enables automation. |
| Manage assigned tasks | Project names, list tasks, create tasks and complete their own tasks. Each is independent. |
| Triage email | List message senders and subjects. Body access requires a second grant. Neither permits sending or downloading attachments. |
| Send contracts for signature | Signatures tools. Reading and preparing drafts follow Files access. Sending, reminding and cancelling email or affect outside people at once, so select them separately for non-administrators. |
| Work on the website | Read drafts, create unpublished landing pages or edit draft text and colors. Editing requires the current revision. Publishing, lead routing, form submissions and site code stay outside MCP. |
| Help hire staff | Request invitations. A pending request appears under the requesting member's **Profile → Personal MCP**. They confirm there and privately deliver the invitation. New accounts start with Overview and Calendar. |
| Handle departures | Request suspensions. The requesting member must confirm the exact ordinary member in their profile. The tool cannot suspend the requester, managers, admins or people with built-in agent access. |

**Read**, **Write** and **Review** identify different permissions. A write returns a receipt, such as an ID and status. It does not grant a record read. Writes can still reveal whether a matching record exists. Moving a deal can trigger its configured workflows. Social posts stay unscheduled. The files tool only lists visible metadata. Permissions apply across the records visible to the member in each tool, with no extra per-record or custom field filters. The list is closed. Unsupported actions remain unavailable.

**Review** means that a person must approve in the CRM. The AI cannot approve its own request. Only one team request can wait per key. Changing permissions, replacing or revoking the key cancels pending requests.

## Disconnecting

- **Revoke key** disconnects existing clients. The member can issue a replacement if permissions remain. Replacing a key also invalidates the previous one. Ordinary sign-out leaves the key working.
- **Clear all → Save permissions** revokes the key and blocks new keys until an admin changes that override. Suspending, removing or changing a person's email disconnects their key and clears individual delegations. Restored accounts that followed a role continue to inherit its tools. Revoking sessions or resetting a password invalidates the key and preserves permissions.
- The panel shows the last permitted tool requested and its time, including failed attempts at that tool. This is not a full activity history. Revocation cannot remove data already returned to the AI client or reverse completed writes.

Cloudflare operators must apply migration `0028_member_mcp.sql` before deploying. The VM applies pending migrations at startup. The public sample does not issue personal keys.
