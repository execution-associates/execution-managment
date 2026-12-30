# Edit a hosted page visually

Administrators can edit pages from the [website release](website-releases.md) that is live now. Open **Website builder**, choose a hosted page and select **Edit visually**. The list includes every HTML file in the release, including nested pages.

- Click text and type. Press Enter to finish. The side panel has the same text for keyboard use.
- Drag the arrow beside an element to change its width. Set font size, alignment, text color and background in the panel. **Select container** moves the selection outward to a card or section.
- Drag the grip to reorder sections, or use the arrows under **Page sections**.
- **Show content hidden by animations** reveals text that the page normally shows with a script.

**Save draft** keeps changes private. **Publish changes** saves and then replaces the public page. **Discard draft** returns to the published version. **Restore original page** removes every published edit from the live page. Undo brings the removed edits back as an unsaved draft until you close the editor.

## Before enabling

Apply `0059_bundle_edits.sql` before deploying this version. Public release pages read the new table, so a Worker deployed without the migration cannot serve them. A VM applies it at startup. No new settings or secrets are needed. The editor uses `WEBSITE_BUNDLES` and `WEBSITE_ORIGIN` from the release setup.

## How edits are stored

Files in a release never change. An edit is a list of text, style and order changes for one page in one release. Publishing stores the finished HTML beside that list in the database, and the public site serves it in place of the uploaded file. Other bytes in the page stay as uploaded, including links, forms and scripts.

- Each save checks the live release, the page revision and the administrator's session in one database write. A stale save gets a 409 response. Load the latest version, or check again and keep your changes.
- Activating another release shows that release without these edits. Rolling back brings them back. To keep an edit permanently, make the same change in the website source before the next release.
- The optional preview hostname also shows published edits for the release it points to. It never shows drafts.

## What the server accepts

The server parses the uploaded page and decides what can be edited. It accepts plain text up to 10,000 characters per item, font sizes of 10–144 px, widths of 20–100%, six-digit colors, left, center or right alignment, and a complete reordering of known sections. It rejects HTML, CSS, selectors, links and unknown fields. Text is escaped. Before saving, the server parses the result again and refuses it if any element, attribute other than style, or script would differ.

The preview runs in a frame without permission for scripts, forms, popups or top-level navigation. The server removes scripts, event handlers, link targets and embedded pages from it. Styles, images, fonts and media come through a signed-in administrator endpoint that never returns HTML or JavaScript.

## Limits

- Pages must be UTF-8 HTML up to 1 MB. Larger pages appear in the list but cannot be opened.
- Text drawn by JavaScript is not in the HTML and cannot be edited. Apps that redraw the page in the browser, such as React or Next.js sites, can replace published edits. The editor warns when it recognizes one. Check the live page after publishing.
- Images, links, form fields, menu options, page titles, metadata, embedded maps, video sources and SVG content cannot be changed. Labels and button text can.
- Sections move only among neighbors. A script, stylesheet or other element between them keeps each side in place. A section that contains a script or stylesheet, or has unclosed tags, stays where it is.
- An edit applies at every screen size. A narrow width or large font chosen on desktop also applies on phones. Check **Mobile preview** before publishing.
- Page rules based on position, such as alternating section colors, follow the new order.
- Google Fonts and `data:` fonts are blocked by the CRM's own security policy, so the preview uses a fallback font. The public page is unaffected.
- Pages from `WEBSITE_PAGE_ORIGINS` are not part of the release and do not appear in the list.

## API

`/api/website/bundle-editor` requires an administrator session on the CRM origin. The website publishing token does not work here.

| Request | Result |
| --- | --- |
| `GET` | `{pages: [{path, url, edited, draft}]}` for the live release, or an empty list |
| `GET ?path=/about/index.html` | Preview HTML, current edits, release ID and revision |
| `GET ?release=ID&file=/css/site.css` | One passive preview file from the live release |
| `POST` | JSON with `action`, `path`, `release` and `revision`. Actions are `save` with `edits`, `publish`, `discard` and `reset` |

Run `npx vitest run worker/bundle-editor.test.mjs` for the server rules, access and storage. Run `node scripts/pilot-bundle-editor.mjs` for the browser editor. Both use synthetic pages only.
