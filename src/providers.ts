export const providerFields = {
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
export interface Status {
  configured: Record<Exclude<Provider, 'google'>, boolean>
  socialEnabled: boolean
  automationEnabled: boolean
  unsubscribeEnabled: boolean
}

export const docs: Record<Provider, [string, string]> = {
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
    'Enable the Gmail API. Create a web OAuth client with the redirect URI below. Save the client, then authorize sending as the account owner.',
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
    'Connect your social accounts in AdaptlyPost. Use a workspace API key with account and post read access and permission to publish.',
  ],
  robinreach: [
    'https://robinreach.com/en/api',
    'Connect your profiles in RobinReach. Generate an API key in Integrations with access to read profiles and create, publish and read posts.',
  ],
  zernio: [
    'https://zernio.com/dashboard/api-keys',
    'Connect your Instagram, TikTok, Facebook Page or LinkedIn account in Zernio. Use an API key scoped to the CRM’s profile and the connected accounts it can publish to.',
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
      (provider === 'google' ? ' Request only the gmail.send scope.' : '') +
      (provider === 'twilio'
        ? ' Ask whether I need calls, text workflows or incoming texts. For incoming SMS, set TWILIO_AUTH_TOKEN and TWILIO_INBOX_EMAIL privately on the host, check PUBLIC_URL and route messages via HTTP POST to ' +
          origin +
          '/api/twilio/inbound. Keep the Auth Token separate from the API key secret. For voice ask for the voice-twilio setup guide.'
        : '') +
      ' Guide me through any missing steps. I will enter secrets in Settings > Integrations and complete any consent screen. Keep keys out of chat and leave sending disabled until I approve.',
  }
}
