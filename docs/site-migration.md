# Move an existing website beside the CRM

After exporting an existing site, use [website releases](website-releases.md) to serve the whole public folder through the CRM on Cloudflare or a VM. This supports a separate preview hostname, video ranges and a one-step rollback.

## Start with the URL

Open **Website builder → Bring my site**. Enter a public HTTPS address you own. No HTML upload is needed.

- **Read my website** fetches one public HTML page up to 2 MB without sign-in or scripts. Review the extracted text, then choose **Rebuild with AI**. AI studio uses that text to propose an editable draft. Check all claims, images, page links and forms before publishing.
- **Copy migration prompt** gives your preferred browsing agent the address, design brief and CRM handoff link. Ask it to inspect navigation, public pages and booking flows, build in a separate repository or branch and demonstrate a staging inquiry. This works even if the host blocks automated page reading here. Dynamic sites may need an agent with browser access.
- An existing URL cannot export private files, customer records, CMS databases, payment logic or third-party credentials. Arrange a separate transfer where needed. Keep the old hosting until you have verified paths, redirects, lead routing, bookings, mail DNS and rollback.

## Optional local export

Use `scripts/site-bridge.mjs` to keep a website you already have, with its own design, and send its inquiries and booking requests to the CRM. The tool reads a local folder of built site files and writes a separate static project. It works offline: it opens no network connection, runs none of the code it reads, and needs no credentials.

To build a new site inside the CRM instead, see [Publish your CRM website](website.md).

## Command contract

Run the tool with Node 24 from the CRM checkout. It has no dependencies.

```sh
node scripts/site-bridge.mjs inspect <source> [handoff options] [--json]
node scripts/site-bridge.mjs export  <source> --out <new folder> [--name <project>] [handoff options] [--json]
node scripts/site-bridge.mjs verify  <exported folder> [--json]
```

| Command   | Reads                      | Writes                          |
| --------- | -------------------------- | ------------------------------- |
| `inspect` | the source folder          | nothing                         |
| `export`  | the source folder          | a new project folder at `--out` |
| `verify`  | an exported project folder | nothing                         |

Handoff options apply to `inspect` (as a preview) and `export`. Without `--handoff`, no markup changes.

| Option                  | Meaning                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------- |
| `--handoff <url>`       | CRM contact address. See the accepted forms below.                                     |
| `--cta-href <value>`    | Also rewrite links whose `href` exactly equals this value. Repeatable.                 |
| `--form-action <value>` | Also replace forms whose `action` exactly equals this value. Repeatable.               |
| `--cta-label <text>`    | Text of the link that replaces a form. Default `Contact us`.                           |
| `--cta-class <names>`   | Class names for the link that replaces a form, so it picks up the site's button style. |
| `--name <project>`      | Project name for the generated hosting files. Defaults to the output folder name.      |
| `--json`                | Print one JSON object on standard output in place of the text summary.                 |

`--handoff` accepts three address forms and always ends the result in `#contact`:

- `https://crm.example.com/site` for the CRM website on the CRM host
- `https://example.com/landing/<slug>` for a CRM landing page
- `https://get.example.com` for a CRM website served on its own dedicated origin

Exit code 0 means success, 1 means the tool refused or a `verify` check failed, and 2 means a usage error. With `--json`, a failure prints `{ "tool": "site-bridge", "version": 1, "ok": false, "error": { "code", "message" } }`.

### JSON result

`inspect` and `export` print the same shape. `export` also saves it as `site-bridge-report.json` in the output folder, with the source recorded by folder name only.

