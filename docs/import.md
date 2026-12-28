# Bringing contacts into your CRM

Administrators have two entry points in Contacts and command search. The public demo allows local preview only.

## Upload CSV

Drop in a contact spreadsheet with column headings, or download the starter file. Review suggested matches and the first few example rows. Ask AI about uncertain matches if you like. The mapping prompt includes column headings only. Check them before sharing.

Select **Organize contacts** to add tags or an imported list to every new record. The list uses a shared `list:` tag and appears in the Contacts list filter. Leave these options blank to keep only mapped labels. If the file uses source IDs, give unrelated systems distinct source labels and reuse the same label for future uploads.

**Check sample** compares up to the first 200 mapped rows with the CRM without saving them. Large rows can reduce the sample size. Only **Start import** writes contacts. Matches are skipped, consent stays off and no workflows run. Resuming uses the same file, mapping and labels. CSV progress is saved separately from a CRM move.

## Import from CRM

Start with **Plan with AI** or **Copy prompt for MCP**. An assistant with the Integration setup tool can request `integration_setup` with `provider: "import"`, an optional `entity` of `contacts` or `deals`, and up to 150 unique column names in `columns`. It gets numbered mapping suggestions, review flags and transfer guidance. The tool has no source credentials and cannot read another CRM automatically. Let the assistant use an authorized source connection or supply headers only. Review and approve batches in the CRM.

**Moving from Salesforce?** [Ask your assistant to handle the transfer](salesforce.md). It can use an explicitly granted personal MCP connection, launch a private desktop transfer using existing local credentials or walk you through the CRM form. Review the fields, stages and sample before approving. The desktop route keeps your Salesforce credentials on your computer.

Choose **Another CRM** for a CSV migration with linked deals or pipelines. Keep using the same import path across passes so source IDs match. If you have an internal tool or a custom API, use the [local export guide](custom-import.md). For direct connections, see [Salesforce, HubSpot, GoHighLevel and Twenty](import-sources.md).

Back up the destination first. Import a small sample, check matches, then run the full export with the same source label. Each saved batch is committed independently. Pausing stops future batches and keeps work already saved. There is no automatic rollback of completed batches.

## Decide what to keep

Start from **Move from another CRM** during setup or open the importer later. Answer whether you have a CRM or work with other tools. The optional Plan step asks which parts work well and which were workarounds. Choose **Keep**, **Redesign**, **Leave out** or **Decide later** for pipelines, naming conventions, automations, chatbots and handoffs. **Records only** skips recreating that structure. Redesigning or leaving out pipelines places new deals in the Imported stage for sorting, even if existing stage names match.

The AI guide asks about unresolved decisions and drafts recommendations. Review bot goals, handoffs and paused workflows separately. It cannot copy a live bot or switch on rules. If you also want to rebuild old dashboards, enable [Reporting studio](reports.md) separately.

## Keep working during a move

Choose **We’ll keep using the old CRM during the move** to plan a second import. Keep adding new records there. Hold changes to fields, names, stages, automations and bots. Run outbound follow-ups in only one system. Save your plan and issue list before closing the wizard.

1. Pick a cutoff. Pause writes in the old CRM, capture incoming leads during the switch and make a backup.
2. Return to Contacts on the same browser. Choose **Review cutover** and **Prepare final import**. Supply a fresh export or read the API again. The new run starts from the beginning and adds new records only. Keep the source label and IDs identical. Verify the mappings, especially if headers changed. The final pass does not create new source pipelines. Unmatched deals go to Imported.
3. Compare counts, investigate skipped rows and spot-check linked deals. Reconcile changed records, deletions, stage changes and opt-outs separately. Without stable IDs, renamed deals or changed email addresses may look like new records. There is no ongoing sync.
4. Switch forms and routing, test with a sample lead and confirm only one CRM will send messages before retiring the old one.

## What moves and what does not

Moves: contacts (name, company, email, phone, notes, source record ID), tags, custom fields chosen in
the mapping, deals (title, value, notes, linked contact, pipeline, stage) and the pipelines and stages
the admin approves.

Does not move, and the UI says so: workflows and automations, marketing consent and opt-in status,
emails, calls, messages and activity history, users, tasks, appointments and files. Over the API,
GoHighLevel custom field values and contact notes are not available (see the adapter doc).

Rules shown before confirmation:

