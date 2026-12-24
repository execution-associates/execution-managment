# Custom objects in personal MCP

In CRM's MCP Access panel, an administrator can add the **Custom objects** tools to a person's explicit grants. For a custom role, first allow those tools on the role. An existing personal key must be reissued when its grants expand. A connected OAuth app can use tools included in both the current member profile and the app's consent.

The collection tools use the signed-in member's object, row, field and relation permissions. Contact link fields require the personal `list_contacts` grant, and deal link fields require `list_deals`. The workspace service credential has no collection tools.

## Discover and edit records

| Tool                             | Inputs                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `list_collections`               | Optional `object` key. Administrators can pass `archived: true` to include archived definitions.                  |
| `query_collection`               | `object`, plus optional `q`, `filters`, `match`, `sort`, `offset`, `limit` and `deleted`.                         |
| `get_collection_record`          | `object` and `id`.                                                                                                |
| `create_collection_record`       | `object` and `name`. Optional `id`, `ownerId`, `values` and `links`.                                              |
| `update_collection_record`       | `object`, `id` and current `revision`. Send only the changes to `name`, `ownerId`, `values` or `links`.           |
| `change_collection_record_state` | `object`, `id`, current `revision` and `action` of `delete` or `restore`. Deletion moves the record to the trash. |
| `collection_record_history`      | `object` and `id`. Use `limit` and the previous response's `next` as `before` to page.                            |

Use field keys from discovery in filters and edits. A filter such as `{"field":"price","op":"gte","value":100000}` uses the stored field type. To add a relation, send `"links":{"buyers":{"add":["contact-1"]}}`. To clear a scalar field, send its key with a null value. Reload the record when a revision is stale.

## Review bulk edits and historical changes

For `bulk_edit_collection_records`, submit `object`, `action`, `records` and `mode: "preview"`. The action is `update`, `delete` or `restore`. Each item in `records` holds an `id` and the current `revision`. For an update, also send the shared `ownerId`, `values` or `links` changes. Up to 200 records can be edited atomically.

For `revert_collection_record`, submit `object`, `id`, the current `revision`, the history revision `to` and `mode: "preview"`. The preview reports changed and skipped values. Applying a revert creates a new history entry.

After reviewing either preview, submit the same change with `mode: "apply"` and its returned `receipt`. The receipt lasts ten minutes and is bound to the personal credential, profile version, workspace and object revisions, and proposed change. A stale bulk request writes nothing and reports the conflicting IDs when available. Reload and preview the change again if the receipt expires or the selected data changes.

## Administer object schemas

`manage_collection_schema` and `collection_audit` require administrator access and their respective grants. Use `manage_collection_schema` with one of these actions.

| Action           | Inputs besides `action`                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `create_object`  | `changes` containing `name` and optional `key`, `plural`, `description`, `icon`, `nameLabel`, `access` or `fields`.           |
| `update_object`  | `object`, current object `revision` and `changes`. To restore an archived object, pass `changes: {"archived":false}`.         |
| `archive_object` | `object` and current object `revision`.                                                                                       |
| `create_field`   | `object`, current object `revision` and `changes` containing at least `name` and `type`.                                      |
| `update_field`   | `object`, `field`, current object `revision` and `changes`. To restore an archived field, pass `changes: {"archived":false}`. |
| `archive_field`  | `object`, `field` and current object `revision`.                                                                              |

Pass `object` and optionally `before` and `limit` to `collection_audit`. Archiving definitions is recoverable. Permanent record purge is available in the browser to administrators.
