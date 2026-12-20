import { createHash } from 'node:crypto'
import { Config, ConfigProvider, Effect, Redacted } from 'effect'

// Everything the CRM's Alchemy stack reads from the environment is declared here, so
// `alchemy.run.ts` stays a list of Cloudflare resources. Plain settings are bound as
// `plain_text`; secrets are bound as `secret_text` and never written into the repo.
//
// `dev_*` and `test_*` stages run locally under `alchemy dev`: workerd, a local D1
// with the migrations applied, a local R2 bucket and state in `.alchemy/`. Every
// other stage deploys to Cloudflare. These helpers mirror the EXA template's stage
// convention.

export const APP_NAME = 'execution-managment'

export const isLocalStage = (stage: string) => /^(dev|test)[_-]/.test(stage)

/**
 * A stage's part in every physical Cloudflare resource name. The old Wrangler
 * config used the bare names (`execution-managment`, `execution-managment-files`),
 * so every Alchemy stage, including `prod`, carries its stage and never collides
 * with (or silently adopts) a Wrangler-created resource. Names are lowercase
 * letters, digits and hyphens; an unusual stage also gets a short hash so two
 * stages cannot sanitize to the same Cloudflare name.
 */
export const stageName = (stage: string) => {
  const trimmed = stage.trim().toLowerCase()
  const slug = trimmed.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  if (slug && slug === stage && slug.length <= 30) return slug
  const hash = createHash('sha256').update(stage).digest('hex').slice(0, 6)
  return `${slug.slice(0, 23) || 'stage'}-${hash}`
}

export const resourceNames = (stage: string) => {
  const prefix = `${APP_NAME}-${stageName(stage)}`
  return {
    prefix,
    worker: prefix,
    database: `${prefix}-db`,
    filesBucket: `${prefix}-files`,
    emailRelay: `${prefix}-email-relay`,
    diagnosticsWorker: `${prefix}-diagnostics`,
    diagnosticsDatabase: `${prefix}-diagnostics-db`,
  } as const
}

const plainSetting = (name: string, fallback = '') => Config.String(name).pipe(Config.withDefault(fallback))

const secretSetting = (name: string) => Config.Redacted(name).pipe(Config.withDefault(''))

/** Deploy-time settings read by Alchemy itself; not passed to the CRM Worker. */
export const deploySetting = (name: string, fallback = '') =>
  Config.String(name).pipe(
    Config.withDefault(fallback),
    Config.map((value) => value.trim()),
  )

/** The optional diagnostics collector's read token; bound only to that Worker. */
export const diagnosticsReadToken = secretSetting('READ_TOKEN')

/**
 * Every plain setting the CRM Worker reads. All optional: an omitted value
 * reaches the Worker as `''`, which the app treats as unset. Sending and
 * scheduled publishing default off, and local stages default to development.
 */