- **Only new records are created.** Records already imported from the same source (same source record
  ID) or matching an existing contact's email are skipped and counted, never merged or overwritten.
  Running the import again is safe.
- **No automations run** for imported records.
- **Consent is not imported.** Contacts are not opted in to email or SMS.
- The admin must tick an explicit confirmation before **Start import** is enabled.

## Steps

1. **Source.** Pick GoHighLevel, HubSpot, Salesforce, Twenty or another CRM (with an optional source label),
   CSV or API (API for GoHighLevel, HubSpot, Salesforce and Twenty), and contacts and/or deals.
2. **Plan.** Optional cutover choices, workarounds and goals. **Guide me with AI** calls `ask(prompt)`;
   **Copy prompt for another chat** copies the same text for an external assistant. Export steps (CSV)
   or read-only key instructions (API) are shown for the chosen system.
3. **Data.** CSV: one file per entity; each file is read once to count rows, sample five rows and
   collect pipeline and stage labels. API: connect with the key, then preview the first page.
4. **Map.** Every CSV column gets a target, with smart defaults from column names (GoHighLevel, HubSpot
   and Salesforce export headings are recognised). Unknown contact columns default to custom fields
   named after the column; old-system bookkeeping (created/updated dates, owners, opt-out and consent
   flags, internal IDs) defaults to *Don't import*. A live preview shows the first rows as they will be
   created. Deals show the detected pipelines and stages with an approval checkbox.
5. **Review.** Summary, the rules above and the confirmation checkbox.
6. **Import.** Per-entity progress, imported / skipped / not imported counts, pause, resume, retry and
   an issues list that can be downloaded.

After the import, choose **Review my cutover with AI** or **Draft my follow-ups with AI** to turn your process description and goals into paused drafts. Review recipients, timing, consent and reply conditions, then run a dry preview before enabling any rule. External agents can use **Copy cutover prompt** or **Copy workflow prompt**.

An MCP client can call `integration_setup` with `provider` set to `import` to get the workspace link and the migration instructions. Credentials and bulk import stay in the admin wizard.

## AI planning privacy

`buildGuidePrompt` only includes the CRM name, the chosen method and entities, CSV column names (or API
field names), optionally selected Salesforce report names, pipeline and stage labels, and the workflow and goal text the admin typed. It never
includes record values or keys, and it tells the assistant not to ask for them. The Plan step warns
the admin not to paste customer details into the free-text boxes.

## API keys

The key is typed into a password field on the Data step and sent once to `import/source` with
`action: 'connect'`. It is cleared from component state immediately after the request, is never put in
the checkpoint, prompt, batch requests or browser storage, and is never shown again. The UI asks for
read-only scopes and suggests revoking the key after the migration.

## Field mapping

| Target | Contacts | Deals | Notes |
| --- | --- | --- | --- |
| Source record ID | `externalId` | `externalId` | Used to skip duplicates on re-runs and to link deals |
| First / last name | combined into `name` | | |
| Full name | `name` | | |
| Company, Email, Phone | `company`, `email`, `phone` | Email: `email` | Emails are lower-cased; deal email links to a contact |
| Tags | `tags` | | Split on `,` `;` `|` or a JSON array, de-duplicated, sent comma-separated |
| Notes | `notes` | `notes` | Several note columns are joined with new lines |
| Custom field | `customFields[column]` | | Up to 60 per row |
| Deal title, Contact source ID | | `title`, `contactExternalId` | |
| Pipeline, Stage | | `pipeline`, `stage` | Labels |
| Value | | `value` | `$1,234.50`, `1.234,50 €`, `(200)` become plain decimals |

All values are trimmed strings, capped at 10,000 characters. A row with no mapped values is counted as
not imported locally and never sent. Contacts need at least one of name, email, phone or company
mapped; deals need a title column. Missing source IDs or stage columns produce warnings, not blocks.

Over the API, rows arrive with canonical keys already. Contact extras become custom fields when
**Keep other fields as custom fields** is on, except bookkeeping fields (`firstName`, `lastName`,
`ownerId`, timestamps, `timezone`, pipeline/stage IDs). Salesforce opportunity custom fields can be added to notes. Other deal extras are skipped.

## Matching