| Field                              | Content                                                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tool`, `version`, `ok`, `command` | `"site-bridge"`, `1`, `true`, and the command name                                                                                                                                         |
| `source`                           | Absolute source path on standard output                                                                                                                                                    |
| `summary`                          | Counts: `pages`, `files`, `bytes`, `sourceBytes`, `forms`, `formsNeedingBackend`, `externalHosts`, `dynamicSignals`, `skipped`, `missingLocal`, `handoffLinks`, `handoffForms`, `warnings` |
| `pages[]`                          | `file`, `url` (clean address), `legacyUrl` (address with extension), `title`                                                                                                               |
| `forms[]`                          | `file`, `action`, `method`, `fields[]`, `marked`, `handoff`, `backend`                                                                                                                     |
| `external[]`                       | `host`, `kinds[]` (`script`, `style`, `media`, `frame`, `form`, `image`, `resource`), `count`, `files[]`                                                                                   |
| `dynamic[]`                        | `kind`, `file`, `detail`                                                                                                                                                                   |
| `skipped[]`                        | `path`, `reason`                                                                                                                                                                           |
| `missingLocal[]`                   | `file`, `reference`, `reason` (`not-found`, `outside-source` or `excluded:<reason>`)                                                                                                       |
| `warnings[]`                       | `code`, `message`, optional `file`                                                                                                                                                         |
| `handoff`                          | `null`, or `url`, `links`, `forms`, `files[]`                                                                                                                                              |
| `output`                           | `export` only: `directory`, `name`, `public`, `generated[]`                                                                                                                                |

`forms[].backend` is `navigation`, `same-site-post`, `server-code` or `external:<host>`. Every value except `navigation` needs a working server after the move unless `handoff` is true.

`dynamic[].kind` is `server-code`, `server-config`, `server-template`, `client-requests`, `cms-api` or `cms-export`. Warning codes are `form-needs-backend`, `crm-frame-blocked`, `unsupported-marker`, `unclosed-form`, `no-handoff-targets`, `marker-without-handoff`, `no-home-page` and `not-scanned`. The lists `dynamic`, `missingLocal` and `forms[].fields` are capped; the counts in `summary` reflect the capped lists.

`verify` prints `{ tool, version, ok, command, directory, handoff, checks[], missingLocal[] }`. Each check has `name`, `ok` and `detail`. The checks are `home-page`, `only-publishable-files`, `handoff-links`, `no-crm-frames` and `page-count`.

### What the tool leaves out

`export` copies regular files only. It reports each entry it leaves out in `skipped[]` with one of these reasons.

| Reason                                        | Entries                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `symlink`                                     | Symbolic links and junctions. The tool never follows them.                                  |
| `hidden`                                      | Names that start with a dot, such as `.env` and `.git`. `.well-known` is kept.              |
| `sensitive-name`                              | Keys, certificates, database dumps, backups and logs, by name or extension                  |
| `possible-secret:<kind>`                      | Text files that contain a private key or a live provider token. The value is never printed. |
| `server-code`                                 | PHP, ASP, JSP, CGI, shell and similar files, which a static host would serve as source text |
| `server-config`                               | `.htaccess`, `web.config`, `nginx.conf` and Wrangler configuration                          |
| `dependencies`                                | `node_modules`                                                                              |
| `unsafe-name`, `too-deep`, `not-regular-file` | Names a Windows or web host cannot store, very deep folders, devices                        |

The output folder must be new or empty, outside the source folder and outside the CRM checkout. The tool creates every file exclusively, so it cannot overwrite an existing one. If it refuses, it writes nothing. The source folder is never modified.

## How the CRM handoff works

The CRM contact form accepts a submission only from its own page, with a signed token issued to that page. A form on another site cannot post to it, and the CRM refuses to load inside a frame. The supported connection is a link that opens the CRM page in the full browser tab.

Mark the source site, or select existing markup by value:

```html
<a class="button" data-crm-cta href="/contact">Get a quote</a>

<form class="lead-form" data-crm-form data-crm-label="Request a quote" action="/contact.php" method="post">
  …
</form>
```

With `--handoff https://crm.example.com/site`, `export` produces:

```html
<a
  href="https://crm.example.com/site#contact"
  class="button"
  target="_top"
  rel="noopener"
  data-crm-handoff="link"
  >Get a quote</a
>

<div class="lead-form" data-crm-handoff="form">
  <a href="https://crm.example.com/site#contact" target="_top" rel="noopener" data-crm-handoff="link"
    >Request a quote</a
  >
</div>
```

A marked link keeps its text and classes. A marked form is replaced by one link inside a `div` that keeps the form's `class` and `id`, because fields typed into the old form could not reach the CRM. Unmarked links and forms are copied unchanged. Markers on other elements are reported and ignored.

To present the CRM form as part of the old site, style the CRM website or landing page to match and link to it. Remove any `iframe` that points at the CRM; `inspect` flags these as `crm-frame-blocked` and `verify` fails on them.

Before cutover, publish the CRM website or landing page and configure lead routing as described in [Publish your CRM website](website.md).

## Changing a connection after launch

Use the [connection update guide](site-links.md) to preview link changes, stage a separate copy and check that the destination serves the expected inquiry or booking form. Verify a real submission with synthetic data in staging before switching traffic. Keep the previous release for rollback.

## Agent workflow for a local export

Work in a separate repository and branch for the website. Keep the CRM checkout unchanged apart from running the tool.

1. **Obtain a built copy of the site.** Use the existing build output, a host's static export, or a download the owner supplies. Place it in a new empty folder. The tool reads local files only, so it cannot crawl a live address.
2. **Inspect.**
   ```sh
   node scripts/site-bridge.mjs inspect ../old-site-export --handoff https://crm.example.com/site --json
   ```
   Review `forms`, `dynamic`, `external`, `skipped` and `missingLocal` with the owner. Decide which links and forms hand off to the CRM. Each `dynamic` entry names behavior that static hosting does not provide; choose a replacement or accept its loss.