export const plainSettings = (stage: string) => ({
  ENVIRONMENT: plainSetting('ENVIRONMENT', isLocalStage(stage) ? 'development' : 'production'),
  FILE_ADOPTION_PREFIX: plainSetting('FILE_ADOPTION_PREFIX'),
  ADMIN_EMAIL: plainSetting('ADMIN_EMAIL'),
  ACCESS_TEAM_DOMAIN: plainSetting('ACCESS_TEAM_DOMAIN'),
  ACCESS_AUD: plainSetting('ACCESS_AUD'),
  MCP_SCOPES: plainSetting('MCP_SCOPES'),
  MCP_ORIGIN: plainSetting('MCP_ORIGIN'),
  PUBLIC_URL: plainSetting('PUBLIC_URL'),
  WEBSITE_ORIGIN: plainSetting('WEBSITE_ORIGIN'),
  DIAGNOSTICS_URL: plainSetting('DIAGNOSTICS_URL'),
  INBOX_SEND_DOMAIN: plainSetting('INBOX_SEND_DOMAIN'),
  EMAIL_FROM: plainSetting('EMAIL_FROM'),
  CLOUDFLARE_ACCOUNT_ID: plainSetting('CLOUDFLARE_ACCOUNT_ID'),
  RESEND_FROM: plainSetting('RESEND_FROM'),
  GMAIL_USER: plainSetting('GMAIL_USER'),
  GOOGLE_CLIENT_ID: plainSetting('GOOGLE_CLIENT_ID'),
  TWILIO_ACCOUNT_SID: plainSetting('TWILIO_ACCOUNT_SID'),
  TWILIO_API_KEY_SID: plainSetting('TWILIO_API_KEY_SID'),
  TWILIO_FROM: plainSetting('TWILIO_FROM'),
  TWILIO_MESSAGING_SERVICE_SID: plainSetting('TWILIO_MESSAGING_SERVICE_SID'),
  TWILIO_INBOX_EMAIL: plainSetting('TWILIO_INBOX_EMAIL'),
  COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID: plainSetting('COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID'),
  COMPOSIO_LINKEDIN_AUTHOR_URN: plainSetting('COMPOSIO_LINKEDIN_AUTHOR_URN'),
  COMPOSIO_LINKEDIN_TOOL_VERSION: plainSetting('COMPOSIO_LINKEDIN_TOOL_VERSION', '20261210_00'),
  COMPOSIO_SLACK_CONNECTED_ACCOUNT_ID: plainSetting('COMPOSIO_SLACK_CONNECTED_ACCOUNT_ID'),
  COMPOSIO_SLACK_CHANNEL_ID: plainSetting('COMPOSIO_SLACK_CHANNEL_ID'),
  COMPOSIO_SLACK_TOOL_VERSION: plainSetting('COMPOSIO_SLACK_TOOL_VERSION'),
  COMPOSIO_SLACK_USER_ID: plainSetting('COMPOSIO_SLACK_USER_ID'),
  SUPPORT_INBOX_EMAIL: plainSetting('SUPPORT_INBOX_EMAIL'),
  SUPPORT_SMS_ENABLED: plainSetting('SUPPORT_SMS_ENABLED', 'false'),
  META_PAGE_ID: plainSetting('META_PAGE_ID'),
  OPENROUTER_MODEL: plainSetting('OPENROUTER_MODEL'),
  CHEAPERINFERENCE_MODEL: plainSetting('CHEAPERINFERENCE_MODEL'),
  AUTOMATION_SEND_ENABLED: plainSetting('AUTOMATION_SEND_ENABLED', 'false'),
  AUTOMATION_PUBLIC_URL: plainSetting('AUTOMATION_PUBLIC_URL'),
  AUTOMATION_MATTERMOST_ORIGIN: plainSetting('AUTOMATION_MATTERMOST_ORIGIN'),
  SOCIAL_PUBLISH_ENABLED: plainSetting('SOCIAL_PUBLISH_ENABLED', 'false'),
  SOCIAL_MEDIA_RETENTION_DAYS: plainSetting('SOCIAL_MEDIA_RETENTION_DAYS', '30'),
})

/**
 * Every secret the CRM Worker reads, bound as `secret_text`. The same
 * `INBOUND_EMAIL_SECRET` is bound to the optional relay Worker so the relay and
 * `/api/inbound` agree on the signing key.
 */
export const secretSettings = () => ({
  ADMIN_TOKEN: secretSetting('ADMIN_TOKEN'),
  BETTER_AUTH_SECRET: secretSetting('BETTER_AUTH_SECRET'),
  FIRST_ADMIN_SETUP: secretSetting('FIRST_ADMIN_SETUP'),
  DEV_TOKEN: secretSetting('DEV_TOKEN'),
  MCP_TOKEN: secretSetting('MCP_TOKEN'),
  CREDENTIALS_KEY: secretSetting('CREDENTIALS_KEY'),
  INBOUND_EMAIL_SECRET: secretSetting('INBOUND_EMAIL_SECRET'),
  AUTOMATION_UNSUBSCRIBE_SECRET: secretSetting('AUTOMATION_UNSUBSCRIBE_SECRET'),
  AUTOMATION_SLACK_WEBHOOK_URL: secretSetting('AUTOMATION_SLACK_WEBHOOK_URL'),
  AUTOMATION_MATTERMOST_WEBHOOK_URL: secretSetting('AUTOMATION_MATTERMOST_WEBHOOK_URL'),
  CLOUDFLARE_EMAIL_API_TOKEN: secretSetting('CLOUDFLARE_EMAIL_API_TOKEN'),
  RESEND_API_KEY: secretSetting('RESEND_API_KEY'),
  GMAIL_APP_PASSWORD: secretSetting('GMAIL_APP_PASSWORD'),
  GMAIL_REFRESH_TOKEN: secretSetting('GMAIL_REFRESH_TOKEN'),
  GOOGLE_CLIENT_SECRET: secretSetting('GOOGLE_CLIENT_SECRET'),
  TWILIO_API_KEY_SECRET: secretSetting('TWILIO_API_KEY_SECRET'),
  TWILIO_AUTH_TOKEN: secretSetting('TWILIO_AUTH_TOKEN'),
  TEXTLINK_API_KEY: secretSetting('TEXTLINK_API_KEY'),
  STRIPE_SECRET_KEY: secretSetting('STRIPE_SECRET_KEY'),
  STRIPE_WEBHOOK_SECRET: secretSetting('STRIPE_WEBHOOK_SECRET'),
  COMPOSIO_API_KEY: secretSetting('COMPOSIO_API_KEY'),
  ADAPTLYPOST_API_KEY: secretSetting('ADAPTLYPOST_API_KEY'),
  ROBINREACH_API_KEY: secretSetting('ROBINREACH_API_KEY'),
  ZERNIO_API_KEY: secretSetting('ZERNIO_API_KEY'),
  FACEBOOK_PAGE_TOKEN: secretSetting('FACEBOOK_PAGE_TOKEN'),
  INSTAGRAM_USER_TOKEN: secretSetting('INSTAGRAM_USER_TOKEN'),
  LINKEDIN_MEMBER_TOKEN: secretSetting('LINKEDIN_MEMBER_TOKEN'),
  X_USER_TOKEN: secretSetting('X_USER_TOKEN'),
  SUPPORT_TOKEN: secretSetting('SUPPORT_TOKEN'),
  META_APP_SECRET: secretSetting('META_APP_SECRET'),
  META_VERIFY_TOKEN: secretSetting('META_VERIFY_TOKEN'),
  META_PAGE_TOKEN: secretSetting('META_PAGE_TOKEN'),
  OPENROUTER_API_KEY: secretSetting('OPENROUTER_API_KEY'),
  CHEAPERINFERENCE_API_KEY: secretSetting('CHEAPERINFERENCE_API_KEY'),
})

