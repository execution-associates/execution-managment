# Operations and onboarding review

Reviewed the standalone CRM on 2026-12-18 against the v0.2.0 checkout and the changes in this workspace. This review covers local behavior. It does not certify a live deployment, a provider account or delivery to real recipients.

## Changes verified

| Area | What changed | Evidence |
| --- | --- | --- |
| Team and Settings | An invited administrator can change their own address and sign in again with their existing passphrase. Other sessions end. Changing another member’s email still requires a new invitation. Both screens describe the effect. | `worker/platform.ts` in `memberChanges`, `src/Settings.tsx` under Workspace details, `src/Team.tsx` under Edit member and `worker/platform.test.ts` |
| Invitations | A valid invite now requires a passphrase before redemption. Accepting a replacement ends previous sessions. The sample uses the same 72-hour lifetime. Overview stays checked because every active member has it. | `worker/auth.ts` in `login`, `src/Team.tsx` and `worker/platform.test.ts` |
| AI setup | An administrator can discard a pending proposal, ask the agent for a revision and check again. Discarding leaves the company, setup status and pipelines intact. | `src/Setup.tsx` in `discardProposal`, `worker/platform.test.ts` and [AI setup](ai-setup.md) |
| Diagnostics | Daily cleanup is tracked per database. Invalid calendar dates return a client error at the optional collector. | `worker/diagnostics.ts` in `pruneDiagnostics` and `parseSharedReport`, plus `worker/diagnostics.test.mjs` |
| Cloudflare | The first-deployment config includes the public support chat routes alongside website, API and MCP routes. | [Cloudflare guide](cloudflare.md#5-connect-the-resources) and `alchemy.run.ts` |

## Working paths and limits

- **Setup and hosting.** The setup script creates fresh secrets and refuses to replace an existing file. Admin sign-in initializes the workspace. Guided setup, a reviewed agent proposal and a blank start are available. On Cloudflare, production secrets are provisioned separately. On a VM, preserve the database, blob directory and the private environment file together. See `scripts/setup.mjs`, `worker/platform.ts` and the [VM](vm.md) and [existing VM](existing-vm.md) guides.
- **Member access.** The server scopes workspace reads and merges edits against the current revision. Contacts are shared with everyone granted Contacts. Mail, private files and private calendar events remain member-specific. Admins control Team and Settings. Create a separate account for a new hire because renaming an existing member preserves their mailbox and files. See `worker/access.ts` in `scopeWorkspace` and `mergeScopedWorkspace`.
- **Marketplace.** Administrators can add a separate pipeline with editable stages and an optional paused alert. Other cards launch built-in tools or share a static guide with a coding agent. Custom extensions need source review. See `src/Marketplace.tsx`, `src/module-catalog.ts` and [Marketplace](marketplace.md).
- **Providers and AI.** Settings lists credential fields and Google and Stripe callback URLs. OAuth uses a single-use authorization request. Saved keys take precedence over host settings. Removal can reveal a still-active host configuration. AI API keys and short-lived CLI pairing are separate from the MCP token. See `src/ProviderDialog.tsx`, `worker/credentials.ts`, `worker/studio-client.ts` and [AI studio](studio.md).
- **MCP.** The default tools provide schema, setup context, a single pending proposal and integration instructions. Optional tools are filtered on both listing and invocation. The token is workspace-wide. Everyone sharing it has the same enabled scopes. Keep broad CRM credentials away from customer chat. See `worker/mcp.ts` in `availableTools` and `handleMcp`.
- **Diagnostics.** Local counts start enabled. Sharing requires a collector URL and administrator opt-in. Reports contain rounded counts without message bodies or user identifiers. Usage and errors are attributed to navigation sections, so an error in a modal can appear under the page behind it. See `src/diagnostics-usage.ts` and [Diagnostics](diagnostics.md).
- **Updates.** Settings shows the package version, latest release link and upgrade prompt. The optional deployment-host updater requires a verified backup hook, eligible release, matching checkout and healthy service. Custom forks need a manual merge. See `scripts/release-update.mjs` and [Updates](updates.md).
- **Demo.** The hosted demo creates isolated, expiring sessions and separate storage. Live credentials, payment checkout, real sending and live CLI pairing are disabled. The local sample is separate. The hosted demo tests cover authentication, MCP separation, logout and storage behavior. See `hosted-demo/worker.mjs`, `worker/hosted-demo.test.mjs` and `worker/demo-storage.test.mjs`.

## Follow-up priorities

1. **Verify the running release after an upgrade.** The updater checks the checkout commit and accepts a healthy `{ "ok": true }` endpoint. A healthy old instance can still answer at the configured origin. Add an expected version check before reporting success. Until then verify Settings, sign-in and a test file after deployment. See `scripts/release-update.mjs` in `confirmHealth` and `worker/index.ts` at `/api/health`.
2. **Plan group onboarding behind a VM proxy.** Admin-token and invite sign-ins share a 24-attempt allowance per 15-minute bucket per client address. The default reverse proxy appears as a single client. Stagger large onboarding batches until the host can identify clients through a specifically trusted proxy. See `worker/auth.ts` in `checkAttempts` and `vm/server.mjs` in the request handler.
3. **Distinguish saved credentials from a working connection.** Configured reports field presence. A wrong key or insufficient permissions can still cause delivery to fail. Add provider-specific connection checks where a read-only endpoint exists. Verify real delivery only with an approved test recipient. See `worker/providers.ts` in `getProviderStatus` and `src/Settings.tsx` under Integrations.

## Local checks

The focused run passed 53 tests across eight files. The tests use Miniflare, temporary SQLite databases, mocked provider calls and a local Git fixture. TypeScript passed. Isolated headless component checks verified the proposal discard action, the member email warning, the fixed Overview grant and the administrator email form. No production services or real accounts were used.

```sh
npx vitest run worker/platform.test.ts worker/release-update.test.mjs worker/diagnostics.test.mjs worker/credentials.test.mjs worker/hosted-demo.test.mjs worker/demo-storage.test.mjs worker/providers.test.ts worker/gmail.test.ts --exclude 'test-results/**' --maxWorkers=2
npm run check
```
