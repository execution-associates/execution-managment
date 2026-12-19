# First sign-in with your desktop agent

For a new CRM, use the **Codex desktop app or Claude Code in the Claude desktop app** on the computer where you want the file. Choose a local session with permission to work in the project. If you’re in a phone app, web-only chat or a remote session, switch to the desktop app for installation. The agent handles the commands. You approve access and sign in through your browser.

1. Tell your agent your work email. It will confirm your CRM address and ask permission before creating a temporary password file. If your Desktop syncs to a cloud service or other people can see it, choose a different local folder you control.
2. Open the text file named **Execution CRM - first sign-in …**. Visit your CRM link and choose **First sign-in**. Enter your work email and paste the temporary password into the CRM only. It expires in 30 minutes and works once.
3. Choose a different password with at least 16 characters. Let your password manager generate and save it. Select **Save password and sign in**. Delete the text file and remove that file from the trash. From now on sign in with your work email and your new password.

Do not send the file to anyone, include it in a screenshot, or paste its contents into chat. If it expires before you finish, ask your agent for a replacement. If the installation already has an owner, use the existing login or your organization's recovery process.

## Instructions for the installation agent

Use this flow for a fresh deployment of v0.4.3 or later. Read the deployment guide for the selected host. Handle authorized setup work yourself. Do not ask the owner to run commands, inspect environment files, retrieve an admin token, or share a password. If you cannot write on the owner's actual computer, help them switch to a local desktop session and request the specific missing permission. Never write the file on a remote server or in the project.

1. Confirm the exact working CRM HTTPS origin, the work email and the correct deployment. Check `/api/health`. Finish the normal setup of separate recovery and encryption secrets in host storage. Keep `ADMIN_TOKEN` in a secure vault for recovery. Never put it in the first sign-in file. If `ADMIN_EMAIL` is set, it must match the owner. Do not use the recovery token to test login before first sign-in.
2. Ask “May I generate a one-time password and save it in a text file on your Desktop? It expires in 30 minutes. Anyone with the file could sign in first. If your Desktop is shared or synced, we can choose another private folder.” Wait for an explicit yes. Respect a refusal. Offer another approved private local folder or a secure handoff with their deployment operator. Do not silently create a file.
3. After approval run the helper on the owner's computer from the release checkout. Substitute the confirmed values. Capture stdout directly in a variable or pipe. The helper writes the password locally. It prints only the verification value to stdout and the filename to stderr. Do not inspect the text file, echo the verifier, log it or put it into chat.

```sh
node scripts/first-access.mjs https://crm.example.org owner@example.org --save-to-desktop
```

For another explicitly approved destination, replace the last flag with `--save-to-folder <absolute-local-folder>`. The helper creates a unique file and refuses an invalid destination. Desktop sync and backups can still copy local files.

4. Configure the captured value as `FIRST_ADMIN_SETUP` on the same deployment. On Cloudflare, pipe it to the project's authenticated `npx wrangler secret put FIRST_ADMIN_SETUP` using the verified account and Worker. On a VM, transmit the single value via the approved encrypted deployment channel to the private service environment. Recreate the existing service with its current volumes and configuration. Do not transfer the text file, upload a local environment file, or place any secret in command arguments. Confirm success without displaying values. Replacing the verifier expires the previous file once the new configuration is active.
5. Send the owner only the filename and the verified address ending in `/#first`. Tell them to follow the three steps above. Do not ask for their password or take over sign-in. Once they confirm success, remove the temporary host setting during the next authorized configuration update. Keep recovery and encryption secrets unchanged.

The server verifies the exact origin, email, expiry and temporary password. It accepts first sign-in only on an untouched workspace with the original administrator, and atomically records the single use with creation of the login and session. Updating the verifier cannot reset a claimed account. The temporary password is never placed in the URL. No database migration is required.
