# API import sources

`worker/import-sources.ts` reads contacts, deals and pipelines from a customer's GoHighLevel
(LeadConnector), HubSpot, Salesforce or Twenty account so the CRM import can ingest them page by page. It was written from
the providers' public documentation only (checked 2026-12-18). No live call was made and no credential
was used, so every behaviour marked **unverified** below must be confirmed once with a real key.

The adapter is read-only. It never creates, updates or deletes anything at the provider and sends no
email, SMS or other outbound message.

## Route

`importSourceRoute(request, env, auth)` handles `POST /api/import/source`. The parent worker wires it
after `authenticate`. The route itself enforces:

- same-origin (`requireSameOrigin`), `POST`, `application/json`, body at most 4 KB
- `auth.member.role === 'admin'`, otherwise 403

Request body:

```json
{ "action": "connect|status|disconnect|page|pipelines",
  "source": "highlevel|hubspot|twenty|salesforce",
  "key": "...", "locationId": "...", "twentyOrigin": "...", "cursor": "...", "entity": "contacts|deals" }
```

| Action | Needs | Returns |
| --- | --- | --- |
| `connect` | `key`; `locationId` for GoHighLevel; optional `twentyOrigin` for self-hosted Twenty | `{connected: true, locationId?, twentyOrigin?}` after one read-only check |
| `status` | | `{connected, locationId?, twentyOrigin?}` from the stored credential, with no provider call |
| `disconnect` | | `{connected: false}` |
| `page` | optional `cursor`, `entity` (default `contacts`) | `{rows: Record<string,string>[], next?}` |
| `pipelines` | | `{pipelines: {id, name, stages: {id, name}[]}[]}` (deal pipelines) |

`page` returns at most 100 rows. The UI posts each page for ingest, then asks for the next page with
`next` as `cursor` until `next` is absent. A `page` call may send `locationId`; it must match the
connected one.

### Rows

Canonical keys are always present (empty string when the provider has no value). Extra fields appear
only when the provider returned a value.

| Entity | Canonical keys | Extra fields, when present |
| --- | --- | --- |
| contacts | `externalId`, `name`, `company`, `phone`, `email`, `notes`, `tags` | GoHighLevel: `firstName`, `lastName`, `source`, `address`, `city`, `state`, `postalCode`, `country`, `website`, `timezone`, `additionalEmails`, `additionalPhones`, `ownerId`, `dateAdded`, `dateUpdated`. HubSpot: `firstName`, `lastName`, `mobilePhone`, `jobTitle`, `website`, `address`, `city`, `state`, `postalCode`, `country`, `lifecycleStage`, `leadStatus`, `ownerId`, `createdAt`, `updatedAt` |
| deals | `externalId`, `contactExternalId`, `title`, `pipeline`, `stage`, `value`, `notes` | `pipelineId`, `stageId`, `status`, `source`, `ownerId`, `createdAt`, `updatedAt` (GoHighLevel); `pipelineId`, `stageId`, `contactExternalIds` (more than one associated contact), `closeDate`, `dealType`, `ownerId`, `createdAt`, `updatedAt` (HubSpot) |

- `tags` is a comma-separated list. HubSpot contacts have no tags, so it is always empty there.
- `notes` is empty for contacts on both providers. GoHighLevel notes and HubSpot notes are separate
  records that would need one request per contact, so they are not read. For deals, HubSpot's
  `description` fills `notes`; GoHighLevel has no equivalent.
- `contactExternalId` is the provider's contact ID, the same value as `externalId` on that provider's
  contact rows. A GoHighLevel opportunity without a contact, or a HubSpot deal with no associated
  contact, has an empty `contactExternalId`.
- `pipeline` and `stage` are names. If the pipeline list cannot be read (for example the key lacks the
  pipeline permission) they fall back to the IDs, which are always in `pipelineId` and `stageId`.
- GoHighLevel custom fields are not returned: the search response carries field IDs only.

### Cursors and resuming

