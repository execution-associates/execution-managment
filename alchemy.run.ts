import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import * as RemovalPolicy from 'alchemy/RemovalPolicy'
import { Config, ConfigProvider, Layer } from 'effect'
import * as Effect from 'effect/Effect'
import {
  APP_NAME,
  appSettings,
  deploySetting,
  deploymentMode,
  diagnosticsReadToken,
  isLocalStage,
  resourceNames,
} from './infra/config'

// Everything the CRM has on Cloudflare: the Worker (built assets from ./dist and
// the handlers in worker/cloudflare.ts), its D1 database and migrations, the
// private R2 file bucket, the Email sending binding, the minute cron, all settings
// and secrets, and the optional email relay and diagnostics collector.
//
// `npm run build:web` before `alchemy deploy` produces ./dist. `alchemy dev` and
// `alchemy dev --stage test_*` run locally with workerd, local D1 (migrations
// applied), local R2 and state in .alchemy/, and need no Cloudflare credential.
// Deployed stages keep their state in the account's Cloudflare state store.
//
// Every physical resource name is scoped by stack and stage (execution-managment-
// <stage>), so a deploy never adopts or overwrites the old Wrangler-named
// resources. There are no lookups and no implicit adoption. Optional services are
// opt-in through their deploy settings below.

// Assets-first routes that must reach the Worker instead of the asset layer.
// Mirrors the previous wrangler.jsonc so the SPA shell, API, MCP, website, support
// and social routes behave the same.
const runWorkerFirst = [
  '/',
  '/index.html',
  '/api/*',
  '/mcp',
  '/site',
  '/site/*',
  '/landing/*',
  '/agent/modules/*',
  '/support',
  '/support/*',
  '/social-media/*',
]

