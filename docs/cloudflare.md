# Deploy Execution Managment on Cloudflare

**Installing with a desktop agent?** Use a local session in Codex desktop or Claude Code and follow [First sign-in](first-sign-in.md). The commands below are for your agent or deployment operator. The agent asks permission before saving your password in a text file. You sign in through your browser.

This guide sets up **one company in your own Cloudflare account**. A Worker runs the app, a D1 database holds CRM records, and a private R2 bucket stores files and original email. You can sign in and test the CRM before you connect a domain, mail, Stripe or an AI assistant.

**Recommended first step** — Have your desktop agent [set up a private GitHub repository](github.md) for your company’s code on your computer. If a CRM already exists, use the existing-installation path there.

## 1. Create the account and enable storage

1. [Create a Cloudflare account](https://dash.cloudflare.com/sign-up) or [sign in](https://dash.cloudflare.com/). Use an account your company controls.
2. Open **Storage & databases → R2 → Overview**. Complete the [R2 subscription checkout](https://developers.cloudflare.com/r2/get-started/) if prompted. Review any billing terms before confirming.
3. Open **Workers & Pages**. For a first installation, choose your account's [workers.dev subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) if prompted. You'll use a temporary HTTPS address there.

Workers and D1 have free allowances. R2 Standard includes monthly usage and bills for overages. Check [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) and [R2 pricing](https://developers.cloudflare.com/r2/pricing/) before putting real workloads on the service.

## 2. Download the CRM on your computer

Install [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) version 24.15 or newer with npm. For guided installation, use the [desktop agent](first-sign-in.md). The following commands are for that agent or the deployment operator. In PowerShell, use `npm.cmd` and `npx.cmd` if script execution is restricted.

If you already have the verified checkout from the source guide, skip the clone and use that directory. Otherwise replace OWNER/company-crm with the approved private repository. If you opted out of GitHub, use the stable checkout from the [source guide](github.md).

```sh
git clone https://github.com/OWNER/company-crm.git execution-managment
cd execution-managment
node --version
npm ci
```

Keep your local deployment settings out of commits.

## 3. Authorize this computer

Run the following from the folder containing `wrangler.jsonc`. Wrangler is Cloudflare's command-line tool and is included in this project's dependencies.

```sh
npx wrangler login
npx wrangler whoami
```

Approve the [Cloudflare login](https://developers.cloudflare.com/workers/wrangler/commands/general/#login) yourself. Check that the output includes the intended account. If you have multiple accounts, set [CLOUDFLARE_ACCOUNT_ID](https://developers.cloudflare.com/workers/wrangler/system-environment-variables/) in this terminal before continuing. Replace `YOUR_ACCOUNT_ID` with the ID for your company.

- macOS or Linux — `export CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID`
- PowerShell — `$env:CLOUDFLARE_ACCOUNT_ID = 'YOUR_ACCOUNT_ID'`

## 4. Create the database and file bucket

Check that the Worker and database name `execution-managment` and bucket name `execution-managment-files` are unused in your account. If you already use any of these names, pick a unique prefix and use it consistently below. Reusing an existing Worker name can replace its deployment.

```sh
npx wrangler d1 create execution-managment --update-config=false
npx wrangler r2 bucket create execution-managment-files --update-config=false
```

Save the **database_id** from the [D1 create output](https://developers.cloudflare.com/workers/wrangler/commands/d1/#d1-create). This is different from your account ID. Keep [the R2 bucket](https://developers.cloudflare.com/workers/wrangler/commands/r2/#r2-bucket-create) private. The app checks permissions before downloading a file. The flags leave the existing configuration for you to edit in one place.

## 5. Connect the resources

Open `wrangler.jsonc` in a text editor. For a first deployment **without email**, use the following configuration. Replace `YOUR_D1_DATABASE_ID` with the saved UUID. If you customized the names above, adjust `name`, `database_name` and `bucket_name`. Keep the binding names `DB`, `FILES` and `ASSETS` unchanged.

```json
{
  "$schema": "./node_modules/wrangler/config-schema.json",
  "name": "execution-managment",
  "main": "worker/cloudflare.ts",
  "compatibility_date": "2026-12-01",
  "compatibility_flags": ["global_fetch_strictly_public"],
  "workers_dev": true,
  "preview_urls": false,
  "assets": {
    "directory": "./dist",
    "binding": "ASSETS",
    "run_worker_first": true
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "execution-managment",
      "database_id": "YOUR_D1_DATABASE_ID",
      "migrations_dir": "migrations"
    }
  ],
  "r2_buckets": [
    { "binding": "FILES", "bucket_name": "execution-managment-files" }
  ],
  "durable_objects": { "bindings": [{ "name": "CHAT_HUB", "class_name": "ChatHub" }] },
  "migrations": [{ "tag": "chat-hub", "new_sqlite_classes": ["ChatHub"] }],
  "triggers": { "crons": ["* * * * *"] },
  "vars": {
    "ENVIRONMENT": "production",
    "AUTOMATION_SEND_ENABLED": "false",
    "SOCIAL_PUBLISH_ENABLED": "false"
  }
}
```

The test address will be publicly reachable. Access to workspace data requires sign-in. The scheduler runs every minute and the two switches above leave automated sending and publishing off.

## 6. Deploy and protect the workspace

Use a password manager to generate **two separate random values**, each at least 32 characters long. Save both in your company's private vault.

- `CREDENTIALS_KEY` encrypts saved provider keys. Keep a separate secure backup. Changing it without migrating those keys prevents the app from reading them.
- `ADMIN_TOKEN` grants administrator access. Keep it private and use individual invitations for teammates.

Run the deployment command. Confirm that the database named in the migration prompt belongs to this installation.

```sh
npm run cf:deploy
```

This builds the web app, applies [remote D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) and publishes the Worker. Save the HTTPS address from the output. You can rehearse the build first with `npm run build:web` followed by `npx wrangler deploy --dry-run`.

Run each command below separately. Paste the matching value **only into Wrangler's secret prompt**. Each [secret update](https://developers.cloudflare.com/workers/wrangler/commands/workers/#secret-put) publishes a new version.

```sh
npx wrangler secret put CREDENTIALS_KEY
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret list
```

Confirm the two names appear. Keep secret values out of chat, source files, command arguments and screenshots. The local `.dev.vars` file generated by `npm run setup -- --worker` is for local development only.

## 7. Sign in and test

1. Open the deployed HTTPS address with `/api/health` appended. Expect `{"ok":true}`. If the check fails, verify the D1 ID, the bucket name and the migration output. Use the address bar directly to avoid cross-site request checks.
2. Follow [First sign-in with your desktop agent](first-sign-in.md). If you approve the password file, use your work email and the saved password to sign in. You can change it later from your profile. Keep the recovery token in your vault.
3. Select **Guide me through setup**, enter the company, your name, your work email and your sales stages, then select **Create workspace**. You can also choose **Start blank** or **Use my AI agent**.
4. Add a fictional contact and reload the page. Upload a small harmless file in **Files** and download it again. These checks exercise both database and storage access. Remove the test data before inviting your team.

## 8. Add your own address and optional services

**Company address.** Before inviting people, choose an unused hostname in an active Cloudflare zone, such as `crm.example.com`. In `wrangler.jsonc`, change `workers_dev` to `false` and add this top-level property, replacing the sample hostname. Leave a comma between adjacent properties.

```json
"routes": [{ "pattern": "crm.example.com", "custom_domain": true }]
```

Run `npm run cf:deploy` again. Cloudflare manages DNS and the certificate for a [Worker custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). Test health and sign in at the new address before creating invitation links or registering any callbacks.

**Email.** Follow [Cloudflare's sending domain setup](https://developers.cloudflare.com/email-service/get-started/send-emails/). After verification, add the [Worker email binding](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/) as a top-level property.

```json
"send_email": [{ "name": "EMAIL" }]
```

Add `"INBOX_SEND_DOMAIN": "staff.example.com"` inside `vars`, replacing the sample with your verified member email domain. Redeploy. In **Inbox → Connect accounts → Cloudflare Email**, add your verified sender. A member who sends from Inbox needs a matching work email domain. Workers Free can send to verified destinations only. Sending to other recipients requires Workers Paid and is subject to [pricing](https://developers.cloudflare.com/email-service/platform/pricing/) and [account limits](https://developers.cloudflare.com/email-service/platform/limits/).

Receiving mail needs a separate [Email Routing rule pointing to this Worker](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/). Test on a dedicated domain or subdomain. Leave existing business mail records in place. See the [email and integration guide](../DEPLOYMENT.md#mail-for-employees) for verification steps, Resend, Stripe and other services.

**AI assistant.** For direct MCP access, generate a third independent random secret of at least 32 characters, run `npx wrangler secret put MCP_TOKEN` and enter it privately. A compatible client can then use `https://crm.example.com/mcp` with bearer authentication. Leave this secret unset to keep the endpoint disabled. See [Claude and ChatGPT setup](ai-setup.md).

Before adding live data, review [backups and operating limits](../DEPLOYMENT.md) and keep a private copy of your deployment configuration so updates preserve your resource IDs and settings.
