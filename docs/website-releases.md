# Host a built website in the CRM

A release is a complete copy of a public folder. The Worker streams it from R2. The VM uses its private data directory. Each release has its own immutable files. A database row selects the live and optional preview releases. Replacing either selection requires the previous ID, protecting against concurrent publishers.

## Enable once

1. Back up the CRM. Apply `0038_site_releases.sql` to D1 after all earlier core migrations. On a VM rebuild and restart with the existing data directory. No changes are required to existing file keys, email routing or databases belonging to another application.
2. Set `PUBLIC_URL=https://crm.example.org`, `WEBSITE_ORIGIN=https://example.org` and `WEBSITE_BUNDLES=true`. Use distinct HTTPS origins. The optional `WEBSITE_PREVIEW_ORIGIN=https://preview.example.org` must be a third origin. Preview is publicly readable unless you protect it at the edge. It is marked noindex, has no built-in fallback and serves no CRM APIs, forms or live directory pages.
3. Generate a separate high-entropy `WEBSITE_PUBLISH_TOKEN` of 32 to 256 characters. Keep it in the Worker secret store or VM environment and the publishing job's secret store. Give it only to trusted website maintainers. It authorizes staging, preview, publication and rollback of public code. It cannot sign into the workspace, access member files or authorize MCP calls. Rotate it independently of CRM credentials. Removing it disables publishing while keeping the active site online.
4. On Cloudflare set [assets.run_worker_first](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) to true. All requests reach the Worker before the CRM asset binding, increasing Worker invocations. Use an existing Worker route or Custom Domain that preserves the incoming hostname. The CRM checks the URL origin and has no Custom Domain dependency. Check more specific routes and exclusions explicitly. Keep existing booking, platform, API and mail routes with their current owners until verified. Purge any old host cache at cutover. On a VM preserve Host, terminate TLS and allow the required upload size through the reverse proxy.
5. To answer on more public names, set `WEBSITE_ALIAS_ORIGINS` to a comma-separated list of HTTPS origins, such as `https://www.example.net`, and route each hostname to the Worker or reverse proxy. An alias serves the live release, its redirects and its forms, and visitors stay on that address. Built-in pages keep `WEBSITE_ORIGIN` as their canonical address. Give each page in a release a canonical link to one address, so search engines treat the copies as one page. A hostname in no setting gets a 421 response.
6. Each release consumes additional storage under `website/releases/<release-id>/`. Rollback and preview do not copy files. Old and interrupted releases remain in storage. Budget for retained versions and monitor usage. No automatic expiry or garbage collection is included. Never apply a blanket expiry to this prefix while releases are in use.

## Stage and switch

Run from the CRM checkout with Node and the site's built folder outside it. Point the CLI at the CRM hostname. Stage uploads only the verified export's public folder. The site repository, runtime configuration and credentials stay off the public host.

```sh
node scripts/site-bridge.mjs inspect ../built-site
node scripts/site-bridge.mjs export ../built-site --out ../website-export
node scripts/site-release.mjs https://crm.example.org check ../website-export
node scripts/site-release.mjs https://crm.example.org status
node scripts/site-release.mjs https://crm.example.org stage ../website-export
```

The offline check verifies the site-bridge report and lists counts. Review skipped files, missing local paths, inline scripts and forms. The inspector flags forms without an action or with novalidate or data attributes. Review how each sends before cutover. Keep the source immutable during publication. The stage command uploads up to four files at a time and returns the sealed ID. It leaves live traffic unchanged. If interrupted, stage a fresh release.

Use the ID from stage in place of NEW_ID. Use the actual current selection from status for the last argument, or `none` for an empty selection. Preview is optional. The first example assumes no prior preview.

```sh
node scripts/site-release.mjs https://crm.example.org preview NEW_ID none
node scripts/site-release.mjs https://crm.example.org activate NEW_ID OLD_ID
node scripts/site-release.mjs https://crm.example.org activate OLD_ID NEW_ID
```

The final command rolls back. Use `activate none NEW_ID` to restore the built-in homepage if there was no prior release. This does not restore a different Worker's routes. Keep any edge routing rollback separate. A 409 means the expected selection changed or the release was incomplete. Inspect status before retrying.

## Files and routing

