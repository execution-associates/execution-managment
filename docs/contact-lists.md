# Filters and shared lists

Open **Contacts**. Search, **All lists**, **All tags** and **Add condition** are above the table. Filters run against the entire directory. You can page through matching rows without loading the entire CRM in your browser.

- Pick a tag for an exact match. For example, VIP excludes VIP Gold. Imported tags starting with `list:` also appear in the list selector.
- **Add condition** starts with **Phone is not blank**. Choose **starts with** and enter an area code such as `949` to find both `949-555-0100` and `+1 (949) 555-0100`. Include an explicit `+1` when the stored country prefix matters.
- Combine up to twelve conditions with **Match all (AND)** or **Match any (OR)**. Search and the selected list always limit the results. Conditions support names, companies, emails, phone numbers, notes, tags and recorded email or SMS consent. Filtering never changes consent.

## New list

**Empty manual list** starts with no members. **Selected contacts** includes only the rows you check. Selecting loaded rows does not include later pages. **All matching contacts** saves a snapshot of the entire result at creation, including matches outside the current page. Add or remove contacts from manual lists later with the row checkboxes.

**Smart list** updates when contact details change. Build it from a search, imported list, tags or conditions. You cannot nest an existing saved list in a smart list.

Lists are visible to everyone with Contacts access. The creator and admins can change manual membership or delete a list. Deleting a list keeps all contacts. The offline sample supports filtering only.

On Cloudflare, apply migration `0040_contact_lists.sql` before deploying. The VM applies pending migrations at startup. The migration creates two tables and an index if missing and leaves existing list data intact.
