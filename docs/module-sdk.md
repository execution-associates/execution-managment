# Declarative Marketplace modules

The Marketplace includes reviewed personal modules. The [weekly review manifest](../src/modules/weekly-review.json) shows a checklist that stores each member's progress. Members can open Personal modules to install it for their own account, change checkmarks, or uninstall and delete their checkmarks.

## Authoring a module

Add a JSON manifest alongside the sample and register it in [the bundled catalog](../src/modules/catalog.ts). Use a unique lowercase hyphenated ID, schema version 1, and a positive integer release version. Increase the release version whenever the manifest changes. An existing installation of an older version is disabled until the member uninstalls and approves the new version.

- The `text` component displays plain text. A text-only module declares an empty permissions array.
- The `checklist` component has a label, the `set-checked` action, and items with stable IDs unique within the manifest. It requires the single `checklist:write` permission.
- The preview shows the exact release, its permissions, and the disabled interactive controls. Installation records that approval for the signed-in member.
- The manifest schema rejects unknown components, actions, permissions and fields. The renderer uses fixed React elements with plain text and provides no mechanism for scripts, HTML, links, remote assets, or arbitrary API calls.

The API derives the owner from the authenticated workspace session. Every checkbox update requires the current installation ID, exact release version and permission grant, and an item declared in that module. Storage is scoped to the member and module in the workspace database. Uninstall deletes the installation and its checkmarks together. The server issues a new installation ID on reinstall so a stale tab cannot modify the new installation.

Apply migration `0051_modules.sql` before using the API. Run the focused synthetic fixtures with `npx vitest run worker/modules.test.ts`.
