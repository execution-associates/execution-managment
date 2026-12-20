# Deploy Execution Managment on Cloudflare

**Installing with a desktop agent?** Use a local session in Codex desktop or Claude Code and follow [First sign-in](first-sign-in.md). The commands below are for your agent or deployment operator. The agent asks permission before saving your password in a text file. You sign in through your browser.

This guide sets up **one company in your own Cloudflare account**. A Worker runs the app, a D1 database holds CRM records, and a private R2 bucket stores files and original email. You can sign in and test the CRM before you connect a domain, mail, Stripe or an AI assistant.

## 1. Create the account and enable storage

1. [Create a Cloudflare account](https://dash.cloudflare.com/sign-up) or [sign in](https://dash.cloudflare.com/). Use an account your company controls.
2. Open **Storage & databases → R2 → Overview**. Complete the [R2 subscription checkout](https://developers.cloudflare.com/r2/get-started/) if prompted. Review any billing terms before confirming.
3. Open **Workers & Pages**. For a first installation, choose your account's [workers.dev subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) if prompted. You'll use a temporary HTTPS address there.

Workers and D1 have free allowances. R2 Standard includes monthly usage and bills for overages. Check [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) and [R2 pricing](https://developers.cloudflare.com/r2/pricing/) before putting real workloads on the service.

## 2. Download the CRM on your computer

Install [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) version 24.15 or newer with npm. For guided installation, use the [desktop agent](first-sign-in.md). The following commands are for that agent or the deployment operator. In PowerShell, use `npm.cmd` and `npx.cmd` if script execution is restricted.

```sh
git clone https://github.com/execution-associates/execution-managment.git
cd execution-managment
node --version
npm ci
```

You can download the public repository without a GitHub account. If you prefer to maintain a fork, [sign up for GitHub](https://github.com/signup) and clone your fork instead. Keep private deployment settings out of public repositories.

## 3. Rehearse locally

Install Bun for the Alchemy CLI. Run `npm run setup -- --worker` once, then `npm run cf:dev`. The `dev_crm` stage uses local D1, R2 and state. Keep `.dev.vars` private and never reuse these secrets in production.

## 4. Configure the company installation

Follow the [Alchemy configuration instructions](../DEPLOYMENT.md#cloudflare-workers). Use a scoped API token and account ID for the intended account. Create a private `deploy.env` and back it up in your vault. Keep tokens out of chat, source files, command arguments and screenshots.

## 5. Connect the resources

**Already on Wrangler? Stop here.** Follow the [storage-only cutover](cutover.md) before the first Alchemy deployment. Creating an empty production database first prevents the one-time clone. Do not run the unattended updater to change installation types.

For a new installation, run `npm run cf:plan` and review the account, Worker, assets, D1 migrations, R2 bucket, email binding, domains and schedule. Alchemy manages them together. `prod` uses **new stage-specific resources**, not an existing installation's data.

## 6. Publish

Only after approving the plan, run `npm run cf:deploy` with the same environment. Save the HTTPS address. Changing a setting or secret means updating the private configuration and deploying again, not editing a live Worker independently.

## 7. Sign in and test

1. Open the deployed HTTPS address with `/api/health` appended. Expect `{"ok":true}`. If the check fails, verify the D1 ID, the bucket name and the migration output. Use the address bar directly to avoid cross-site request checks.
2. Follow [First sign-in with your desktop agent](first-sign-in.md). If you approve the password file, use your work email and the saved password to sign in. You can change it later from your profile. Keep the recovery token in your vault.
3. Select **Guide me through setup**, enter the company, your name, your work email and your sales stages, then select **Create workspace**. You can also choose **Start blank** or **Use my AI agent**.
4. Add a fictional contact and reload the page. Upload a small harmless file in **Files** and download it again. These checks exercise both database and storage access. Remove the test data before inviting your team.

## 8. Add your own address and optional services

**Company address.** Before inviting people, choose an unused hostname in an active Cloudflare zone. Set `APP_DOMAIN=crm.example.com`, `PUBLIC_URL=https://crm.example.com` and `WORKERS_DEV=false` in `deploy.env`, using your hostname.

Run `npm run cf:deploy` again. Cloudflare manages DNS and the certificate for a [Worker custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). Test health and sign in at the new address before creating invitation links or registering any callbacks.

**Email.** The stack includes the `EMAIL` binding. Follow [Cloudflare's sending domain setup](https://developers.cloudflare.com/email-service/get-started/send-emails/). After verification, set `INBOX_SEND_DOMAIN=staff.example.com` in `deploy.env`, replacing the sample with your verified member email domain. Redeploy. In **Inbox → Connect accounts → Cloudflare Email**, add your verified sender. A member who sends from Inbox needs a matching work email domain. Workers Free can send to verified destinations only. Sending to other recipients requires Workers Paid and is subject to [pricing](https://developers.cloudflare.com/email-service/platform/pricing/) and [account limits](https://developers.cloudflare.com/email-service/platform/limits/).

Receiving mail needs a separate [Email Routing rule pointing to this Worker](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/). Test on a dedicated domain or subdomain. Leave existing business mail records in place. See the [email and integration guide](../DEPLOYMENT.md#mail-for-employees) for verification steps, Resend, Stripe and other services.

**AI assistant.** For shared MCP access, generate a third independent random secret of at least 32 characters and set `MCP_TOKEN` privately in `deploy.env`. A compatible client can then use `https://crm.example.com/mcp` with bearer authentication. Leave this secret unset for personal keys only. See [Claude and ChatGPT setup](ai-setup.md).

Before adding live data, review [backups and operating limits](../DEPLOYMENT.md) and keep a private copy of your deployment configuration so updates preserve your resource IDs and settings.
