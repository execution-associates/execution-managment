# Set up Execution Managment with Claude Code or Codex

**Already installed?** Select **Overview → Connect AI** to enter a provider key or pair a local CLI for [live chat](studio.md#live-chat-after-sign-in). If this is missing, [update the existing installation](updates.md).

**Use the desktop app.** Open a local project in Codex or Claude Code on your computer. Your agent handles the installation and asks before creating a temporary [first sign-in file](first-sign-in.md). You never need to open a terminal or look up the admin token.

Already have a sign-in link from your administrator? Skip installation and follow the invitation. The steps below are for someone setting up a new company.

## 1. Choose where to run the CRM

- **Cloudflare** runs the app, database and file storage for you. Create a [Cloudflare account](https://dash.cloudflare.com/sign-up), check that you can use Workers, D1 and R2, and open the [Cloudflare installation guide](cloudflare.md).
- **A new VM** needs a Linux server, SSH access, a domain and backups. Start with the [VM and SSH guide](vm.md).
- **An existing VM** can reuse your current access and web server. Start with the [existing VM guide](existing-vm.md).

**We recommend a private GitHub repository for your CRM code.** [Create an account](https://github.com/signup) or use your existing one. Your agent can [set up your company's copy](github.md) and help you review its changes. The CRM runs on your chosen host. Keep customer records and backups separate.

## 2. Ask your assistant to guide the installation

Paste this once into your local desktop agent. You can ask questions or say “I’m not sure” at any point.

```text
Help me install Execution Managment from the latest stable release at
https://github.com/execution-associates/execution-managment/releases/latest.
Read that release's README.md, DEPLOYMENT.md and docs/github.md. Confirm
we are in a local desktop project. Handle commands yourself. Ask one short
question at a time and explain unfamiliar terms. If I am joining a team,
use my invitation. If already installed, skip provisioning and follow the
existing installation section in docs/github.md. Ask before making changes.

Recommend keeping the CRM code in my company's private GitHub repository.
Help me sign in or create an account in the browser. Confirm the owner and
name and get approval before creating or pushing. Verify private visibility
and the exact stable commit. Never use a public fork or upload local history,
credentials, customer data, files or backups. Show me the private link.
If I decline GitHub, continue with the official stable release.

Help me choose Cloudflare, a new VM or an existing VM. Follow docs/cloudflare.md,
docs/vm.md or docs/existing-vm.md. Check the correct account, domain and costs.
For Cloudflare guide me through sign-in, billing, Wrangler, D1 and private R2.
For a VM handle SSH and verify the fingerprint, services, backups, storage and
ports before making changes. Keep existing apps running. Do not rebuild a VM.
Ask before spending, changing DNS, opening ports or deploying. Keep secrets
out of chat. Leave outbound services off. Verify HTTPS and /api/health.
Follow docs/first-sign-in.md. Ask before saving my password to my Desktop.
Stay with me through sign-in and explain backups and rollback.
```

**Checkpoint.** Have your agent verify the deployment and give you the [first sign-in](first-sign-in.md) link. Sign in with your work email and the saved password. You can change it anytime from your profile.

## 3. Build your first pipeline in an ordinary chat

Paste this into Claude or ChatGPT. Replace the brackets with a short description of your business.

```text
We are [company]. We sell [service or product] to [customer type]. A recent sale
started with [first step] and ended with [what counted as a win]. Use any context
I've already provided. Ask up to three questions about gaps that change the sales
process. Suggest a pipeline name, then one comma-separated line of distinct stage
names ending in Won, Lost. Explain what moves a deal between each stage. Use
fictional examples only.
```

Select **Guide me through setup**, enter your company and contact details, and paste the pipeline name and stages into their respective fields. Review them and choose **Create workspace**. Add a fictional contact and deal, move the deal one stage, then refresh to verify it stayed there.

You can also choose **Start blank**. Return through **Settings → General → Open setup** to add a pipeline later.

## 4. Optional direct connection

Use this route **instead of step 3** if you want an assistant to send a proposal directly to the CRM. You can also use it later to propose a new pipeline. The CRM uses Model Context Protocol (MCP) to expose a small set of tools.

1. Confirm that the host has an independent, random `MCP_TOKEN` of at least 32 characters. On Cloudflare, use `npx wrangler secret put MCP_TOKEN` from the configured project folder if the secret is missing. On a VM, the setup script generated it in the private `.env` file. Use the same value in the client. Keep `ADMIN_TOKEN` and `CREDENTIALS_KEY` separate.
2. Leave `MCP_SCOPES` empty. The default tools can read setup details, counts and pipeline names, explain integrations and submit a proposal. [Extra permissions](../README.md#connect-a-preferred-ai-assistant) apply across the workspace. Everyone using a shared credential has the same access.
3. Select **Use my AI agent** on first run or **Settings → AI agents → Advanced MCP access and onboarding** later. Copy the address ending in `/mcp`. Verify the hostname before entering a credential.

### Claude web

1. Open **Connectors** in Claude and add a custom web connector. Organization accounts may require an owner to do this. The address must be reachable from Anthropic's cloud over HTTPS.
2. Paste the CRM endpoint, choose **API key** and select **Authorization: Bearer** under **Send as**. Enter only the raw `MCP_TOKEN` in the credential field. Claude adds the prefix.
3. Add the connector and enable it for your conversation. If the option is unavailable, use the guided route in step 3. See [Anthropic's connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

### Desktop assistants

For ordinary member access, choose [Profile → Personal MCP](personal-mcp.md). For the admin proposal flow only, choose **Copy instructions** in shared setup and paste into your desktop agent. Use its protected credential field. Have it check the advertised tools before reading any records. If your agent cannot accept a protected credential, choose guided setup. A personal key cannot run the shared onboarding tools.

### Submit and review one proposal

In the connected client, send this prompt.

```text
Use the Execution Managment tools to call workspace_schema and workspace_context.
Tell me the company and whether a proposal is pending. Stop if a proposal already
exists. Otherwise, ask me about my company and sales process, suggest a pipeline
with distinct stages ending in Won and Lost, and wait for my approval. Then call
propose_onboarding once and tell me whether the status is pending_review. Leave all
other data and integrations unchanged.
```

On first run, select **Check for proposal → Review proposal**. Check the company, stages and questions, enter your name and work email, then choose **Create workspace**. For an existing workspace, refresh and open **Settings → General → Review agent proposal**. Saving adds a pipeline alongside your existing ones.

Only one proposal can be pending. Choose **Discard proposal** to clear it without changing setup or any pipelines. Ask your agent for a revision, then select **Check for proposal** again.

If the assistant reports an error, check the exact URL and token. A `401` indicates missing or incorrect credentials. A `404` can indicate disabled MCP or the wrong route. A `403` may require your administrator to allow the client's exact origin through `MCP_ORIGIN`. The endpoint expects authenticated POST requests, so opening it in a browser is not a connection test.