A source ID, email or phone identifies a contact. With no email, phone matching removes common formatting. A duplicate source ID or matching address skips creation. A new external ID can link to an existing contact via a match. A conflicting or ambiguous match is flagged. Different systems with overlapping IDs must use different source labels. A deal with an unresolved contact reference is flagged. Deals without a source ID use the title, pipeline and contact reference to detect repeats. Include stable deal IDs to distinguish repeat sales. Imported deals belong to the importing admin. Newly created stages start open, so review and mark won or lost stages manually before relying on forecasts.

## Pipelines and stages

CSV: distinct pipeline / stage labels are collected from the deals file (first 25 pipelines and 60
stages each), and re-collected if the pipeline or stage column mapping changes. A deal with a stage but
no pipeline is grouped under `Imported`. API: the `pipelines` action supplies IDs and names.

If the admin approves, the list is sent as `pipelines` on the first deal batch only (CSV pipeline and
stage IDs are their labels). Without approval, nothing is sent and the backend matches existing stages
by name; anything unmatched goes to the Imported stage.

## Transfer, batching and large files

CSV files are streamed with `Blob.stream()` and an incremental RFC 4180 parser (quoted fields, escaped
quotes, embedded newlines and CRLF across chunk boundaries, BOM, and `,` `;` tab `|` delimiters detected
from the header). Only the current batch is held in memory, so 50,000+ row files work: in local testing
a 50,500-row, 4.6 MB file was analysed in about 0.25 s and fully sent in about 16 s against a mock
backend.

Each run (one entity from one source) gets a `crypto.randomUUID()` `runId`, reused for every batch of
that run, and batches are numbered from 0. Contacts run before deals so deals can link to them. Each
request is:

```json
{ "action": "batch", "source": "highlevel", "entity": "contacts", "runId": "…", "batch": 0,
  "rows": [{ "externalId": "…", "name": "…", "customFields": { "…": "…" } }],
  "pipelines": [] }
```

Batches hold at most 200 rows and stay under 480 KB of JSON (the backend limit is 600,000 bytes), with room
reserved for `pipelines` on the first deal batch. `source` is `highlevel`, `hubspot`, `twenty` or `salesforce`
for those systems in both CSV and API modes (so re-importing the same records by either method skips
them), and `other` or `other:<label-slug>` (max 80 characters) for other CRMs.

API mode reads one page (at most 100 records) at a time with the adapter's cursor, splits it into
batches and sends them before reading the next page.

## Errors, retry and resume

- A failed page read or batch is retried automatically three times (after 1 s, 3 s and 8 s). If it
  still fails, the import stops with the error and a **Retry** button.
- A retry or resume re-sends the same `runId` and batch number, so a batch the server already stored
  comes back with `replayed: true` instead of creating duplicates.
- **Pause** stops after the current request. Closing the module also pauses.
- Issues returned by the backend (`row` is the offset within the batch) are mapped back to spreadsheet
  row numbers (header = row 1) or the source record ID for API imports. Up to 1,000 are kept and can be
  downloaded as CSV. The list holds locations and reasons only, no record contents.

After every confirmed batch a checkpoint is saved to `localStorage`
(`execution-import-checkpoint`). It contains only non-secret progress: system, source identity,
method, entities, approval flags, and per entity the run ID, next batch number, CSV row offset or API
page cursor, counts, file name / size / modified time and the column mapping (column names only). It also stores cutover choices and whether a final pass is pending. Keys, free-text planning notes and record values are excluded. This browser holds one checkpoint. Completing the first pass of a staged move keeps the reminder until the final pass finishes or the checkpoint is discarded. Starting another import can replace it.

When the module opens with a checkpoint, a **Paused import found** banner offers **Resume** or
**Discard**. CSV resumes need the same file again (matched by name, size and modified time); records
before the saved offset are skipped while streaming. API resumes refetch the saved page cursor and skip
batches of that page that were already confirmed.

## Testing

```sh
npx vitest run src/import-csv.test.ts   # parser, mapping, batching, prompt, checkpoint
npm run pilot:scale  # upgrade a synthetic workspace, import 52,000 contacts and 201 deals, then check web inquiries
npx tsc --noEmit
```

The UI was also exercised locally in Chromium against a mocked `/api/import` and `/api/import/source`:
a 50,500-row contact CSV and a 1,200-row deal CSV through every step, forced batch failures beyond the
retry limit, retry, pause, resume, resume after a page reload, the API connect / preview / import flow,
and a 390 px wide demo view. No live provider or backend was called.