`next` is opaque. For GoHighLevel it encodes the provider's own paging markers; for HubSpot it is the
`after` value. It contains no credential. Keep the last `next` that was ingested: posting it again
resumes exactly there, including after a rate limit, a timeout or a browser reload. Malformed or
mismatched cursors (for example a contacts cursor used for deals) return 400 without a provider call.

GoHighLevel's contact search does not give a reliable "last page" signal, so the final page is an empty
one: the adapter keeps paging until it gets zero contacts, which costs one extra request but cannot
stop early.

## Errors

Errors are `{error, retryAfter?, cursor?}`. Provider error text is never forwarded and the key is never
echoed. `cursor` is the caller's own cursor, returned on 429 and 502 so the import can resume there.

| Status | Meaning |
| --- | --- |
| 400 | Invalid input or cursor |
| 403 | Not an administrator, or cross-origin |
| 409 | `page` or `pipelines` before connecting |
| 422 | Provider rejected the key, the permission, the Location ID or the request. The message names the missing read scope |
| 429 | Provider rate limit. `retryAfter` (seconds) and a `Retry-After` header are sent when known |
| 502 | Provider unreachable, timed out or returned an unreadable response |
| 503 | `CREDENTIALS_KEY` is not set on the server |

Provider 401 and 403 are returned as 422 on purpose, so the browser app does not mistake a bad
provider key for an expired CRM session.

### Rate limits

