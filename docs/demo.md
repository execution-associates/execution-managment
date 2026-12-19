# Execution Associates demo

The demo entrance introduces Harborlight Events Co. Choose **Overview**, **Inbox** or **Pipeline** before signing in. This changes only the initial screen. The sample company has 24 contacts, 18 deals and four projects. To try the optional books, open **Create → Module marketplace → Finance → Enable Finance**. The books start empty and scheduled jobs do not run in the hosted demo.

The **Demo** link at the bottom of the [CRM guide](https://execution.associates/crm/) opens a password-protected copy of the current CRM. Each visit after signing in uses a separate sample workspace for up to eight hours. Signing out revokes its temporary agent key. Use fictional information only. Provider configuration and outbound mail are disabled.

For Codex, open **Settings → AI agents → Connect Codex to this demo**. Download the launcher, inspect it, then follow the instructions on that page. Sign in to Codex locally. The launcher uses a temporary environment variable for one CLI session and does not change your Codex configuration. Only enter the demo key at the hidden terminal prompt.

The hosted version uses the assets from `npm run build` and a separate Worker configured by `hosted-demo/wrangler.jsonc`. It requires a private `DEMO_PASSWORD` and a random `SESSION_KEY` of at least 32 characters as Worker secrets. The signing key must be unique to the demo. Never attach production credentials or storage. The Worker creates a separate SQLite Durable Object for each visitor and schedules deletion on expiry.

## Local demo workspace

`scripts/demo-workspace.mjs` runs a private demo CRM on your own computer. It uses the real VM server build (`build/server.mjs` and `dist/`) with a fictional company, **Harborlight Events Co. (demo)**. The demo includes a team, contacts, a pipeline with deals, projects with tasks, calendar events, draft social posts, payments and a populated inbox. It listens only on `127.0.0.1`, defaulting to port 8798. If that port is taken during `init`, it picks the next free one.

Everything private lives in `test-results/demo-local/`, which Git ignores. That folder holds the data, a dedicated `demo.env` with demo-only tokens, the server log and the sign-in link. The tokens never appear in command output or the log. Never reuse production credentials here.

## Safety

- The server receives an explicit allow-list environment. Provider keys from your shell never reach it.
- No email, SMS, Stripe, social or chat provider is configured. `AUTOMATION_SEND_ENABLED` and `SOCIAL_PUBLISH_ENABLED` are `false`. The demo has no workflow rules, social posts are drafts and support replies stay drafts.
- MCP access uses a demo-only token with draft, read and create scopes. `slack:read` is excluded.
- On Windows the server runs detached with no window. Nothing opens a browser.

## Commands

Run these from the repository folder. Node 24.15 or newer is required.

| Task                                         | Command                                            |
| -------------------------------------------- | -------------------------------------------------- |
| First run: config, start, seed, sign-in link | `node scripts/demo-workspace.mjs init`             |
| Start in the background                      | `node scripts/demo-workspace.mjs start`            |
| Stop                                         | `node scripts/demo-workspace.mjs stop`             |
| Restart after `npm run build`                | `node scripts/demo-workspace.mjs restart`          |
| Health and record counts (no secrets)        | `node scripts/demo-workspace.mjs status`           |
| New one-time sign-in link                    | `node scripts/demo-workspace.mjs login`            |
| Rewrite the Codex launcher                   | `node scripts/demo-workspace.mjs codex`            |
| Support runner with Codex                    | `node scripts/demo-workspace.mjs support [--once]` |
| Delete the demo and its secrets              | `node scripts/demo-workspace.mjs reset --yes`      |

The demo does not start automatically after a reboot. Run `start` again. Seeding happens once. Data persists across restarts and rebuilds until `reset`.

## Sign in

1. Run `login`. It writes `test-results/demo-local/open-demo.url`.
2. Double-click that file, or open it in your browser. The page shows **Join your team**.
3. Choose a passphrase of at least 16 characters. You are now signed in as **Demo Owner**, an administrator.
4. Later, sign in with `demo.owner@harborlight.example` and that passphrase. Sessions last seven days.

Each link works once and expires after 72 hours. Running `login` again replaces any unused link. The bootstrap **Admin sign in** with `ADMIN_TOKEN` from `demo.env` also works.

## Codex with the demo MCP server

Sign in to Codex yourself as usual. Then start Codex through the generated launcher:

```powershell
powershell -ExecutionPolicy Bypass -File test-results\demo-local\codex-demo.ps1
```

The launcher reads the demo MCP token into `EXECUTION_DEMO_MCP_TOKEN` for that process only. It adds the `execution_demo` server through `-c` overrides. It does not edit `~/.codex/config.toml` or your Codex sign-in. Arguments pass through to `codex`, such as `... codex-demo.ps1 exec "list my deals"`.

For a permanent registration, run `codex mcp add execution-demo --url http://127.0.0.1:8798/mcp --bearer-token-env-var EXECUTION_DEMO_MCP_TOKEN` yourself. You must still set the variable in each session.

AI studio pairing (`studio:chat`) is enabled. In the CRM, open the sparkle button, choose **Paired agent (MCP)**, send a request and select **Copy pairing instruction**. Paste that instruction into the Codex session. See [AI studio](studio.md).

## Optional support runner

The demo enables website chat at `http://127.0.0.1:8798/support` with the CLI engine. Automatic replies are off. `support --once` claims one waiting conversation and generates a draft with your signed-in Codex CLI. Review it under **Settings → General → Customer support**. Without `--once` the runner keeps polling until you stop it with Ctrl+C. It passes only the variables listed in [support-cli.mjs](../scripts/support-cli.mjs) to Codex. See [customer support](support.md) for its isolation limits.

## Verify

`status` prints the URL, process ID, health result and record counts. A healthy demo shows `Health: {"ok":true}`. You can also open `http://127.0.0.1:8798/api/health`. Problems appear in `test-results/demo-local/server.log`.