3. **Mark the source** with `data-crm-cta` and `data-crm-form`, or pass `--cta-href` and `--form-action` to leave the source untouched.
4. **Export to a new folder.**
   ```sh
   node scripts/site-bridge.mjs export ../old-site-export --out ../example-website --handoff https://crm.example.com/site --cta-href /contact --form-action /contact.php --cta-class "button primary" --json
   ```
   The folder contains `public/` (the site), `wrangler.jsonc`, `Caddyfile.example`, `.gitignore`, `README.md` and `site-bridge-report.json`.
5. **Verify.**
   ```sh
   node scripts/site-bridge.mjs verify ../example-website --json
   ```
6. **Review the result as a diff** against the source before deploying. To change the outcome, edit the source or the options and export to another new folder.

### Optional Git setup for a new website project

Run these only when the owner asks for version control. Create the remote repository as private unless told otherwise.

```sh
cd ../example-website
git init -b main
git add .
git commit -m "Import existing website from static export"
git switch -c crm-handoff
```

For a site that already has a repository, create a branch there, replace its publish folder with the contents of `public/`, and open a pull request. Commit `site-bridge-report.json` so reviewers can see what was excluded.

## Keep existing addresses working

`pages[]` lists each page's `legacyUrl` (for example `/about.html`) and clean `url` (`/about`).

- Cloudflare Workers Static Assets serves both forms by default and redirects the extension form to the clean one. Folder pages such as `/services/` keep their trailing slash.
- The generated `Caddyfile.example` serves both forms without redirecting.
- For addresses that came from server code or `.htaccess` rules, add a `public/_redirects` file on Cloudflare or `redir` directives in Caddy. List each old path once. Send old form endpoints such as `/contact.php` to the CRM contact address with a 302.
- Leave `robots.txt`, `sitemap.xml` and `.well-known/` in place. Update the sitemap if page addresses changed.

Check every `missingLocal` entry with reason `excluded:server-code`. Each one is a link in the site that pointed at code the new host will not run.

## Deploy

Deployment, DNS and cutover need the owner's approval and access to the hosting account. Deploy to a preview address first.

### Cloudflare Workers Static Assets

The generated `wrangler.jsonc` describes a Worker with static assets and no script. From the website project folder, with Wrangler signed in to the owner's account:

```sh
npx wrangler deploy
```

This publishes to a `workers.dev` preview address. Confirm the site there. The website is a second Worker; it shares nothing with the CRM Worker and uses no D1, R2 or secrets.

### VM

Copy `public/` to a new versioned folder on the server, for example `/srv/example-website/releases/2026-12-18/public`, and point a `current` link at it. Merge `Caddyfile.example` into the existing Caddy configuration under a temporary host name, with the `root` set to `current/public`, then reload Caddy. Keep the CRM's own site block as it is.

## Cut over the domain

1. Record the current DNS records for the domain and note their TTL. Lower the TTL a day ahead if the DNS host allows it.
2. Confirm the CRM is reachable at its own host, such as `https://crm.example.com`, and that the handoff address shows the published contact form.
3. Attach the domain to the new host.
   - Cloudflare: add `"routes": [{ "pattern": "example.com", "custom_domain": true }]` to the website project's `wrangler.jsonc` and deploy. Remove conflicting DNS records for that name first. Add `www` as a second route or redirect it.
   - VM: replace the temporary host name in the Caddy site block with the real one and point the domain's DNS records at the server.
4. If the CRM itself currently answers on the domain you are moving, set its `PUBLIC_URL` to the CRM subdomain first and update provider callbacks, as described in [Publish your CRM website](website.md). Do not set the CRM's `WEBSITE_ORIGIN` to a domain that the static site will serve.
5. Keep the old hosting account active until the checks below pass and the owner confirms.

## Verify after cutover

- Open the domain in a private browser window. Check the home page, two inner pages, one old address with an extension, and a missing address.
- Follow each rewritten link. It must open the CRM contact form in the same tab. Send a test inquiry and find the contact in the CRM. With bookings enabled, request an appointment and confirm it in **Bookings**.
- Check the browser console for blocked or failed requests to the hosts listed in `external[]`.
- Run `node scripts/verify-domains.mjs https://crm.example.com` against the CRM host to confirm it still serves the CRM.
- Check that mail for the domain still arrives. A website move must leave MX, SPF, DKIM and DMARC records unchanged.

## Roll back

- Cloudflare: remove the custom domain route from the website Worker and deploy, or run `npx wrangler rollback` to return to the previous version of the site. Restore the DNS records you recorded in step 1.
- VM: point `current` at the previous release folder, or restore the previous Caddy site block, and reload Caddy.
- DNS: restore the recorded records. Visitors return to the old host as caches expire, within the TTL.

Rolling back the website leaves the CRM and its data untouched. Inquiries captured while the new site was live stay in the CRM. Cancel the old hosting plan only after the new site has run without problems for a period the owner chooses.
