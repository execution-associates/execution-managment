---
name: edit-site-visually
description: Build or retrofit a website so signed-in administrators can click to edit text, rearrange sections, change typography, width, alignment and colors, and review targeted AI suggestions in a private draft. Use for ongoing visual editing, not a one-off copy change.
---

# Edit a website visually

Identify the current source of truth for each page, how it renders, where administrators sign in, and how the site publishes and rolls back. Preserve branding, URLs, SEO, analytics, responsive layout and working forms. Keep live actions within the user's authorization.

1. Reuse the site's native editor, permission checks and revision model where present. In Execution Managment, wire the Website builder and its draft renderer. Keep company routing, owners, consent, contact and booking behavior separate from visual edits.
2. Map visible content to stable field IDs and sections to ordered siblings. Make a plain word change possible with a click and typing. Support keyboard controls alongside move and resize handles. Keep functional fields, payment controls, hidden values, scripts and embedded content outside the editable surface.
3. For a site without these controls, use [the adapter guide](references/adapter.md) and copy the three files under `assets/` into a private editor module. For React or another managed DOM, keep draft state in the framework and use the pure validation and movement helpers. Mount the DOM adapter only on a separate trusted preview the framework does not reconcile.
4. Give the model the selected field, public content and instruction. Show its proposed change privately and allow correction, discard and undo. Keep basic edits available without an AI connection.
5. Connect authenticated draft storage, revision checks and explicit publish with rollback. Test signed-out, ordinary member and admin access, conflicting saves, desktop and phone widths, and existing form behavior on synthetic data. Report tested surfaces and any gaps. A preview or draft save does not establish publication.
