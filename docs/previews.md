# Pull request previews

Every pull request against `main` from a branch in this repository gets its own temporary CRM at `https://crm-pr-<number>.execution.associates/preview`. It rebuilds after each push and is removed when the pull request closes or merges. A comment on the pull request links to it.

Open the page with an Execution Associates login. Choose **Sign in as the sample administrator** to use a made-up company with contacts, deals, projects and a sample contract. **Outbox** on the same page shows the email the preview would have sent, with working links.

A preview has no provider keys. It refuses outside requests and writes email to its own storage, so it cannot reach a real person or the live CRM. Its data disappears with it. Use made-up information only.

The same page holds three made-up calendars and the sign-in for them, to try calendar sync.

## How it is set up

- `Dockerfile` has a `preview` stage that runs `scripts/preview.mjs` in front of the normal VM server. Ordinary builds use the last stage and leave it out.
- The `crm` app in the `exa` org of isb builds that stage. Its `previews` settings watch `main`, keep up to five previews and give each its own storage. `isb --org exa app previews ls crm` lists them, and `isb --org exa app previews logs crm <number>` shows a build.
- A repository webhook sends pull request events to isb. Pushes are not sent, so merging deploys nothing.
- The Cloudflare Access application **CRM pull request previews** covers `crm-pr-*.execution.associates` and lists the names for pull requests 14 to 60. isb publishes a preview only when Access covers its exact name, and it does not read the `crm-pr-*` pattern. Add names to that application before pull request 61. Without one, the preview builds but its address does not open.
- A second Access application lets GitHub reach only the webhook path for this app. isb checks GitHub's signature on each request.
- `.github/workflows/preview.yml` posts the link. Pull requests from forks get no preview.

## Run it locally

Run `npm run build`, then `DATA_DIR=test-results/preview PORT=8790 node scripts/preview.mjs`, and open `http://127.0.0.1:8790/preview`.
