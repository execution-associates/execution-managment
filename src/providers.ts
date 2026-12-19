export const directNetworks = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  x: 'X',
} as const
export type DirectNetwork = keyof typeof directNetworks
export const directKeys = Object.keys(directNetworks) as DirectNetwork[]
export function isDirect(provider: unknown): provider is DirectNetwork {
  return typeof provider === 'string' && Object.hasOwn(directNetworks, provider)
}
export const providerFields = {
  facebook: ['FACEBOOK_PAGE_TOKEN'],
  instagram: ['INSTAGRAM_USER_TOKEN'],
  linkedin: ['LINKEDIN_MEMBER_TOKEN'],
  x: ['X_USER_TOKEN'],
  cloudflare: ['EMAIL_FROM', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_EMAIL_API_TOKEN'],
  resend: ['RESEND_API_KEY', 'RESEND_FROM'],
  gmail: ['GMAIL_USER', 'GMAIL_APP_PASSWORD'],
  google: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  twilio: ['TWILIO_ACCOUNT_SID', 'TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET', 'TWILIO_FROM'],
  textlink: ['TEXTLINK_API_KEY'],
  stripe: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
  composio: ['COMPOSIO_API_KEY', 'COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID', 'COMPOSIO_LINKEDIN_AUTHOR_URN'],
  zernio: ['ZERNIO_API_KEY'],
  adaptlypost: ['ADAPTLYPOST_API_KEY'],
  robinreach: ['ROBINREACH_API_KEY'],
} as const
export type Provider = keyof typeof providerFields
export const names: Record<Provider, string> = {
  cloudflare: 'Cloudflare Email',
  facebook: 'Facebook Pages',
  instagram: 'Instagram Direct API',
  linkedin: 'LinkedIn Direct API',
  x: 'X Direct API',
  gmail: 'Gmail app password',
  google: 'Gmail OAuth',
  twilio: 'Twilio',
  textlink: 'TextLink',
  stripe: 'Stripe Checkout',
  resend: 'Resend',
  composio: 'Composio',
  zernio: 'Zernio',
  adaptlypost: 'AdaptlyPost',
  robinreach: 'RobinReach',
}
export const publisherPrices = {
  adaptlypost: 'https://adaptlypost.com/pricing',
  robinreach: 'https://robinreach.com/pricing',
  zernio: 'https://zernio.com/pricing/',
  composio: 'https://composio.dev/pricing',
} as const
export type Publisher = keyof typeof publisherPrices
export const publishers = Object.keys(publisherPrices) as Publisher[]
export const publisherNetworks = 'Facebook Pages, Instagram, LinkedIn, TikTok, X and Google Business Profile'

export const publisherDetails = {
  adaptlypost: 'Checks posts before publishing. API access on every plan.',
  robinreach: 'Organize profiles by brand. Allow about two extra minutes for scheduled posts.',
  zernio: 'Scope API access by profile. Check separate X usage fees.',
  composio: 'LinkedIn text posts only in this calendar.',
}
export function publishingPrompt(configured: Publisher[] = []) {
  return [
    'Help me choose a social publishing connection for Execution Managment. Ask me first about my networks, number of profiles and brands, posts per month, media formats, budget and existing subscriptions. Wait for my answers.',
    'The CRM calendar supports ' +
      publisherNetworks +
      ' via AdaptlyPost, RobinReach and Zernio. Google supports standard text updates with one optional JPEG or PNG here. Other networks advertised by these providers may require their own dashboard.',
    'TikTok video works through all three. AdaptlyPost supports interaction settings and commercial disclosures. RobinReach uses profile defaults for noncommercial video only. Zernio checks creator settings and also supports TikTok photos.',
    ...publishers.map((key) => names[key] + ' ' + publisherPrices[key] + ' - ' + publisherDetails[key]),
    'Direct connections support one profile per network for Facebook Page text or photos, Instagram JPEG or Reels, LinkedIn text and X text.',
    configured.length
      ? 'Already configured here (access unverified): ' + configured.map((key) => names[key]).join(', ') + '.'
      : '',
    'Compare the lowest suitable API-enabled plans and direct options, including profile limits, X fees and setup effort. Verify current official prices and cite links or tell me what to check if you cannot browse. Do not guess prices. Recommend one option and one alternative, then walk me through Social calendar > Connect accounts after I choose. Never ask for credentials in chat, change settings, purchase or publish.',
  ]
    .filter(Boolean)
    .join('\n')
}

export interface Status {
  configured: Record<Exclude<Provider, 'google'>, boolean>
  socialEnabled: boolean
  automationEnabled: boolean
  unsubscribeEnabled: boolean
}

export const docs: Record<Provider, [string, string]> = {
  facebook: [
    'https://developers.facebook.com/apps/',
    'Choose your Meta app and Page. Request pages_manage_posts and pages_read_engagement. Generate a Page access token for the correct Page. Supports text and photos.',
  ],
  instagram: [
    'https://developers.facebook.com/apps/',
    'Use Instagram Login for a professional account. Authorize instagram_business_basic and instagram_business_content_publish. Paste the Instagram user token for JPEG posts or Reels.',
  ],
  linkedin: [
    'https://www.linkedin.com/developers/apps',
    'Enable Share on LinkedIn and Sign In with LinkedIn using OpenID Connect. Authorize openid, profile and w_member_social. Paste the member access token for text posts.',
  ],
  x: [
    'https://console.x.com/',
    'Enable OAuth 2.0 with read and write access. Authorize users.read, tweet.read and tweet.write in user context. Use a user access token for text posts. App-only tokens cannot post.',
  ],
  cloudflare: [
    'https://developers.cloudflare.com/email-service/api/send-emails/workers-api/',
    'Activate Email Sending for your domain. Use a verified sender for transactional messages. Without an EMAIL binding, supply an account token with Email Sending Write.',
  ],
  resend: [
    'https://resend.com/api-keys',
    'Verify a domain in Resend and create a sending-only API key for that domain.',
  ],
  gmail: [
    'https://myaccount.google.com/apppasswords',
    'Enable 2-Step Verification on an eligible Google account, then generate an app password for SMTP.',
  ],
  google: [
    'https://console.cloud.google.com/apis/credentials',
    'Enable Gmail API in your Google Cloud project. Configure the consent screen and create a Web application OAuth client. Register the exact redirect URI below. Save the ID and secret here, then click Authorize Gmail. Google requires consent for sending. A plain API key cannot send email.',
  ],
  stripe: [
    'https://dashboard.stripe.com/apikeys',
    'Use a restricted key for Checkout Sessions. Register a webhook for checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.expired and checkout.session.async_payment_failed.',
  ],
  twilio: [
    'https://console.twilio.com/',
    'For SMS use your Account SID, API key SID, API key secret and an SMS-enabled number with country code. TextLink is another option for outbound SMS. For phone calls use Voice setup in Integrations.',
  ],
  textlink: ['https://textlinksms.com/', 'Connect your sending device in TextLink and create an API key.'],
  composio: [
    'https://platform.composio.dev/',
    'Connect your LinkedIn account in Composio. Enter the matching author URN and connected account ID for scheduled text posts.',
  ],
  adaptlypost: [
    'https://adaptlypost.com/docs/api-create-post',
    'Connect your social accounts in AdaptlyPost. For TikTok select a plan with video publishing and API access. Use a workspace API key with account and post read access and permission to publish.',
  ],
  robinreach: [
    'https://robinreach.com/en/api',
    'Connect your profiles in RobinReach. For TikTok use non-commercial videos with the provider’s interaction defaults. Generate an API key in Integrations with access to read profiles and create, publish and read posts.',
  ],
  zernio: [
    'https://zernio.com/dashboard/api-keys',
    'Connect your social accounts or Google Business Profile location in Zernio. Check X usage fees before publishing. Use an API key scoped to the CRM’s profile and the connected accounts it can publish to.',
  ],
}

export function providerGuide(provider: Provider, origin: string) {
  const callback =
    provider === 'google'
      ? origin + '/api/providers/google/callback'
      : provider === 'stripe'
        ? origin + '/api/stripe/webhook'
        : undefined
  return {
    provider,
    name: names[provider],
    setup: docs[provider][1],
    url: docs[provider][0],
    callback,
    fields: providerFields[provider],
    ...(provider === 'google' ? { scope: 'https://www.googleapis.com/auth/gmail.send' } : {}),
    instructions:
      'Help configure ' +
      names[provider] +
      ' on my self-hosted Execution Managment workspace at ' +
      origin +
      '. ' +
      docs[provider][1] +
      (callback ? ' Use ' + callback + '.' : '') +
      (['robinreach', 'adaptlypost', 'zernio'].includes(provider)
        ? ' Supported here: ' +
          publisherNetworks +
          '. Check the API plan and usage fees at ' +
          publisherPrices[provider as Publisher] +
          '. Let me choose. Do not send to drafts.'
        : '') +
      (provider === 'google' ? ' Request only the gmail.send scope.' : '') +
      (provider === 'twilio'
        ? ' Ask whether I need calls, text workflows or incoming texts. For incoming SMS, set TWILIO_AUTH_TOKEN and TWILIO_INBOX_EMAIL privately on the host, check PUBLIC_URL and route messages via HTTP POST to ' +
          origin +
          '/api/twilio/inbound. Keep the Auth Token separate from the API key secret. For voice ask for the voice-twilio setup guide.'
        : '') +
      ' Open the official developer page at ' +
      docs[provider][0] +
      '. Ask what I already have, then walk me through one step at a time, including app approval and token renewal where needed. Never read credentials, paste them in a prompt, log them, or make a test post or send without my approval. Guide me through any missing steps. I will enter secrets in Settings > Integrations and complete any consent screen. Keep keys out of chat and leave sending disabled until I approve.',
  }
}
