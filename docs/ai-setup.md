# Set up Execution Managment with Claude or ChatGPT

**Already installed?** Select **Overview → Connect AI** to enter a provider key or pair a local CLI for [live chat](studio.md#live-chat-after-sign-in). If this is missing, [update the existing installation](updates.md).

**The simplest path** is to ask your assistant to plan the setup, run the installation steps yourself, then paste its suggested sales stages into the CRM. You can do this in an ordinary chat. A direct connection to your workspace is optional.

Already have a sign-in link from your administrator? Skip installation and follow the invitation. The steps below are for someone setting up a new company.

## 1. Choose where to run the CRM

- **Cloudflare** runs the app, database and file storage for you. Create a [Cloudflare account](https://dash.cloudflare.com/sign-up), check that you can use Workers, D1 and R2, and open the [Cloudflare installation guide](cloudflare.md).
- **A new VM** needs a Linux server, SSH access, a domain and backups. Start with the [VM and SSH guide](vm.md).
- **An existing VM** can reuse your current access and web server. Start with the [existing VM guide](existing-vm.md).

You can download the [public project](https://github.com/execution-associates/execution-managment) without a GitHub account. [Create a GitHub account](https://github.com/signup) if you want to fork it and keep your own changes. Stripe and email providers can wait until the workspace works.

## 2. Ask your assistant to guide the installation

Open [Claude](https://claude.ai/) or [ChatGPT](https://chatgpt.com/). Paste **one** of the prompts below. If the assistant cannot read GitHub, give it the text of the linked installation guide. Keep passwords, private SSH keys, access tokens, customer records and the contents of your environment files out of chat.

If you want an assistant that can run commands, follow the [Claude Code quickstart](https://code.claude.com/docs/en/quickstart) or [Codex CLI setup](https://learn.chatgpt.com/docs/codex/cli). Start `claude` or `codex` in the downloaded project folder and sign in when prompted. Review the proposed commands and complete account sign-ins yourself.

### Cloudflare prompt

```text
Help me install Execution Managment from
https://github.com/execution-associates/execution-managment on my Cloudflare
account. Read README.md, DEPLOYMENT.md, package.json and wrangler.jsonc. Ask which
computer and operating system I use. Work one step at a time and tell me how to
recognize success.

Check Node, npm and Wrangler. Help me confirm the correct account, create a new D1
database and private R2 bucket, and set their bindings. Skip optional email setup
for now. Show me where to enter separate production secrets privately. Ask before
creating resources, incurring costs, changing DNS or deploying. Leave automations
and social publishing off. Check the deployed HTTPS URL and /api/health, then guide
me to Admin sign in. Never ask me to paste secrets into chat or print them.
```

### Existing VM prompt

```text
Help me install Execution Managment on a Linux VM I already manage. Read
https://github.com/execution-associates/execution-managment/blob/main/docs/existing-vm.md.
Reuse my SSH access. Begin with read-only checks for existing services, capacity,
backups, ports and the HTTPS proxy. Ask for summaries only. Stop if an existing
CRM installation is found. Plan an isolated directory, Compose project, volume,
private port and hostname. Ask before making changes. Keep existing apps running,
protect secrets and explain how to test and roll back each change. Never create
or rebuild the VM. Guide me through first sign-in when checks pass.
```

### New VM prompt

```text
Guide me through a new VM installation of
https://github.com/execution-associates/execution-managment. Read docs/vm.md and
DEPLOYMENT.md. Ask what computer, server provider and domain I use. Label each
command as running on my computer or on the server and wait for a check after each
step.

Help me set up a passphrase-protected SSH key, upload only its public half and
verify the server fingerprint before connecting. Check for existing sites before
making changes. Ask before spending money, changing DNS, changing firewall rules or
deploying. Follow the Docker Compose instructions with persistent storage, a
private environment file and HTTPS. Keep the app port on loopback. Show me how to
back up the data and keys, check /api/health and sign in. Keep all secrets out of
chat and command output.
```

**Checkpoint.** Open your CRM address with `/api/health` added to the end. Look for `{"ok":true}`. Open the main address, select **Admin sign in**, and enter your installation's `ADMIN_TOKEN` privately. This first sign-in initializes the workspace.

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

### ChatGPT account with Codex CLI

[ChatGPT's web connector](https://developers.openai.com/plugins/build/auth) cannot send this fixed API key. For a direct connection, use [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) with **Sign in with ChatGPT**. Its [MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) supports a token stored in an environment variable.

1. Open a terminal on your computer. Replace the example address with the endpoint you copied. Run the registration command once.

   ```sh
   codex mcp add execution-crm --url https://crm.example.org/mcp --bearer-token-env-var EXECUTION_CRM_TOKEN
   ```

2. In that terminal, run the matching command below. Enter the raw token at the hidden prompt. Run this step again for a new terminal session. Use a trusted project folder and close the terminal when finished.

   **macOS or Linux** — start Bash by typing `bash` first.

   ```bash
   read -r -s -p "CRM token: " EXECUTION_CRM_TOKEN
   echo
   export EXECUTION_CRM_TOKEN
   codex
   ```

   **Windows PowerShell**

   ```powershell
   $env:EXECUTION_CRM_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'CRM token' -AsSecureString)).Password
   codex
   ```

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