- Include index.html. The export limit is 20,000 files and 2 GiB total. Each asset can be up to 95 MiB. Larger media needs separate hosting. Include the actual media file in the build to copy it into release storage. No public access to arbitrary object keys is provided.
- Root `_redirects` supports up to 200 ordered exact or trailing-splat rules. Examples are `/previous /current/ 301` and `/old/* /new/:splat 302`. Use 301, 302, 303, 307 or 308. Local redirects preserve the query unless the destination has its own. Fixed HTTPS destinations do not inherit the source query. No rewrites, regex, conditions or custom `_headers`.
- After redirects, exact files win. Directory indexes canonicalize to a trailing slash, including `/x/index.html` to `/x/`. An extensionless path can match a sibling HTML file. Include robots.txt and sitemap.xml in the build. Static responses use ETags and public revalidation, including 304 and single byte-range support. Use versioned asset names across releases.
- The CRM owns `/api`, `/mcp`, `/site`, `/landing`, `/social-media`, `/support` and `/agent`. Hidden paths and ambiguous paths are rejected. Built-in pages retain their restrictive policy. Bundle scripts and connections must be same-origin. Move inline scripts and event handlers into local JS files. Local styles, inline styles, local media and Google Fonts are supported. Content from external CDNs requires migration or a separate reviewed policy.
- Optional `WEBSITE_PAGE_ORIGINS` is a server-configured JSON string such as `{"/events":"https://directory.example.net"}`. An active release can fall back on missing public paths under that prefix to HTML from the same path on that trusted HTTPS origin. The longest matching prefix wins. Only simple alphanumeric, slash, hyphen and underscore paths qualify. There is no query, cookie, authorization, arbitrary header or POST forwarding. The response must be HTML, with no upstream redirect or Set-Cookie propagation. Treat the upstream as able to publish public site code. This is a restricted public HTML reader, not a general API proxy. Use separate routes for interactive application backends.
- Verify with `node scripts/verify-domains.mjs https://crm.example.org https://example.org`. Add `--allow-external-mcp` only when another service intentionally owns that public path. The script still checks the real CRM asset and workspace. Check every old page path, scripts, forms, video seeks, noindex preview, deep links and rollback separately.

## Connect an existing form

Publish a built-in homepage with the correct lead routing, privacy notice and optional booking settings first. Its intake configuration stays available underneath the live bundle. Unpublishing that homepage disables its form endpoints. Bundle files remain published.

```html
<form id="inquiry" method="post" action="/site/submit?success=/thanks/&amp;error=/contact/?failed=1">
  <input type="hidden" name="token">
  <input name="name" required placeholder="Name">
  <input name="email" type="email" required placeholder="Email">
  <input name="company" placeholder="Company">
  <textarea name="message" placeholder="How can we help?"></textarea>
  <button disabled>Send inquiry</button>
</form>
<script src="/inquiry.js" defer></script>
<a href="/support" target="_blank" rel="noopener">Chat with us</a>
```

In `inquiry.js` load a fresh token on the public origin. Add visible labels, your privacy notice, confirmation pages and error handling to match your site.

```js
const form = document.querySelector('#inquiry')
fetch('/site/token', { cache: 'no-store' })
  .then(response => {
    if (!response.ok) throw Error()
    return response.json()
  })
  .then(({ token }) => {
    form.elements.namedItem('token').value = token
    form.querySelector('button').disabled = false
  })
  .catch(() => form.append('The form is unavailable. Please contact us directly.'))
```

Use URL-encoded forms. Optional fields include phone, date and time. Date and time request an appointment for manual confirmation. Tokens last two hours or until a republish. Reload after expiry. Success and error destinations must be local paths. No personal data is added to those URLs. Company is set on new contacts and included in the inquiry. A repeat visitor cannot replace an existing contact's company. The chat link requires website chat to be enabled. Preview never accepts real submissions.

## CI API

Send the publish token as a Bearer credential to the CRM origin only. Refuse redirects. Use `GET /api/website/releases` for active and preview IDs and the 30 newest releases. POST JSON to the same path with action begin, count and optional redirects text. PUT each raw file with Content-Length to `/api/website/releases/<id>?path=%2Findex.html` using URL-encoded absolute paths. Exclude the redirect configuration from the count. POST action seal with id, then action preview or activate with id and expected. JSON null denotes an empty selection. The CLI is the reference implementation.