- **GoHighLevel** ([rate limits](https://marketplace.gohighlevel.com/docs/other/rate-limits)): burst of
  100 requests per 10 seconds per Private Integration per location, and 200,000 per day shared by all
  tokens of the location. A 429 has no `Retry-After`. The adapter reads
  `X-RateLimit-Daily-Remaining` and `X-RateLimit-Daily-Reset` (milliseconds) for the daily limit and
  `X-RateLimit-Interval-Milliseconds` for the burst limit.
- **HubSpot** ([usage details](https://developers.hubspot.com/docs/api/usage-details)): 100 requests per
  10 seconds per app on Free and Starter, 190 on Professional and Enterprise; the daily limit (250,000
  to 1,000,000 by tier) is shared across the account and resets at midnight in the account's time zone.
  A 429 body has `policyName`; only the value `DAILY` is read, to tell a daily limit (no wait time is
  given) from a burst limit (`Retry-After` if sent, otherwise 10 seconds).

For GoHighLevel and HubSpot, one page costs one request, plus one pipelines request for a deals page. A deals page that hits the
pipelines request's rate limit fails as a whole so it can be retried; any other pipelines failure only
falls back to IDs.

## Salesforce

Follow the [setup and desktop assistant guide](salesforce.md) for permissions, consent, approval and mapping limits. Salesforce support has been tested with mocked responses only.

Use `source: "salesforce"`. For `connect`, supply `salesforceOrigin`, `clientId` and the consumer secret as `key`. Set `includeLeads: true` only when requested. Set `entity: "deals"` to check Opportunities first for a deals-only import. The server posts credentials to the My Domain OAuth token endpoint and makes GET requests for data. It accepts only an exact matching instance origin. It renews an expired session once per operation. A sign-in or permission failure returns 422 without the provider body.

- `connect` and `status` return the connected origin, lead choice and `connectionId`. Send that ID on subsequent calls. A replaced connection requires a fresh preview. Disconnect deletes the encrypted credential and cached schema. Reconnect to refresh metadata.
- `fields` accepts boolean `contacts` and `deals` selections. It uses [object describe](https://developer.salesforce.com/docs/platform/api-rest/guide/resources-sobject-describe.html) and returns the selected API names and counts of omitted custom fields. `pipelines` uses active Opportunity StageName values. Optional `reports` reads up to 50 visible [report names](https://developer.salesforce.com/docs/analytics/salesforce-analytics-rest-api/guide/sforce-analytics-rest-api-list-recentreports.html) only.
- `page` reads up to 100 records in ID order. The cursor is encrypted and connection-bound. Short [query pages](https://developer.salesforce.com/docs/platform/api-rest/guide/resources-query-more-results.html) are drained through same-version relative locators only. Contacts precede optional unconverted leads. Salesforce [API limit errors](https://developer.salesforce.com/docs/platform/api-rest/guide/errorcodes.html) return 429 with a retry delay when available. Resume the same page after capacity returns. Stop on any unresolved errors.
- Personal MCP calls use the same adapter, mapping and CRM batch writes. The desktop helper shares the adapter but keeps its Salesforce session in memory. Neither exposes credentials through the guide.

## Stored credentials

The key is sealed with the existing AES-GCM scheme in `provider_credentials` (`seal`, `readSecret`,
`CREDENTIALS_KEY`) under new names that nothing else reads:

| Source | Name | Contents |
| --- | --- | --- |
| GoHighLevel | `IMPORT_SOURCE_HIGHLEVEL` | `{"key", "locationId"}` |
| HubSpot | `IMPORT_SOURCE_HUBSPOT` | `{"key"}` |
| Salesforce | `IMPORT_SOURCE_SALESFORCE` | My Domain, client ID and secret, access token, schema cache, lead choice and connection ID |
| Twenty | `IMPORT_SOURCE_TWENTY` | `{"key", "twentyOrigin"}` |

These names are not in the list that `withCredentials()` loads, so the key never enters the Worker
environment, the assistant, a model prompt or a response. `connect` makes one read-only check first and
stores nothing if it fails. `disconnect` deletes the row.

## Key setup guidance

The same text is exported as `importSourceSetup` for the UI. Use a read-only key only.

### GoHighLevel

1. Open the sub-account to import from, then **Settings > Private Integrations**. If it is missing,
   enable Private Integrations in Labs.
2. **Create new integration**, name it, and tick only `contacts.readonly` and `opportunities.readonly`.
3. Copy the token immediately. GoHighLevel shows it once. It recommends rotating it every 90 days.
4. Copy the sub-account's **Location ID**. It is the ID after `/location/` in the sub-account address
   bar. (The GoHighLevel documentation does not say where to find it; this is **unverified**.)

Without `opportunities.readonly`, contacts import normally and deals and pipelines return a 422 that
names the missing scope.

### HubSpot

1. You need a super admin, or a user with the Developer tools permission.
2. HubSpot stopped allowing **new** legacy private apps on October 26, 2026. Create a **service key**:
   **Development > Keys > Service keys > Create service key**, then add `crm.objects.contacts.read`,
   `crm.objects.deals.read` and `crm.schemas.deals.read`.
3. An existing legacy private app still works: **Development > Legacy apps** > the app > **Auth** >
   **Show token**.
4. Paste the key (it starts with `pat-`). Service keys have the same rate limits as private apps and
   rotate every 3, 6 or 12 months if automatic rotation is enabled.

## Provider support

| | GoHighLevel | HubSpot |
| --- | --- | --- |
| Contacts | Yes | Yes |
| Deals / opportunities | Yes, with `opportunities.readonly` | Yes, with `crm.objects.deals.read` |
| Pipelines and stages | Yes, `GET /opportunities/pipelines` | Yes, `GET /crm/v3/pipelines/deals` |
| Contact notes, custom fields, tags on contacts | Tags yes; notes and custom field values no | None of these |

## Endpoints used

All requests use `Authorization: Bearer <key>`, fixed origins, no redirects, a 15 second timeout and a
1 MB response limit.

| Source | Request | Notes |
| --- | --- | --- |
| GoHighLevel `https://services.leadconnectorhq.com` | `POST /contacts/search` `{locationId, pageLimit: 100, searchAfter?}` | A search, not a write. Scope `contacts.readonly`. The plain `GET /contacts` list is documented as deprecated |
| | `GET /opportunities/search?locationId&limit=100&status=all&startAfter&startAfterId` | Scope `opportunities.readonly`. `meta.nextPageUrl` is never followed; only `meta.startAfter` and `meta.startAfterId` are reused |
| | `GET /opportunities/pipelines?locationId` | Scope `opportunities.readonly` |
| HubSpot `https://api.hubapi.com` | `GET /crm/v3/objects/contacts?limit=100&after&properties=...` | Up to 100 per request. `paging.next.after` is the cursor |
| | `GET /crm/v3/objects/deals?limit=100&after&properties=...&associations=contacts` | |
| | `GET /crm/v3/pipelines/deals` | |

HubSpot's list endpoints are used instead of its search API, which is capped at 10,000 results per query
and 5 requests per second.

## Unverified

- **GoHighLevel `Version` header.** The current reference says to send `v3` for these endpoints; the
  Private Integration guide's example uses `2021-07-28`. The adapter sends `v3` (the `highlevelVersion`
  constant). If a live call fails with a 4xx on every request, try `2021-07-28`, which also supports
  `POST /contacts/search` and `GET /opportunities/search`. That older version takes `location_id`
  rather than `locationId` for opportunities.
- **GoHighLevel pipeline scope** for opportunity search is documented as `opportunities.readonly`.
- **HubSpot `/crm/v3/` paths.** The current guides still document them, but the search reference and the
  service-key example use dated paths (`/crm/objects/2026-09/...`). Nothing marks `/crm/v3/` deprecated.
- **HubSpot scope for `GET /crm/v3/pipelines/deals`.** The scopes page lists no deal-pipeline scope.
  `crm.schemas.deals.read` is requested as the closest match. If the pipelines call returns 403 with it,
  deals still import with pipeline and stage IDs.
- **HubSpot response shapes** for deals (`associations.contacts.results[{id}]`) and pipelines
  (`results[{id,label,displayOrder,stages[]}]`) follow the v3 API; the fetched guides did not print them.
- **GoHighLevel Location ID location** in the UI (see above).
- No live call was made for any of this.

## Twenty

1. In Twenty, open **Settings → Developers → API** and create an API key. Assign a role with read
   permission for **People**. Add **Opportunities** read permission to import deals. Choose an
   expiration date and copy the key when it is displayed. Custom API-key roles on Twenty Cloud
   require the Organization plan. [Twenty API documentation](https://docs.twenty.com/developers/extend/api)
2. Select **Twenty** and **API connection** in the import wizard. Paste the key. Leave the origin
   blank for Twenty Cloud, which uses `https://api.twenty.com`.
3. For self-hosted Twenty, the server operator sets `TWENTY_IMPORT_ALLOWED_ORIGINS` to a comma-separated
   list of exact, lowercase HTTPS DNS origins such as `https://crm.example.com`. Approve only trusted
   public HTTPS endpoints whose DNS and TLS configuration the operator has verified. Ports other than
   the HTTPS default, credentials, IP literals, paths, query strings and fragments are rejected.
   The browser selects an already approved origin. The server checks the allowlist on each read and
   refuses redirects.

The connector calls `GET /rest/people` and `GET /rest/opportunities`, sorted by record ID, with up to
100 rows per request. It passes Twenty's opaque `pageInfo.endCursor` as `starting_after` when
`hasNextPage` is true. A Twenty cursor is valid only for the entity that produced it. Twenty Cloud
documents a limit of 100 requests per minute per workspace. A 429 pauses on the same page.

People import with their primary email and phone. The Companies relation ID is available as an
extra field. Company names, notes and custom Twenty objects are outside the direct import.
Opportunities link by Point of Contact ID. Amounts are converted from micros to the original currency
units. The destination uses a single amount field, so review any currency differences before import.
The connector proposes a single **Twenty Opportunities** pipeline with Twenty's standard New,
Screening, Meeting, Proposal and Customer stages. Custom stage codes can match existing destination
stages by name. Unmatched stages go to the Imported stage.

If you need company names, custom stage labels, or cannot create an appropriate API key, use the
CSV path. Use **Export View** on the People and Opportunities list views separately with the visible
columns and filters you need. Include People IDs and Opportunity Point of Contact IDs to preserve
links. Add a Pipeline column if needed and map it alongside Stage and Amount. Twenty stops exports
that exceed 1 GB or one hour, so use filtered batches for larger views. [Twenty export guide](https://docs.twenty.com/user-guide/data-migration/how-tos/export-your-data)

Twenty was checked against its public API documentation and mock fixtures. Live workspace behavior
and self-hosted version compatibility remain unverified.
