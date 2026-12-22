# Bring data from a custom system

Start in **Contacts → Import from CRM**. Select **Another CRM**. The label is optional. For different source databases use different stable labels so that their record IDs stay separate. A product name is never required.

If your system can export CSV, download one file per entity. Include a unique source record ID in both files and the matching contact ID on each deal. Select the files in the [import wizard](import.md), check the sample, then approve the field mapping and stages. Existing contacts keep their data and consent settings. A new contact starts with both marketing permissions off.

## When the system only has an API

Use **Copy prompt for another chat** with your local Claude Code or Codex agent. Share documentation and field names. Keep customer records and secrets out of the chat. Ask the agent to prepare a field map, identify a read-only endpoint and explain which rows it can retrieve. You can also run the exporter yourself with Node.js 24.15 or newer.

The included [local exporter](../scripts/crm-export.mjs) accepts a paginated HTTPS GET endpoint with JSON responses. It supports an Authorization bearer token or X-API-Key. It makes no writes to your old system. The endpoint is specified separately so a field map cannot redirect the key. Redirects are disabled. Every page must come from the same URL with only the pagination parameter changing.

1. Check the exact destination host and endpoint against your source's documentation. Use the narrowest read-only credential available. Set `CRM_EXPORT_KEY` privately in the environment of the local export process using your secret manager. Keep it out of the URL, configuration file and command line.
2. Prepare a non-secret JSON map using only columns you want to migrate. For an API where `data.people` holds an array, a suitable `people.json` might look like this.

```json
{
  "auth": "bearer",
  "rows": "data.people",
  "fields": {
    "Contact ID": "id",
    "Full name": "name",
    "Email": "primary.email",
    "Phone": "primary.phone",
    "Territory": "attributes.region"
  },
  "paging": { "type": "cursor", "param": "after", "next": "paging.next.cursor" }
}
```

3. Use a private directory outside the Git checkout and the public web root for output. Choose a new file for each run. The command below uses a fictional URL.

```sh
node scripts/crm-export.mjs "https://source.example/v1/people?limit=100" people.json ../people-private.csv
```

4. Repeat with the deal endpoint, mapping Deal ID, Deal name, Contact ID, Pipeline, Stage and Amount. Verify export counts against a report from the source. Do not import partial output after an error. Treat the CSV as private, untrusted data. Preview it directly in the import wizard to avoid spreadsheet formula execution or losing leading zeros in IDs.
5. Import a small representative sample first. Open several contacts, verify custom fields and linked deals, reconcile amounts and try the full export with the same source label. Duplicate records are skipped. Revoke the temporary credential after verification and remove it from the export process environment.

Use `"auth": "x-api-key"` for that header. Omit `rows` for a root array. Omit `paging` only for a single response. Page numbers use `{"type":"page","param":"page","start":1}`. Offsets use `{"type":"offset","param":"offset","start":0}`. These modes stop at an empty page. A cursor is an opaque value, never a URL. Each page is limited to 8 MB and each run to 10,000 pages. A repeated page stops the export.

Custom OAuth, GraphQL, vendor SDKs, database dumps and unusual pagination may need a separate read-only translator. Ask the agent to create a local CSV export with the same columns and test it against fictional records first. Never give a model credentials or grant it write access just to run a migration.
