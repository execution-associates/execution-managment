# Pull request previews on Cloudflare

Every open pull request against `main` from a branch in this repository gets its own CRM on Cloudflare Workers at `https://crm-pr-<number>.execution.associates/preview`. It updates after each push and is removed when the pull request closes or merges. A comment on the pull request links to it.

Open the page with an Execution Associates login. Choose **Sign in as the sample administrator** to use a made-up company. **Outbox** on the same page shows the email the preview would have sent, with working links. Branches with calendar sync also get three made-up calendars there.

## Who can open one

The Cloudflare Access application **CRM pull request previews** covers `crm-pr-*.execution.associates`: anyone with an `@execution.associates` or `@executionassociates.com` address, plus the one address listed in its policy. The Worker has no `workers.dev` or version address, and a deploy stops unless Access answers for the name.

## What each preview has

| Resource       | Name                                                    |
| -------------- | ------------------------------------------------------- |
| Worker         | `crm-pr-<number>`, with its minute cron                 |
| D1 database    | `crm-pr-<number>`, with the branch's migrations applied |
| R2 bucket      | `crm-pr-<number>-files`                                 |
| Durable Object | the classes in the branch's `wrangler.jsonc`, its own   |
| Route          | `crm-pr-<number>.execution.associates/*`                |

Data stays across pushes. A branch that rewrites a migration already applied to its preview needs the preview removed and deployed again.

A preview has no provider keys and no `send_email` or service binding. Email goes to its own bucket, and the preview Worker refuses other outside requests. The code is the pull request's own, so the guarantee that it cannot touch production rests on its bindings and secrets, which `preview/names.mjs` writes itself.

A branch that adds another kind of binding, such as a queue or KV, fails to deploy until `preview/` learns to give each preview its own.

## Setup

Two workflows do the work:

- `cloudflare-preview-build.yml` runs on the pull request, builds it with `main`'s preview files and holds no secret.
- `cloudflare-preview.yml` runs from `main` when the build finishes, publishes or removes the preview, and sweeps hourly for previews of closed pull requests.

GitHub blocks `pull_request_target` by default on public repositories, which is why they are two. A pull request that conflicts with `main` gets no build until the conflict is fixed.

The publishing workflow needs the GitHub environment `cloudflare-preview`, limited to the `main` branch, with two secrets:

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_PREVIEW_TOKEN`: an account token with Workers Scripts, D1 and Workers R2 Storage edit, plus Workers Routes and DNS edit on the `execution.associates` zone. Cloudflare cannot limit it to preview names, so it can also change production. Keep it in the environment, away from jobs that run pull request code.

To deploy or remove one by hand, run the **Cloudflare preview** workflow with the pull request number.

The files in `preview/` are always taken from `main`, so a pull request that changes them does not see the change in its own preview. Sample data for a new feature is added there.

## Cost and limits

The account is on Workers Paid, so previews add no fixed cost. Requests, D1 and R2 use draws on the plan's included amounts, and a handful of idle previews is far inside them. The limits that apply are per account: 500 Workers and 250 cron triggers.
