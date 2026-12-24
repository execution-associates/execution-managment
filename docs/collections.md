# Custom objects

Administrators can add their own record types, such as properties, vehicles or policies, with typed fields and links to contacts, deals and other objects. The API is under `/api/collections`. `src/collections-model.ts` lists every endpoint, type, limit and example.

## Objects and fields

- Every record has a name and an optional owner. Other fields are text, long text, number, currency, yes/no, date, date and time, select, multi-select, email, phone, web link, team member or link.
- Keys, field types and link targets are permanent. Names, help, options, order and access can change.
- An option cannot be removed while any record uses it, including deleted records.
- Archiving an object or field hides it and keeps its data. Restoring brings everything back.
- A link field can hold many items or one. The same contact or deal can be linked from any number of records. Remove or reassign those links before deleting a contact or deal, or merging a contact into another one. Links from records in the trash count too.

## Access

Custom objects are part of Contacts, so everyone who uses them needs Contacts access. Each object sets what members, managers and custom roles can read, create, update and delete: no records, records they own, or all records. By default members work with their own records and cannot delete, and managers work with all records. A custom role without its own rule uses its base role. Administrators have full access.

Each field can be hidden, read-only or editable for a role. **New fields are editable by every role until you restrict them.** Hidden fields never appear in definitions, results, search, filters or history.

Linked deals need Pipeline access, and members see only deals they own. Items someone cannot open are left out, and their edits leave those links in place.

## Finding and changing records

Filters, search, sorting and paging run in the database. Text matching ignores case for unaccented letters only. A bulk edit covers up to 200 records and saves all of them or none. A preview lists what would change on each record without saving.

Every edit sends the revision it was based on. If the record, the object definition or the person's access changed meanwhile, nothing is saved and the API answers 409.

## History and revert

Each change records who made it, when, and the values before and after. Reverting returns the fields a person can edit to an earlier revision, as a new entry. Anything that cannot be restored, such as a removed option or an unavailable contact, is reported, left alone and noted in the history entry. A preview shows the result first.

Deleted records can be restored by anyone allowed to delete them. Only administrators can delete a record permanently, which also removes its history and links. The object's audit log keeps schema changes and the ids of permanently deleted records.

## Installing

On Cloudflare, apply `0044_collections.sql` before deploying. The VM applies pending migrations at startup. The migration only adds tables. Include the `collection_*` tables in any custom export or backup.

## Limits

Up to 100 objects, 150 fields per object, 500 linked items per field on a record and 64 KB of values per record. Field filters read every record of that object, so very large objects filter more slowly. Definitions cannot be permanently deleted, and there is no file field, formula field or bulk import.
