# Publish your CRM website

Apply all pending migrations. As an administrator choose **Website** in navigation or **Overview → Website builder**. Start with a description, [bring an existing site by URL](site-migration.md), or create a **Landing page**. AI studio can draft editable content, sections and a brand color. You can also edit directly or use an optional starting style. For full design freedom, hand a custom build to a coding agent and review the source separately.

## Edit on the page

Your website opens to a searchable page list when you have an existing site. Click a page or **Edit visually**. Choose **New page** for a new campaign landing page. Click a heading, paragraph, navigation item or form label and type. Use **Design** to adjust font size, alignment, text color or background. Drag the double arrow to resize the selection or use the width slider. Use the grip to move its section. The **Page order** list also supports drag and drop and has up and down buttons.

On built-in pages, choose **Ask AI** with an element selected to request a change such as “Make this larger and blue.” A connected model or paired CLI can suggest wording and styles for that selection. Manual edits work without a connected model. Use **Undo** and **Redo** during this editing session. Check the mobile preview, then **Save draft** to keep your work or publish when ready. Closing without saving discards local edits. The public page has no editor controls.

The CRM lists HTML pages from the active [hosted release](website-releases.md) alongside its built-in pages. [Hosted page edits](bundle-editor.md) apply to that release only. Update the source before deploying a new release to keep those edits. For a separately hosted site, give your coding agent the [edit-site-visually skill](../skills/edit-site-visually/SKILL.md) and the site repository. The agent needs to connect the site's own sign-in, draft storage and publish process. Importing a URL alone does not make an external site editable.

Each installation supports a homepage and independent campaign pages at `/landing/<slug>`. Give each campaign a unique address and review its own draft, routing, inquiries and booking requests. The homepage stays in place. `website:draft` enables MCP draft creation with a limit of 100 unpublished campaign drafts. An administrator publishes each page.

Enabling [website chat](support.md) adds a link on published pages. Test `/support`, `/support/chat` and `/landing/*` routing on the intended public host.

**Save draft** stores your edits privately. **Publish website** updates the public version. The **Domains** tab shows the public address and offers **Unpublish website**. Unpublishing takes the public page and form offline while preserving the draft, inquiries and calendar records.

## Publish a built site

Use [website releases](website-releases.md) to stage an exported folder, preview it and switch between releases. A bundle takes priority for matching paths on the public host. The Website builder manages its own pages and intake settings separately. Unpublishing a built-in page leaves bundle files online.

## Edit a page with your connected AI

1. Under **Your pages**, select **Edit with AI** beside the homepage or campaign. Use **Connect AI** to configure [a paired Codex or Claude CLI or a model API](ai-setup.md). Close the connection dialog to return to your draft.
2. Choose the area you mean, such as **Hero** or **Buttons**. Try “Change this from red to blue. Keep the wording.” The model gets the current page’s editable copy and style, its page file path, your selected area and recent turns in this tab. Keep sensitive information out of the copy and chat. The model has no GitHub credentials, booking settings, customer records or publishing tools.
3. Select **Update preview**. Check the result at desktop and mobile sizes. **Undo edit** reverses the last proposal while the tab is open. **Save draft** preserves it privately. **Publish changes** updates the live page directly, independently of GitHub. Refresh the public page after the publication confirmation.

## Keep page history on GitHub

This optional admin connection syncs structured public page text and design in a private repository. The CRM continues to host the renderer, forms and bookings. For custom HTML, scripts and layout code use the [separate coding-agent workflow](site-migration.md).

