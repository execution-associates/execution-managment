# AdaptlyPost publishing adapter

`worker/adaptlypost.ts` publishes one CRM social post to one AdaptlyPost account. It was written from the
public AdaptlyPost documentation only. No live call was made and no credentials were used, so the first
real post must be checked in the AdaptlyPost dashboard.

Sources (read 2026-12-18): `https://adaptlypost.com/docs/` pages `introduction`, `authentication`,
`api-social-accounts`, `api-create-post`, `api-validate-post`, `api-get-post`, `api-post-results`,
`api-list-posts`, `api-media-upload` and `platform-configs`.

## Exports

| Export | Behaviour |
| --- | --- |
| `listAccounts(key)` | Active Facebook Page, Instagram, TikTok, LinkedIn, X and Google Business Profile accounts, each with `provider: 'adaptlypost'`. |
| `preparePost(key, post)` | Validates the post, verifies the account ID and platform, runs the provider dry run, returns the request body. |
| `submitPost(key, prepared, requestId)` | Rebuilds the body from allowed fields, creates the post, returns the remote post ID. |
| `checkPost(key, id, post)` | Returns `publishing`, `published` or `review` for the submitted account. |

The parent dispatch supplies the API key, validates channels, media approval and consent, and calls
`submitPost` from cron at the due time.

## Requests

All requests go to the fixed base `https://post.adaptlypost.com/post/api/v1` with
`Authorization: Bearer <key>`, a 12 second timeout, `redirect: 'error'` and a 1 MB response limit.

| Call | Request |
| --- | --- |
| Accounts | `GET /social-accounts` |
| Dry run | `POST /social-posts/validate` |
| Create | `POST /social-posts` |
| Status | `GET /social-posts/:id` |

The create body holds exactly one destination:

```json
{
  "platforms": ["LINKEDIN"],
  "linkedinConnectionIds": ["<account id>"],
  "contentType": "TEXT",
  "text": "…",
  "timezone": "UTC"
}
```

- Facebook uses `pageIds`, Instagram uses `instagramConnectionIds`, LinkedIn uses `linkedinConnectionIds`, X uses `twitterConnectionIds`, and Google Business Profile uses `googleBusinessConnectionIds`.
- `contentType` is `TEXT`, `IMAGE` or `VIDEO`. Media posts add `mediaUrls` with the single `post.mediaUrl`.
- `scheduledAt` is never sent, so AdaptlyPost publishes immediately. `timezone` is required by the API.
- Only TikTok sends a per-platform config. AdaptlyPost defaults apply on the other networks.

The API key needs `accounts.read`, `posts.read`, `posts.draft` and `posts.publish`. The adapter does not
send `X-Workspace-Id`; the key's default workspace is used.

## Platform support

| Platform | Text only | Image or video |
| --- | --- | --- |
| Facebook Pages | Yes | Yes |
| LinkedIn | Yes | Yes |
| X | Yes | Yes |
| Google Business Profile | Yes | One JPEG or PNG with text |
| Instagram | No | Yes (required) |
| TikTok | No | Video only |

The CRM requires an approved preview and explicit consent. It sends one `tiktokConnectionIds` destination and [TikTok settings](https://adaptlypost.com/docs/platform-configs) including visibility, interactions, AI and brand disclosures, with `sendAsDraft: false`. Confirm the allowed options on your profile before scheduling. If the service indicates a manual or draft fallback, check the provider before trying again.

A Facebook Page is listed under its `pageId` when AdaptlyPost returns one, because post status responses
identify the Page by `pageId`.

## Failure handling

- **No idempotency key is documented.** `requestId` is validated but not sent. A create is attempted once.
- Create results are final (`permanent`) only for HTTP 400, 401, 403, 404, 413, 415 and 422. Network
  errors, timeouts, redirects, unreadable or oversized bodies, a missing post ID and every other status
  (including 409, 429 and 5xx) are `uncertain`. The post must be checked in AdaptlyPost before it is
  scheduled again.
- Reads and the dry run report HTTP 429 as `retry`; nothing has been published at that point.
- Error messages contain only the HTTP status and the provider's machine code when it is a plain
  identifier. Provider message text, `errorMessage` and `issues` are never shown or stored.
- `checkPost` returns `published` only when the response has the same post ID, exactly one destination,
  and that destination matches the platform and account ID with status `PUBLISHED`. The permalink is kept
  only when it is an HTTPS URL on the platform's own domain. Failed, partially failed, draft, awaiting
  approval, manual publishing and any unrecognised state return `review`.

## Limitations

1. **External media URLs are not documented as accepted.** The docs describe `mediaUrls` as URLs returned
   by the upload endpoint (`POST /upload-urls`, then `PUT` to a presigned URL). The adapter does not
   upload, because that would mean fetching arbitrary media from the Worker. It passes the public URL and
   relies on the dry run to reject it. If AdaptlyPost refuses external URLs, media posts fail at
   `preparePost` with nothing published, and an upload step has to be added.
2. **Response shapes are not documented.** No success example exists for accounts, create, validate or
   get post. The adapter accepts a bare value or one wrapper (`data`; for lists also `accounts`,
   `socialAccounts`, `items`) and reads the post ID from `id` or `postId`. Anything else fails closed:
   an account list error, a rejected dry run, an `uncertain` create or a `review` status.
3. **The dry run is not a guarantee.** AdaptlyPost states it does not check platform processing, duplicate
   content, platform rate limits, live account access or video duration. LinkedIn rejects text that
   repeats an earlier post.
4. **Approval workspaces.** A create may return an ID for a post that awaits approval. `checkPost` then
   reports `publishing` until the parent's deadline, or `review` if AdaptlyPost holds it as a draft.
5. **Account listing has no documented pagination or filters.** One request is made and at most 500
   entries are read.
6. **Rate limits are not documented.** There is no `Retry-After` handling.
7. One account, one media item and no carousels, documents, stories, first comments, link cards or
   alt text.
8. Media size and format are checked only by file extension here and by the dry run at AdaptlyPost.

## Tests

`worker/adaptlypost.test.mjs` mocks `fetch`; it makes no network calls. Run
`npx vitest run worker/adaptlypost`.
