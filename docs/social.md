# Social publishing

The CRM can schedule Instagram, Facebook Page and LinkedIn posts through AdaptlyPost, RobinReach or Zernio. Zernio also handles TikTok. Existing Composio connections can continue publishing LinkedIn text posts. The calendar stores drafts and scheduled posts in the CRM. The scheduled job submits each post when its publish time arrives.

## Choose a publishing service

Open **Social calendar → Connect accounts** or **Manage accounts**. Use **Settings → Integrations** to change stored keys. You can connect several services. Each scheduled post uses the selected provider and account even if account IDs match. A failed connection never routes a post through another service. Anyone with Social access can schedule to the destinations you expose.

- [AdaptlyPost](adaptlypost.md) supports Facebook Pages, Instagram and LinkedIn. Set `ADAPTLYPOST_API_KEY` or save the key in Settings. Confirm that the provider accepts your media URL during validation.
- [RobinReach](robinreach.md) supports those same networks. Use a brand key in `ROBINREACH_API_KEY` or Settings. At the selected time the CRM schedules a RobinReach post about two minutes ahead, so allow for this delay. Media is added to the brand's library.
- Use Zernio for TikTok creator settings, previews and explicit consent. Composio handles LinkedIn text.

Keep `SOCIAL_PUBLISH_ENABLED` off until the account list, permission scopes and schedule have been reviewed. Never repeat a submission after an uncertain result before checking the destination.

## Connect Zernio

1. Connect the intended social accounts in a dedicated Zernio profile. Use a professional Instagram account and the Facebook Page you intend to publish to. In Zernio, select the intended LinkedIn profile or organization as part of account setup.
2. Create a Zernio API key scoped to that profile, with access to read the connected accounts and to write and read posts. In the CRM, open **Social calendar → Connect accounts** or **Settings → Integrations → Zernio**. Save the key in the encrypted credential store, or configure `ZERNIO_API_KEY` as a deployment secret. The credential store requires `CREDENTIALS_KEY`.
3. Confirm the intended accounts appear in **Publishing account** when you open a new post. Anyone with Social access can schedule posts to the accounts exposed by that key.
4. Deploy the database migrations and ensure that the installation runs its minute job. Review pending dates before explicitly setting `SOCIAL_PUBLISH_ENABLED=true`. A paused installation still tracks previously submitted posts.

See the [Zernio account connection guide](https://docs.zernio.com/guides/connecting-accounts), [Zernio API keys](https://docs.zernio.com/api-keys/create-api-key), and the [API v2 reference](https://docs.zernio.com/v2).

## Schedule

Choose a platform and publishing account, enter the post content, choose **Scheduled** and enter a future time in the calendar’s displayed time zone. Edit the scheduled post or change it back to a draft before the scheduled job submits it. X is available for planning.

Review the calendar before changing the Facebook Page or LinkedIn destination for a connected Zernio account. Scheduled posts use the destination selected for that account ID at publishing time.

- Instagram and TikTok require one image or video. Facebook Pages and LinkedIn through Zernio can use text alone or attach one image or video.
- Upload the image or video in the post editor, or enter a direct public HTTPS URL on your own media host. Confirm that the media is approved for publication. Zernio checks accessibility, file type and provider size limits before dispatch. CRM files are available for planning attachments only and are never sent to a publishing service.
- TikTok displays visibility and interaction settings for the selected creator and media type. After loading and checking the preview, explicitly consent to publishing and choose any required commercial or AI disclosure. TikTok photo text is limited to 90 characters in the CRM. Video privacy and duration depend on the account. See [TikTok publishing rules](https://docs.zernio.com/platforms/tiktok/posts).

## Upload post media

**Upload media** in the post editor stores the file with the post's publishing data, in the same storage as CRM files: the R2 `FILES` bucket on Cloudflare, or the VM's `DATA_DIR`. Uploads are separate from the Files module. They do not appear in anyone's file list, and a private CRM file is never made public by scheduling a post.

- Supported files: JPEG, PNG and WebP images up to 20 MiB, and MP4, MOV and WebM videos up to 95 MiB. WebP and WebM are accepted by TikTok only. The CRM checks the file signature against its type. Uploads count toward the uploader's storage quota.
- Each upload receives an unguessable address such as `https://www.example.com/social-media/<token>.mp4`. The CRM uses `WEBSITE_ORIGIN` when it is set, otherwise `PUBLIC_URL`. Uploads are refused unless one of these is a public HTTPS domain that publishing services can reach.
- The address serves the file without a login only while a post that uses it is due (scheduled time reached), publishing, published or in review. Before the scheduled time, for drafts and for failed posts it returns *Not found*. In the editor, members with Social access preview the media through their session. Until the upload is saved with a post, only the uploader can preview it.
- Responses are marked `no-store` and `noindex` and are served as inert, sandboxed media.
- Retention: an upload that no post uses is deleted 24 hours after it was last used, so remove it from a post or delete the post to discard it. Media of published posts is deleted `SOCIAL_MEDIA_RETENTION_DAYS` days (default 30, from 1 to 365) after publication is confirmed. Media of drafts, scheduled, failed and review posts is kept while the post exists. The publishing services keep their own copy.
- If a scheduled post's upload has been deleted, the post fails with a request to upload the media again. It is never sent without its media.

On Cloudflare, uploads stream to R2 and are limited by the Workers request body limit (100 MB on Free and Pro plans). If Cloudflare Access protects the CRM hostname and `WEBSITE_ORIGIN` is not set, add a bypass policy for `/social-media/*`. On a VM, allow request bodies of at least 96 MiB on `/api/social/media` in your reverse proxy, for example `client_max_body_size 96m;` in nginx, and keep `/social-media/*` publicly reachable. Apply migration `0016` before using uploads.

## Track a post

Use **Refresh publishing** to reload posts and connections. **Publishing** means the service has accepted the post and the CRM is checking for its outcome. **Published** means the destination confirmed publication. Open the published post using its link when available. TikTok can provide a public URL after publication is confirmed.

**Failed** means the CRM could not submit the post or received a definitive pre-publication rejection. Review the error, correct the configuration or content, and select a new future publish time. **Needs review** means a submission might have succeeded, changed while it was being sent, or requires action in the provider dashboard. With migration `0009`, pending provider jobs move to review after 24 hours. Check the original destination, then confirm that check in the calendar. **Remove review** only removes the local entry. **Return to drafts** creates a fresh unscheduled record without the prior publishing consent. Check for a live post before scheduling again.
