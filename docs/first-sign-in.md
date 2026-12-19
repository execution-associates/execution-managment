# First sign-in with your desktop agent

For a new CRM, use the **Codex desktop app or Claude Code in the Claude desktop app** on the computer where you want the file. Choose a local session with permission to work in the project. If you’re in a phone app, web-only chat or a remote session, switch to the desktop app for installation. The agent handles the commands. You approve access and sign in through your browser.

1. Confirm your work email and CRM address. Your agent asks before saving a password in a text file on your Desktop. If it’s shared or synced, choose a private local folder instead.
2. Open the **Execution CRM - first sign-in …** text file. Visit your CRM link and sign in with the email and password in the file. You can do this whenever you’re ready.
3. Use the same password next time. To change it whenever you want, select your profile picture or initials, then **Change password**. Changing it signs you out on other devices. The original file will no longer work.

Anyone who has this file can sign in until you change your password. We recommend saving the password in a password manager and then deleting the file. Never share the file or paste its contents into chat.

## Instructions for the installation agent

Use this flow for a fresh deployment of v0.4.4 or later. Read the deployment guide for the selected host. Handle authorized setup work yourself. Do not ask the owner to run commands, inspect environment files, retrieve an admin token, or share a password. If you cannot write on the owner's actual computer, help them switch to a local desktop session and request the specific missing permission. Never write the file on a remote server or in the project.

1. Confirm the exact working CRM HTTPS origin, the work email and the correct deployment. Check `/api/health`. Finish the normal setup of separate recovery and encryption secrets in host storage. Keep `ADMIN_TOKEN` in a secure vault for recovery. Never put it in the first sign-in file. If `ADMIN_EMAIL` is set, it must match the owner. Do not use the recovery token to test login before first sign-in.
2. Ask “May I generate your CRM password and save it in a text file on your Desktop? You can keep it until you decide to change it. Anyone with the file can sign in. If your Desktop is shared or synced, we can choose another private folder.” Wait for an explicit yes. Respect a refusal. Offer another approved private local folder or a secure handoff with their deployment operator. Do not silently create a file.
3. After approval run the helper on the owner's computer from the release checkout. Substitute the confirmed values. Capture stdout directly in a variable or pipe. The helper writes the password locally. It prints only the verification value to stdout and the filename to stderr. Do not inspect the text file, echo the verifier, log it or put it into chat.

```sh
node scripts/first-access.mjs https://crm.example.org owner@example.org --save-to-desktop
```

For another explicitly approved destination, replace the last flag with `--save-to-folder <absolute-local-folder>`. The helper creates a unique file and refuses an invalid destination. Desktop sync and backups can still copy local files.

4. Configure the captured value as `FIRST_ADMIN_SETUP` on the same deployment. On Cloudflare, pipe it to the project's authenticated `npx wrangler secret put FIRST_ADMIN_SETUP` using the verified account and Worker. On a VM, transmit the single value via the approved encrypted deployment channel to the private service environment. Recreate the existing service with its current volumes and configuration. Do not transfer the text file, upload a local environment file, or place any secret in command arguments. Confirm success without displaying values. Before first sign-in, replacing the verifier invalidates the previous file. After first sign-in this setting cannot change the password.
5. Send the owner only the filename and the verified address ending in `/#first`. Tell them to follow the three steps above. Do not ask for their password or take over sign-in. Once they confirm success, remove the temporary host setting during the next authorized configuration update. Keep recovery and encryption secrets unchanged.

The server verifies the exact origin, email and generated password. It accepts first sign-in only on an untouched workspace with the original administrator, and atomically records the single use with creation of the login and session. Updating the verifier cannot reset a claimed account. Later logins use the stored password hash. The password is never placed in the URL. No database migration is required.