export default Alchemy.Stack(
  APP_NAME,
  {
    providers: Cloudflare.providers(),
    state: Layer.unwrap(
      Effect.gen(function* () {
        return isLocalStage(yield* Alchemy.Stage) ? Alchemy.localState() : Cloudflare.state()
      }),
    ),
  },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage
    const local = isLocalStage(stage)
    const names = resourceNames(stage)
    const mode = yield* deploymentMode(stage)
    const protect = RemovalPolicy.protect(stage === 'prod')
    const settings = appSettings(stage)

    // Deploy-time settings, never bound to the CRM Worker unless noted.
    const appDomain = local ? '' : yield* deploySetting('APP_DOMAIN')
    const website = local ? '' : yield* deploySetting('WEBSITE_ORIGIN')
    const websiteHost = website ? new URL(website).hostname : ''
    if (
      websiteHost &&
      (!appDomain ||
        websiteHost === appDomain ||
        website !== `https://${websiteHost}` ||
        (yield* deploySetting('PUBLIC_URL')) !== `https://${appDomain}`)
    ) {
      return yield* Config.fail(
        new ConfigProvider.SourceError({
          message: 'Use separate HTTPS website and CRM origins and set APP_DOMAIN.',
        }),
      )
    }
    const workersDev = (yield* deploySetting('WORKERS_DEV', 'true')) !== 'false'
    const diagnosticsHost = local ? '' : yield* deploySetting('DIAGNOSTICS_HOST')
    const inboundEmailUrlSetting = deploySetting('INBOUND_EMAIL_URL')
    const inboundEmailUrl = local ? '' : yield* inboundEmailUrlSetting

    // Storage sizes scale with data; migrations apply before the Worker goes live.
    // No read replicas: requests carry no bookmark, so a replica could read stale data.
    const database = yield* Cloudflare.D1.Database('Database', {
      name: names.database,
      ...(mode.mode === 'storage' ? { clone: { databaseId: mode.databaseId } } : {}),
      migrations: './migrations',
      readReplication: { mode: 'disabled' },
    }).pipe(protect)
    const files = yield* Cloudflare.R2.Bucket('Files', {
      name: names.filesBucket,
      publicAccess: false,
    }).pipe(protect)

    // No application, domain, email handlers or cron while a copied database
    // still refers to objects that may not have reached the new bucket.
    if (mode.mode === 'storage') return { database: database.databaseId, files: names.filesBucket }

    // Unrestricted sender binding, as before: members send from their own verified
    // address in Inbox. Configure Email Sending on the domain before using it.
    const email = yield* Cloudflare.Email.SendEmail('EMAIL')

    // Fixture inputs are restricted to local test stages. The normal journey
    // and deployed stack both use the unmodified production entry point.
    const fixture = stage.startsWith('test_') && process.env.CRM_FIXTURE_TOKEN
    const crm = yield* Cloudflare.Worker('Crm', {
      name: names.worker,
      main: fixture ? 'e2e/worker.mjs' : 'worker/alchemy.ts',
      compatibility: {
        date: '2026-12-01',
        // External provider requests reject redirects rather than forwarding credentials.
        flags: ['global_fetch_strictly_public', 'nodejs_compat', 'fetch_redirect_error'],
      },
      assets: {
        directory: './dist',
        runWorkerFirst: websiteHost ? true : runWorkerFirst,
      },
      env: {
        DB: database,
        FILES: files,
        EMAIL: email,
        ...settings,
        ...(fixture && {
          CRM_FIXTURE_TOKEN: fixture,
          CRM_PROVIDER_URL: process.env.CRM_PROVIDER_URL ?? '',
          CRM_MANUAL_CRON: process.env.CRM_MANUAL_CRON ?? '',
          CRM_PUBLIC_PAGE: process.env.CRM_PUBLIC_PAGE ?? '',
        }),
      },
      crons: fixture && process.env.CRM_MANUAL_CRON ? [] : ['* * * * *'],
      workersDev: workersDev ? { enabled: true, previewsEnabled: false } : false,
      ...(appDomain ? { domain: { name: appDomain, aliases: websiteHost ? [websiteHost] : [] } } : {}),
      // Preserves the Wrangler dev address used by vite.config.ts's proxy.
      dev: { port: local ? Number(process.env.DEV_SERVER_PORT ?? 8787) : 8787 },
    }).pipe(protect)

    // Optional: forward Cloudflare Email Routing messages to a VM CRM's signed
    // /api/inbound endpoint. Off unless INBOUND_EMAIL_URL is set. No public route;
    // Email Routing targets this Worker directly. Uses the same INBOUND_EMAIL_SECRET
    // the CRM verifies.
    if (inboundEmailUrl) {
      yield* Cloudflare.Worker('EmailRelay', {
        name: names.emailRelay,
        main: 'worker/relay.ts',
        compatibility: { date: '2026-10-01', flags: ['fetch_redirect_error'] },
        workersDev: { enabled: false, previewsEnabled: false },
        env: {
          INBOUND_EMAIL_URL: inboundEmailUrlSetting,
          INBOUND_EMAIL_SECRET: settings.INBOUND_EMAIL_SECRET,
        },
      })
    }

    // Optional: standalone diagnostics collector. Off unless DIAGNOSTICS_HOST is
    // set; its custom domain must already be in a Cloudflare zone of the account.
    // Keeps request logs off because they would record caller addresses.
    if (diagnosticsHost) {
      const diagnosticsDatabase = yield* Cloudflare.D1.Database('DiagnosticsDatabase', {
        name: names.diagnosticsDatabase,
        migrations: './diagnostics/migrations',
        readReplication: { mode: 'disabled' },
      }).pipe(protect)
      yield* Cloudflare.Worker('DiagnosticsReceiver', {
        name: names.diagnosticsWorker,
        main: 'worker/diagnostics-receiver.ts',
        compatibility: { date: '2026-10-01', flags: ['fetch_redirect_error'] },
        workersDev: { enabled: false, previewsEnabled: false },
        observability: { enabled: false },
        crons: ['17 4 * * *'],
        domain: { name: diagnosticsHost },
        env: {
          DB: diagnosticsDatabase,
          READ_TOKEN: diagnosticsReadToken,
        },
      })
    }

    return {
      worker: crm.workerName,
      url: crm.url,
    }
  }),
)
