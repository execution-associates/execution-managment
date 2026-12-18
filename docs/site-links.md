# Change where an exported website sends inquiries

Use this when a contact or booking button needs to open a different CRM homepage or landing page. It works on a [site-bridge export](site-migration.md) with its original `site-bridge-report.json` and `public/` folder. Your agent can do the steps below. No CRM login, deployment token or browser control is needed.

> Move the marked inquiry and booking links on my exported website from https://crm.example.org/site to https://crm.example.org/landing/intro. Follow docs/site-links.md. Preview which pages change and flag any unmarked links to the old address. Stage the change outside my repository and check the published booking form without sending a request for an appointment. Show the diff, any warnings and a rollback plan before deployment. Leave DNS and hosting unchanged.

Replace the two addresses and specify the export folder. Use the final HTTPS page address shown by **Website builder → Domains**. A dedicated public website can also use its root, such as `https://get.example.org`. The tool normalizes each address to end in `#contact`.

## 1. Review the plan

Run commands from the CRM checkout with Node 24.15 or later. Keep the existing website and its working form online.

```sh
node scripts/site-links.mjs preview ../company-site --from https://crm.example.org/site --to https://crm.example.org/landing/intro
```

Preview is offline and writes nothing. Review the normalized `from` and `to`, the affected `files` and the count of marked `links`. The `unmarked` list identifies exact matches for the old address that the exporter did not mark. Review those separately. The tool leaves ordinary links, scripts, external forms and hosting configuration untouched. It changes all matching exported CRM buttons together, including links created from marked forms.

If there is no export report, ask the agent to work from the site's source in a separate branch. For a different layout or a subset of buttons, update the selected markers in the source and make a fresh export. Do the same if the current links, file counts or original markup have drifted. Keep the same build settings and test the new export before publishing.

## 2. Stage a separate copy

Replace `PLAN_HASH` with the 64-character `plan` value from the reviewed preview. The SHA-256 digest covers the intended public files, paths and updated export report. A changed asset or destination invalidates the plan.

```sh
node scripts/site-links.mjs stage ../company-site --from https://crm.example.org/site --to https://crm.example.org/landing/intro --plan PLAN_HASH --out ../company-site-candidate
```

Use a new folder with an existing parent outside both the original export and the CRM checkout. Stage writes only the candidate `public/` tree and its updated report. It leaves the existing project, Git data, credentials and deploy settings in place. Review the candidate against the working site with your normal diff tool. Check that only intended addresses changed. If staging fails, treat any partial folder as unusable. Resolve the issue, preview again and choose a new folder.

## 3. Check the candidate and the published CRM form

```sh
node scripts/site-links.mjs verify ../company-site-candidate --to https://crm.example.org/landing/intro --plan PLAN_HASH --probe --bookings
```

- Without the last two flags, verification is offline. It checks the plan, destination, marked links, local references and [site-bridge checks](site-migration.md). A changed candidate fails before any probe.
- `--probe` makes one HTTPS GET to the explicit destination after the local checks pass. The destination must resolve to public IPv4 addresses. The tool follows no redirects, sends no cookies or credentials, loads no assets and never submits the form. It expects the built-in CRM page, its canonical address, inquiry fields, a fresh token in the expected format, and a POST action of `/site/submit` or `/landing/<slug>/submit`. Use the final public hostname if the CRM redirects to a separate site.
- Add `--bookings` to require both date and time controls. Omit it for inquiry-only pages.

The probe checks the public markup. It cannot validate the token signature, deal assignment, booking availability or outbound delivery. Review **Lead routing** and **Bookings** in the CRM. For an end-to-end rehearsal, use a separate test installation, synthetic records and disabled outbound integrations. Check whether the visitor reaches the intended page, the inquiry creates the expected contact and deal, and confirming the appointment adds a calendar event.

All three commands return JSON. Exit code 0 indicates success, 1 a failed check, and 2 a usage error. The CLI never publishes a site or modifies a live connection.

## 4. Release and recover

Keep the previous website revision, deployment configuration and working CRM page available through the cutover. After approval, apply the reviewed file changes on a website branch, including the updated report outside the public folder. Run verification on that checkout with the same hash before release. Use the site's normal Cloudflare or VM deployment procedure and serve only `public/`. Check representative buttons on the published website and confirm that each opens the correct form.

If anything fails, restore the previous website deployment or revert the website change and redeploy it. Verify the original CRM address still opens. Leave incoming records and CRM data in place. If the target was a new landing page, check for any pending inquiries and appointments before unpublishing it.
