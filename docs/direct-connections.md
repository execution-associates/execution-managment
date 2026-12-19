# Choose how your team connects

An admin can open **Social calendar → Connect accounts** (or **Manage accounts**), **Inbox → Connect accounts**, or **Settings → Integrations**. Pick a connection and use **Copy AI setup instructions** for help. With a personal MCP key, an admin can grant the `integration_setup` read tool for the same guidance. It returns field names and setup instructions, never stored values.

## Compare social publishing services

AdaptlyPost, RobinReach and Zernio all support Facebook Pages, Instagram, LinkedIn, TikTok, X and Google Business Profile in the CRM. Use **Help me decide** for a guided comparison, or **Copy AI prompt** for another chat. The prompt includes the names of configured services, never connected account IDs or credentials. Check the linked plans for API access, profile limits and X fees. [Composio](https://composio.dev/pricing) supports LinkedIn text here.

### TikTok differences

Connect your TikTok profile in the service you choose. Check whether your plan includes API publishing, how many profiles it covers, and what it costs at your expected volume. Existing subscriptions can change which option costs least.

| Service and pricing | Choose it for | Check before scheduling |
| --- | --- | --- |
| [AdaptlyPost](https://adaptlypost.com/pricing) | Video with interaction controls, AI and commercial disclosures | The CRM requests direct publication, validates the request with the service and checks for manual publishing or draft fallback. Confirm your media URL is accepted. |
| [RobinReach](https://robinreach.com/en/pricing) | Noncommercial video with visibility and AI labeling | Confirm the account's default comment, duet and stitch settings. Allow about two extra minutes. Choose another service for commercial disclosures. |
| [Zernio](https://zernio.com/pricing) | Video or a photo with live creator settings | Check the available privacy and interaction controls for the selected profile. |

1. Create a scoped key in [AdaptlyPost](adaptlypost.md), [RobinReach](robinreach.md) or [Zernio](social.md). Enter it in the matching CRM settings panel.
2. Start a post, select **TikTok** and choose the publishing account. You can connect multiple services. If your account is missing, check the profile connection and plan, refresh publishing or connect another service.
3. Add media, choose visibility, check disclosures and preview the content. Approve the destination. Check the scheduled time and enable publishing on the host only when ready.
4. Verify your first post with the service. Check any **Needs review** result before trying again. The CRM never switches providers to retry. There is no TikTok draft delivery mode. See [TikTok's publishing guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines/).

## Connect a social network directly

For one profile per network, create or use your own developer app. Authorize the profile at the provider. Paste the resulting access token into the matching private field. A developer app identifier alone cannot publish. Provider review, permissions or charges may apply.

| Direct connection | Permission to request | Supported here |
| --- | --- | --- |
| [Facebook Page](https://developers.facebook.com/docs/graph-api/reference/page/feed/) | Page access token with `pages_manage_posts` and `pages_read_engagement` | Text or a photo |
| [Instagram](https://developers.facebook.com/docs/instagram/platform/instagram-api/) | Instagram Login for a professional account with `instagram_business_basic` and `instagram_business_content_publish` | JPEG photo or Reel |
| [LinkedIn member](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin) | OpenID Connect and Share on LinkedIn with `openid`, `profile` and `w_member_social` | Text |
| [X](https://docs.x.com/x-api/posts/create-post) | OAuth 2.0 user token with `users.read`, `tweet.read` and `tweet.write` | Text |

The CRM checks the account identity on save and before dispatch. This cannot prove all publish permissions. Renew expiring direct tokens manually. Before changing profiles, review scheduled posts for the old profile. Composio remains available for LinkedIn text. See [scheduling and media](social.md) for dispatch settings.

## Send with Gmail

In **Inbox → Connect accounts**, choose **Gmail OAuth**. Enable the Gmail API, create a [Google web application OAuth client](https://developers.google.com/workspace/guides/create-credentials), register the callback URL shown in the CRM exactly, save the client ID and secret and choose **Authorize Gmail**. Approve [send-only access](https://developers.google.com/workspace/gmail/api/auth/scopes). An ordinary Google API key cannot authorize a mailbox. Eligible accounts can use an app password with SMTP instead.

Admins can choose **Inbox → Compose → Send with → Gmail** for a new plain-text message to one recipient. The workspace account sends it. Replies arrive in Gmail. This does not import Gmail history. Use the work inbox for attachments, copies, replies and forwards. Review existing Gmail workflows before changing the workspace account.

## Keep credentials private

- Sign in to the provider yourself. Keep tokens, client secrets, passwords and authorization codes out of chats, URLs, screenshots and Git. Have the assistant explain each field and pause while you fill it in.
- Configure the host's credential encryption key and HTTPS first. Limit who can manage connections and who can publish through connected accounts. Store only the permissions you need.
- If a credential is exposed, revoke it at the provider, replace it in the CRM and review pending sends. Removing a CRM connection does not revoke access at the provider.
