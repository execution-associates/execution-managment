# Diagnostics

Diagnostics are optional daily counts that show which modules a workspace uses and where unexpected errors occur. They stay in the installation's own database unless an administrator copies a report out by hand or opts in to sharing with a collector that you operate. The CRM contains no third-party analytics.

## What is counted

Each record is a count for one UTC day, one module and one of two kinds:

- **view**: a signed-in member opened the module. A browser tab counts a module at most once every 30 minutes.
- **error**: an unhandled error happened while the module was open. A page load reports at most five.

The module is one of the fixed names in the navigation, such as `Inbox` or `Pipeline`. The server rejects any other value.

Diagnostics never record members, customers, deals, messages, prompts, file names, page addresses, error text, stack traces, IP addresses, secrets, or any installation or device identifier. The sample workspace records nothing.

Counts are kept for 35 days. Each count stops at 100,000 a day.

## Administrator controls

The Diagnostics panel is available to administrators. It shows the totals for the last 30 and 7 days and the complete report as text.

- **Record module usage and error counts on this installation** turns counting on or off. It is on by default. While it is off, the server discards events and browsers stop sending them.
- **Clear counts** deletes every stored count.
- **Copy report** and **Download** give you the report shown on the page. Nothing is sent anywhere.
- **Open a GitHub issue** opens an empty issue form in a new tab. The link carries no report data. Paste the report yourself if you want to include it, and submit the issue yourself.

## Sharing with your own collector

Sharing is off by default and needs two separate steps:

1. The server operator sets `DIAGNOSTICS_URL` to the report address of a collector they operate, for example `https://diagnostics.example.org/v1/report`. The address must use HTTPS on a named host and contain no credentials, query string or fragment. Any other value is ignored.
2. An administrator turns on **Send rounded daily totals** in the Diagnostics panel.

Once a day the scheduled job then sends one message for the previous UTC day. The day on which sharing is turned on is not sent. Expand **What sharing sends** in the panel to see an example built from your own counts:

```json
{ "v": 1, "day": "2026-03-11", "counts": { "view": { "Pipeline": 25 }, "error": { "Pipeline": 1 } } }
```

Each count is rounded down to one of 1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000 or 10000. The message has no other fields, and the request carries no cookies, tokens or identifying headers. The server does not follow redirects. A delivery that fails is dropped and never retried. Turning off sharing or recording stops delivery from the next day.

The collector's network still sees the source address of the request, as with any HTTPS request. Share only with a collector whose operator you trust not to log it.

## Run the optional receiver

`worker/diagnostics-receiver.ts` is a small standalone Cloudflare Worker that accepts these messages. It is separate from the CRM and nothing deploys it for you.

It exposes two routes:

- `POST /v1/report` accepts a message of at most 4 KB in exactly the format above, dated within the last three days. It adds each count to a total for that day, kind and module, and adds one to the number of reports. Unknown fields, unknown versions and values outside the listed steps are rejected. Module names it does not know are ignored. It reads no request headers other than the content type.
- `GET /v1/aggregate?days=30` returns the totals. It requires `Authorization: Bearer <READ_TOKEN>`.

Storage is bounded: one row per day, kind and module, each row stops after 1,000,000 reports, and a daily job deletes rows older than 400 days. Because messages carry no identifier, the receiver cannot tell installations apart or remove duplicates. Treat the totals as approximate.

To deploy it in your own Cloudflare account:

1. Create a database with `npx wrangler d1 create execution-diagnostics`. Put its ID and your hostname in `diagnostics/wrangler.jsonc`.
2. Apply the schema with `npx wrangler d1 migrations apply DB --remote --config diagnostics/wrangler.jsonc`.
3. Set a random read token of at least 32 characters with `npx wrangler secret put READ_TOKEN --config diagnostics/wrangler.jsonc`.
4. Deploy with `npx wrangler deploy --config diagnostics/wrangler.jsonc`.
5. Add a Cloudflare rate limiting rule for `/v1/report`, since anyone can post to it. Leave Worker logs off, as the supplied configuration does, so that caller addresses are not retained.
6. Set `DIAGNOSTICS_URL` on each CRM installation that should be able to opt in.

Read the totals with `curl -H "Authorization: Bearer $READ_TOKEN" "https://diagnostics.example.org/v1/aggregate?days=30"`.