export const appSettings = (stage: string) => ({
  ...plainSettings(stage),
  ...secretSettings(),
})

const invalid = (message: string) => Config.fail(new ConfigProvider.SourceError({ message }))

/** A copy is always a separate, storage-only step, never part of bringing up
 * writers. A single misspelled or leftover switch must not start the Worker. */
export const deploymentMode = Effect.fn('CRM.deploymentMode')(function* (stage: string) {
  const storageOnly = yield* Config.Boolean('CUTOVER_STORAGE_ONLY').pipe(Config.withDefault(false))
  const source = yield* deploySetting('WRANGLER_SOURCE_D1_ID')
  if (storageOnly || source) {
    if (stage !== 'prod' || !storageOnly || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(source))
      return yield* invalid(
        'Cutover requires prod, CUTOVER_STORAGE_ONLY=true and a WRANGLER_SOURCE_D1_ID UUID.',
      )
  }
  const team = yield* deploySetting('ACCESS_TEAM_DOMAIN')
  const audience = yield* deploySetting('ACCESS_AUD')
  if (team || audience) {
    const secret = Redacted.value(yield* Config.Redacted('BETTER_AUTH_SECRET'))
    const url = yield* deploySetting('PUBLIC_URL')
    if (
      !/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(team) ||
      !audience ||
      !url.startsWith('https://') ||
      URL.parse(url)?.origin !== url ||
      secret.trim().length < 32
    )
      return yield* invalid(
        'Cloudflare sign-in requires ACCESS_TEAM_DOMAIN, ACCESS_AUD, HTTPS PUBLIC_URL and BETTER_AUTH_SECRET.',
      )
  }
  if (stage === 'prod') {
    const admin = Redacted.value(yield* Config.Redacted('ADMIN_TOKEN'))
    const credentials = Redacted.value(yield* Config.Redacted('CREDENTIALS_KEY'))
    if (admin.trim().length < 32 || credentials.trim().length < 32 || admin === credentials)
      return yield* invalid(
        'Production requires independent ADMIN_TOKEN and CREDENTIALS_KEY secrets of at least 32 characters.',
      )
    if (!storageOnly) {
      for (const [setting, secret] of [
        ['DIAGNOSTICS_HOST', 'READ_TOKEN'],
        ['INBOUND_EMAIL_URL', 'INBOUND_EMAIL_SECRET'],
      ] as const) {
        if (
          (yield* deploySetting(setting)) &&
          Redacted.value(yield* Config.Redacted(secret)).trim().length < 32
        )
          return yield* invalid(`${setting} requires a ${secret} secret of at least 32 characters.`)
      }
    }
  }
  return storageOnly ? { mode: 'storage' as const, databaseId: source } : { mode: 'serve' as const }
})
