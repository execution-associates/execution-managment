# Record views

`src/RecordViews.tsx` is the default export shared by record lists. Supply a stable `storageKey`, a column schema, display rows, and the existing record-open handler.

```tsx
<RecordViews
  storageKey={`projects:${workspaceId}:${userId}`}
  columns={[
    { key: 'name', label: 'Project' },
    { key: 'status', label: 'Status' },
    { key: 'due', label: 'Due date', type: 'date' },
    { key: 'budget', label: 'Budget', type: 'currency' },
  ]}
  rows={projects.map((project) => ({
    id: project.id,
    values: {
      name: project.name,
      status: project.status,
      due: project.due ?? '',
      budget: String(project.budget ?? ''),
    },
  }))}
  onOpen={openProject}
/>
```

Use unique, stable column keys and record IDs. Reserve the empty string for missing values. Use stable, nonsecret user, workspace, and list identifiers in the storage key when people or workspaces share a browser origin. A key change loads that scope's selected view and layouts independently.

- Customize view reorders and hides columns, sorts, groups, adds filters and highlighting, and selects numeric totals. Changes save to the active view immediately. Duplicate it before editing to preserve the original. New view starts with the default table. Filters combine with AND and the first matching highlight applies.
- Table groups render as separate row groups. Kanban uses the grouping field for lanes and opens records using the same handler. Move a record between lanes by updating the underlying record in its editor.
- Calendar uses the selected field and starts at the current month. Use ISO dates (`YYYY-MM-DD`) or ISO timestamps. Calendar placement follows the date written in the value, including when the timestamp has an offset. Missing or invalid dates can be opened under the calendar. On a phone, the calendar shows dated records as an agenda.
- Fields typed as number, integer, decimal, float, currency, money, percent, or percentage support numeric sorting and totals. Provide canonical decimal values where possible. Common currency symbols and comma thousands separators are supported. A percentage is summed in the displayed units. Use consistent units per field.
- Greater than and less than compare numeric values or ISO dates on date-typed fields. Blank criteria are inactive except with empty and not empty. Empty and invalid sort values appear last. Totals cover filtered rows loaded into the view, including dates outside the current calendar month. On paged lists, unloaded rows are excluded.

The browser stores versioned layout settings and the selected view under `crm.record-views.v1:<storageKey>`. Row IDs, row values, and calendar positions are never copied into local storage or exported. View names and manually entered filter or rule values are saved as layout settings. Keep confidential record values out of those inputs when sharing layouts.

To share a view, open **Customize view → Design with AI or share layout JSON**, select **Export current view**, and copy the JSON. In a compatible record list, paste it and select **Import as new view**. Import validates the version and column keys, drops unsupported settings, and keeps the existing views. Preferences stay in the current browser until copied or cleared. Sharing a layout does not grant access to any records. Inline edits use the page’s normal save permissions and conflict checks.

For inline editing, pass both `editableKeys` and `onEdit(id, key, value)`. The table forwards edits only for enabled columns. The caller should validate and persist the new value, then update its rows. A rejected edit leaves the draft open and displays the error.

Passing `shared={{ area, publish }}` enables team layouts for that API area. Readers can copy a compatible team layout into their personal views. Publishers can publish the current layout or remove a published layout. Review filter and highlight criteria before publishing. The server is responsible for read and write authorization.
