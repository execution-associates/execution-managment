# Connect an app with browser sign-in

Personal MCP can connect without a key. The app opens your browser, you sign in to the CRM and choose what the app may do. Works the same on Cloudflare Workers and the VM. [Personal keys](personal-mcp.md) keep working alongside it.

## For members

1. Open **Profile → Personal MCP** and copy the address, such as `https://crm.example.org/mcp`.
2. Add it in your app as a remote MCP server. Or choose **Copy instructions for my assistant** and paste them into a desktop agent.
3. Your browser opens this CRM. Sign in if asked. Check the app, the return address and your account.
4. Choose permissions. Read tools are selected for you. Tools that change records are not, so select those you want. Choose **Connect**.

Apps pick their own display name. Cancel if you did not start the connection yourself. **Disconnect** is in the same profile screen.

## What an app can do

An app gets the tools you select, and only while your account still has them. It uses the same tool list, Finance check and record limits as a personal key. It never receives a browser session, your password or workspace-wide service tools.

- Individual overrides and custom role limits apply. An empty override offers no tools.
- Team requests (**Review** tools) need a personal key, because the CRM confirms them against one.
- An administrator can disconnect a member's apps under **Team → MCP access**. Nobody can approve an app for someone else.

| Event | Connected apps |
| --- | --- |
| Role, module, custom role tool or email change, suspension, removal | Disconnected |
| Password change, reset or replacement invitation | Disconnected |
| Administrator revokes sessions or the member's key | Disconnected |
| Administrator adds tools or replaces an override with wider access | Disconnected |
| Administrator removes tools | The app loses those tools on its next request |
| Member creates, replaces or revokes their own key | No change |
| Member signs out of the browser | No change |

Access tokens last 30 minutes. Refresh tokens change on every use, expire after 30 days without use, and stop after 90 days in total. Reusing an old refresh token closes the connection. A repeat within 30 seconds is only refused, so an app that retries stays connected.

Disconnecting cannot recall data the app already read.

## For operators

Apply migration `0045_mcp_oauth.sql` before deploying a Worker. The VM applies it at startup. No secret or extra service is needed. The database holds only hashes of codes and tokens.

A reverse proxy must pass `/oauth/*` and `/.well-known/oauth-*` to the app, along with `/mcp`. The public website address never serves them. Cloudflare Access or another login wall in front of the CRM blocks these requests too, so hosted apps cannot connect through it.

Any app can register, but a sign-in code is only ever sent to a trusted address:

- An app on the member's own computer (`http://localhost`, `127.0.0.1` or `[::1]`, any port)
- `https://claude.ai/api/mcp/auth_callback`
- `https://chatgpt.com/connector_platform_oauth_redirect` and `https://chatgpt.com/connector/oauth/<id>`
- `https://vscode.dev/redirect`

To trust another app, set `MCP_OAUTH_REDIRECTS` to its full HTTPS return addresses, separated by spaces or commas. Matching is exact. Removing an address blocks new sign-ins. It does not end existing connections, so disconnect those separately.

## Protocol

OAuth 2.1 authorization code flow with public clients, following the MCP authorization specification of 2025-11-25.

| Endpoint | Purpose |
| --- | --- |
| `/.well-known/oauth-protected-resource/mcp` | Resource metadata, named in the `401` from `/mcp` |
| `/.well-known/oauth-authorization-server` | Server metadata |
| `/oauth/register` | Dynamic client registration, 24 per address in 15 minutes |
| `/oauth/authorize` | Opens the consent page |
| `/oauth/token` | Code exchange and refresh |
| `/oauth/revoke` | Ends a connection |

PKCE with S256 is required. Scopes are `crm:read` and `crm:write`, and the member's own choice of tools narrows them further.

## Limits

- Apps need dynamic client registration. Client ID Metadata Documents are not supported, because fetching an address chosen by an unknown caller is unsafe on a VM network.
- App-specific return addresses such as `myapp://` are not accepted.
- On a VM behind a proxy, all registrations count toward one shared limit.
- `npm run dev` does not proxy `/oauth`. Use the built app to test sign-in.
