# Record audit trail

Active workspace administrators, including the bootstrap owner, can open the record audit trail from **Settings → Diagnostics → Record history** or the profile menu. Search by record type, exact record ID, exact actor ID, or any combination of those filters. Results show the newest entries first. The actor picker can match an ID to a current workspace member.

The trail covers contact and deal creation, updates, and deletion through the CRM write paths, including created records from committed import batches. Each entry contains a UTC timestamp, record type and ID, actor member ID when a member session authorized the write, and the operation. Updates list changed field names. Changes to private fields such as notes appear only by field name. The audit table holds no field values, custom field keys, session credentials, member emails, or import source data. Personal MCP actions identify the member and whether a key or connected app made the change. Unattributed writes appear as System.

## Storage and write consistency

Migration `0052_record_audit.sql` creates the audit table and search indexes. It uses ordinary SQL statements compatible with the VM and D1 migration runners. Record mutations and audit inserts use the same guarded workspace batch. Update comparisons read the persisted before-image, so stale writes, rolled-back changes, and edits that only refresh timestamps leave no audit entry. Legacy embedded records use the revision-checked workspace snapshot for their before-image. Moving an existing record into normalized storage does not create an event on its own.

The audit contains events after the migration. Entries are retained for up to 90 days and within the newest 100,000 sequence positions. Audit-producing writes prune aged and excess rows. The same prune statement can run independently as maintenance during periods without edits. The API filters expired rows even before a physical prune.

## API

`GET /api/record-audit` returns `{ entries, nextBefore }` with up to 50 entries. Pass the returned `nextBefore` as `before` for the next page. A null cursor marks the last page. Optional query filters are `entity=contacts` or `entity=deals`, `recordId`, and `actorId`. The response uses `Cache-Control: no-store`.