1. Set the server's `CREDENTIALS_KEY` and open **Website builder → Connect GitHub**. Choose an existing private repository or create one in your personal account. Creation uses a temporary token with [repository creation permission](https://docs.github.com/en/rest/repos/repos#create-a-repository-for-the-authenticated-user). Revoke it after use. You can also create the repository directly on GitHub.
2. Select **Connect a private repository**, enter `owner/repo` and use a [fine-grained token](https://github.com/settings/personal-access-tokens/new) limited to that repository with **Contents → Read and write**. The CRM encrypts this token. Administrators share the connection. Disconnecting removes the saved token from the CRM. Revoke it in GitHub to invalidate it.
3. Open the page's **GitHub** tab and **Compare with GitHub**. A first commit creates `pages/home.json` or `pages/landing/<slug>.json`. Use **Save & commit** for a private checkpoint or **Commit & publish** after review. Commits target the default branch and can start repository workflows. Use a dedicated repository. The CRM respects branch protection.
4. If a collaborator changed the file, use **Preview GitHub version** to load that copy in the editor, then edit with AI or manually. Save any local changes you want to keep first. Uploads check the file SHA and local draft revision. Recompare on conflicts. If publication fails after a successful commit, the commit still exists. Verify the live page separately.

To restore a prior version, revert the file on GitHub, compare, preview and publish. An external Git push alone leaves the public site unchanged.

## Configure inquiry and booking capture

1. In **Lead routing**, review the privacy statement visitors will see. A submission creates a contact or adds an inquiry to a contact with the same email address. Each new contact starts with email and SMS consent off. Existing contact details and consent are preserved.
2. Select an open sales pipeline stage and an active owner with Pipeline access to create a deal for each accepted inquiry. Website deals start at zero value. Use the CRM's existing Payments tools when a customer is ready to pay.
3. To offer appointments, turn on **Accept appointment requests** and choose your business time zone and duration. Give the assigned owner Calendar access. Visitors can request a particular date and time within 90 days.
4. In **Bookings**, review pending requests. Confirming adds a private CRM calendar event for the assigned owner if the requested time is still free. Declining closes the request. Tell the customer your decision separately. The site sends no automated appointment confirmation.

The builder shows inquiries 50 at a time in **Lead routing** and up to 100 booking requests in **Bookings**, with pending requests first. Full messages stay in the inquiries table. Contacts and deals receive a short reference. Anonymous inquiries can trigger internal team alerts for new contacts and deals. Email and SMS workflows are suppressed during capture, even when the supplied address matches an existing contact with consent. Review the inquiry before advancing the deal.

The public form checks the request origin and a signed form token. Each 15-minute window permits 12 attempts per IP and 120 validated submissions across the site. Contacts and deals live in their own tables. Public capture stops at 1.2 MB of remaining workspace document data to reserve room for staff edits under the 1.5 MB document limit. Monitor workspace usage and back up the data before archiving records.

## Put the website and CRM on separate hosts

Open **Domains**, enter your website domain and confirm the CRM prefix. Choose **Copy setup for my agent** to hand off a plan, or expand the instructions for your hosting platform. These controls prepare configuration. DNS and deployment require access to the host.

The default public address is `/site` on the existing CRM origin. For a dedicated public address, use `https://example.com` for the website and `https://crm.example.com` for sign-in and private CRM pages. Configure both origins in the hosting environment. The dedicated website host serves the public page and form. CRM sessions and administrative endpoints stay on the CRM host.

Replace the example domains below with hostnames you control. Check where each domain currently points before changing DNS. If the apex already serves a website, publishing at `/site` gives you a way to test the new page before moving traffic.

### Cloudflare Workers

Start with a running installation from the [Cloudflare deployment guide](cloudflare.md). In the existing `wrangler.jsonc`, merge the following entries into `vars` and `routes`. Keep the existing Worker name, D1 and R2 bindings, asset directory, secrets and any unrelated configuration.

```json
{
  "vars": {
    "PUBLIC_URL": "https://crm.example.com",
    "WEBSITE_ORIGIN": "https://example.com"
  },
  "routes": [
    { "pattern": "crm.example.com", "custom_domain": true },
    { "pattern": "example.com", "custom_domain": true }
  ]
}
```

For separate hostnames, keep `assets.run_worker_first` set to `true` so the Worker can restrict the public hostname before serving CRM assets. This increases [requests routed through the Worker](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/). For a single host, path lists can reduce invocations. Include all application endpoints. Apply D1 migrations before deploying the updated Worker. Custom Domains require a Cloudflare zone you control and manage DNS records and HTTPS certificates for the Worker. Check existing records for conflicts before attaching the domains. [Cloudflare Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

### VM or Docker Compose

Follow the [VM deployment guide](vm.md) or the [existing VM guide](existing-vm.md). Point DNS records for both hostnames at the existing reverse proxy. Add or update the two non-secret variables alongside the existing server configuration.

```dotenv
PUBLIC_URL=https://crm.example.com
WEBSITE_ORIGIN=https://example.com
```

Configure TLS for both names and preserve the incoming host in upstream requests. For example, Caddy can serve both names through the same application port.

```caddyfile
crm.example.com, example.com {
  reverse_proxy 127.0.0.1:8787 {
    header_up X-Real-IP {remote_host}
  }
}
```

For a direct Caddy proxy on the same machine, set `WEBSITE_PROXY_ADDRESS=127.0.0.1` to use the overwritten header for visitor rate limits. For Docker use the actual direct proxy peer address seen by the container. Only enable this setting if that peer always overwrites X-Real-IP and visitors cannot reach the app port directly. Otherwise the form uses the socket address and visitors behind one proxy share its allowance.

Restart or rebuild the existing service using its release procedure. SQLite migrations apply at startup. Keep port 8787 private. If you are moving the CRM to a new subdomain, update provider callbacks or webhooks that still use its previous origin before switching traffic.

## Verify the published site

- Sign in at the CRM subdomain and publish from **Website builder**. In a separate guest browser session, open the public address and send a test inquiry.
- Check the contact and configured pipeline stage. With booking requests enabled, request an appointment, confirm it in **Bookings**, and check the assigned calendar.
- Run `node scripts/verify-domains.mjs https://crm.example.com https://example.com` with your actual addresses. This checks that the public host serves the site and returns HTTP 404 for the CRM's actual JavaScript asset, workspace and MCP paths. The public index may also redirect to the public homepage. It uses no credentials. If a script is accessible on the website host, check `assets.run_worker_first` and routing before directing traffic there.
