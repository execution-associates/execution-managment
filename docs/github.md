# Keep your CRM code in a private GitHub repository

We recommend this for the person installing the CRM on Cloudflare or a VM. Your company gets a copy of the code, a history of AI edits and a way to compare changes before deploying. Teammates joining by invitation only need a CRM login.

## What you do

1. [Sign in to GitHub](https://github.com/login) or [create an account](https://github.com/signup). Use an organization your company controls if you have one.
2. In the same local Codex or Claude Code session, confirm who should own the private repository and its name. Your agent can do the work. Approve GitHub access in the browser. Keep tokens out of chat.
3. Open the link your agent gives you. Check the owner, the **Private** badge and the starting commit. Give code access only to people maintaining the app.

GitHub keeps the program. Cloudflare or your VM runs it. Back up records, mail, files and private configuration separately. Changing settings or using the CRM does not commit anything to GitHub.

## Instructions for the installation agent

First determine whether this is a new install, an existing deployment or a team invitation. Skip repository setup for invitees. For an existing installation use the next section. Work locally and handle commands yourself. Ask one question at a time.

For a new installation, recommend GitHub before modifying any source. Check the signed-in account without displaying credentials. Offer browser sign-in or signup. Confirm the owner and repository name and ask before creating or pushing anything. If the owner declines GitHub, use a clean checkout of the [latest stable release](https://github.com/execution-associates/execution-managment/releases/latest) and explain how to add GitHub later.

If GitHub is declined, use the first clone command below with the verified tag and the default remote name (omit `--origin upstream`), omit the GitHub steps and keep data backups. For an existing VM’s new empty installation directory use a dot as the destination.

Use a **new, empty private repository**. A [fork of this public project is public](https://docs.github.com/en/pull-requests/reference/forks). Never upload the current working directory, local Git history, environment files, passwords, exports, database, customer content, logs, private bindings or backups. Do not take GitHub credentials to a VM. Use scoped read-only deployment access or transfer a reviewed build.

### New installation

Resolve the latest published stable release and its tag commit from the official project. In a new local directory, start from that exact tag before installation or customization. Verify that Git and the CLI target github.com and that the selected account belongs to the intended owner. The following is an operator example. Replace the example owner, repository and tag with approved values. Stop on any error or mismatch.

```sh
git clone --origin upstream --single-branch --branch vX.Y.Z https://github.com/execution-associates/execution-managment.git execution-managment
cd execution-managment
git switch -c main
git rev-parse HEAD
gh repo create OWNER/company-crm --private
gh repo view github.com/OWNER/company-crm --json nameWithOwner,visibility,isEmpty,url
```

Check the commit against the release. Require the exact approved GitHub.com owner and name, PRIVATE visibility and an empty repository. If an existing repo is found, inspect it read-only with permission. Never overwrite it or change visibility. Review the workflows and any inherited organization secrets before the first push. Use the authenticated GitHub connection or [GitHub's repository creation page](https://github.com/new) if the CLI is unavailable.

```sh
git remote add origin https://github.com/OWNER/company-crm.git
git remote get-url --push origin
```

Confirm the effective push URL matches the approved private repository. Push only the reviewed release commit.

```sh
git push --no-follow-tags --set-upstream origin main:refs/heads/main
git ls-remote origin refs/heads/main
gh repo view github.com/OWNER/company-crm --json nameWithOwner,visibility,defaultBranchRef,url
```

Verify the private destination, default branch and exact commit again. Give the owner the repository link and official version. Deploy this reviewed revision using the chosen host guide. Do not run a second public clone over it. If permissions are missing, explain the GitHub screen needed to proceed. Never fall back to publishing publicly.

### Already installed

Inspect the deployed version, source, remotes and custom changes read-only. Reuse the correct private repository if present. If the base revision is unknown, stop and identify it before proceeding. To adopt an existing install, follow the clean-copy procedure above in a separate directory using the **installed** official revision. Port only explicitly reviewed source changes on a branch. Inspect the diff for sensitive values, test and ask before pushing. Keep any secrets found out of the diff and report their location privately. Preserve the running deployment, its remotes and its backups. Changing how you maintain source does not require redeploying or upgrading.

### Future edits and releases

Keep the company repository as `origin` and the official project as `upstream` in the maintenance checkout. For changes, make a branch, test with fixtures, review the diff and merge by pull request in the private repository. For upgrades, fetch the verified official release tag explicitly from upstream, reconcile it on a branch and follow the [upgrade guide](updates.md). Use check-only updates for company repositories. Automatic apply requires the unmodified official origin. Never switch remotes to bypass that check. Ask before production changes and back up the data separately.
