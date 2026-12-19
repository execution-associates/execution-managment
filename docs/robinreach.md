# RobinReach publishing adapter

`worker/robinreach.ts` publishes one social post to one connected RobinReach profile. It was written
from RobinReach's public documentation only. No live call was made and no credential was used, so
every behaviour below that the documentation leaves open is unverified until someone tests it with a
real key.

## Sources

- Overview: <https://robinreach.com/en/api>
- OpenAPI reference: <https://robinreach.com/api-docs>, spec root
  `https://robinreach.com/api-docs/v1/swagger.yaml` with `paths/*.yaml` and `components/*.yaml`

## Exports

| Function | RobinReach call | Result |
| --- | --- | --- |
| `listAccounts(key)` | `GET /social_profiles` | Facebook, Instagram, TikTok, LinkedIn, X and Google Business Profile profiles as `SocialAccount` with `provider: 'robinreach'` |
| `preparePost(key, post)` | `GET /social_profiles`, then `POST /attachments` when the post has media | Request body for `submitPost` |
| `submitPost(key, prepared, requestId)` | `POST /posts` | Remote post ID as a string |
| `checkPost(key, id, post)` | `GET /posts/{id}` | `publishing`, `published` or `review` |

The parent module supplies the key, validates channels, media and consent, and calls these at the due
time. The adapter repeats only the checks it needs to fail closed.

## Transport

- Base URL is fixed: `https://robinreach.com/api/v1`. Paths are built from validated IDs only.
- The key travels in `Authorization: Bearer`. The documented `api_key` query parameter is never used.
- Redirects are refused, requests time out after 12 seconds (25 seconds for the media import), and
  response bodies over 512 KB are discarded.
- Error messages carry the HTTP status only. Remote error text is never forwarded.

| Result | `ProviderError.kind` |
| --- | --- |
| No response, timeout, redirect, HTTP 408, 409 or 5xx, unreadable 2xx body, 201 without a valid `post_id` | `uncertain` |
| HTTP 429 | `retry` |
| Any other 4xx, including 401, 403, 404 and 422 | `permanent` |

## How a post is published

RobinReach documents `draft`, `scheduled` and `pending_approval` as the only create statuses. It has
no "publish on create". The adapter therefore creates the post as `scheduled` with `publish_time` two
minutes after the submit call, in UTC, and RobinReach's scheduler publishes it.

`POST /posts/{id}/publish_now` is documented but not used. It would be a second non-idempotent POST,
and its behaviour on a post that is already scheduled is not documented.

## Limitations

- **Posts go out about two minutes after the CRM's due time**, plus RobinReach's own queue delay.
  Whether RobinReach accepts a `publish_time` this close to the present is unverified.
- **No idempotency.** RobinReach documents no idempotency key, so `requestId` is not sent. An
  `uncertain` submit result can mean the post exists in RobinReach. It must be reviewed in the
  RobinReach dashboard before the post is scheduled again, or it may publish twice.
- **TikTok video** requires a preview, consent and acceptance of the account interaction defaults. The [API schema](https://robinreach.com/api-docs/v1/components/schemas.yaml) exposes privacy and AI labeling. For commercial disclosures or custom interactions choose AdaptlyPost or Zernio. X and Google Business Profile use the selected RobinReach profile (twitter or google_profile).
- **Use a brand API key.** The adapter never sends `brand_id`. Without it, RobinReach scopes a request
  to the company that owns the key. What a master key lists across several brands is not documented.
- **Account ID type is ambiguous.** The spec gives a profile `id` as a string in the list response and
  as an integer in `social_profile_ids` and in the post response. The adapter accepts either, sends
  all-digit IDs as integers and anything else as a string. If RobinReach returns non-numeric IDs, the
  create call may be rejected with HTTP 422.
- **Platform names are inferred.** The spec has no platform enum. `facebook`, `instagram`, `tiktok`,
  `twitter`, `google_profile` and `linkedin` are taken from the `platform_options` keys and the documented examples. A profile with
  any other value is not listed.
- **Facebook and LinkedIn profile kinds are not distinguished.** The list response has no field that
  separates a Facebook Page from another Facebook profile kind, or a LinkedIn member from a LinkedIn
  company page. Every `facebook` and `linkedin` profile is offered.
- **No connection status.** The list response has no status field, so a disconnected profile is found
  only when RobinReach rejects or fails the post.
- **Account list is not paginated.** No pagination is documented. A list over 1,000 entries is
  rejected.
- **Media is imported into the RobinReach library first.** `media_urls` is documented as taking URLs
  of media uploaded to RobinReach, so `preparePost` sends the public URL to `POST /attachments` as
  `file_url` and uses the returned `url`. Each call to `preparePost` with media adds a library entry
  and counts against the plan's media limit (HTTP 403 when reached). One image or video per post.
- **Instagram always needs media.** An image is sent as `post_type: 'post'` and a video as
  `post_type: 'reels'`. Stories, carousels, collaborators and the other documented options are not
  used. Facebook and LinkedIn use RobinReach's defaults.
- **Text-only posts** are sent for Facebook and LinkedIn. `content` is required by the spec. A
  media-only post sends it as an empty string, which RobinReach may reject.
- **Approval workflows.** If the workspace routes API posts to approval, or the post is held as a
  draft, `checkPost` returns `review`. It also returns `review` for `failed`, `incomplete`, `rejected`
  and `deleted`, for any unknown status, and when the post does not contain exactly the one expected
  profile.
- **Status fields differ between two parts of the spec.** The `GET /posts/{id}` response lists profile
  `id`, `name` and `platform`. The `Post` schema adds per-profile `status`, `remote_post_url` and
  `failure_reason`. The adapter reads all of them when present and falls back to the post-level
  status when the profile has none.
- **The published link is optional.** `remote_post_url` is returned only when it is an HTTPS link on
  the platform's own domain. Otherwise the post is reported as published without a link.
- **Rate limits.** Documented as 100 requests a minute in general. Post creation is given as 100 a
  minute in one place and 100 an hour in another. HTTP 429 is reported as `retry`.
- **API access depends on the RobinReach plan.** The spec names the Bloom, Thrive and Scale plans.

## Tests

`worker/robinreach.test.mjs` mocks `fetch` and covers account filtering, account and platform
verification, the media import, the submit body, every uncertain submit result, and status mapping.
