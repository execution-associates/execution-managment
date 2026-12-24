// Builds one preview from a pull request checkout into OUT: the bundled Worker, its assets, its
// migrations and a description of its bindings. This runs the pull request's own code, so it
// runs without any credential. Run `npm run build:web` first.
//
//   node preview/build.mjs OUT
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { unstable_readConfig } from 'wrangler'

const out = resolve(process.argv[2] || 'preview-out')
const root = resolve('.')
const config = unstable_readConfig({ config: resolve('wrangler.jsonc') })
const file = (path) => existsSync(resolve(root, path))
const write = (path, text) => writeFileSync(resolve(root, 'preview', path), text)

const objects = config.durable_objects?.bindings ?? []
write(
  'classes.mjs',
  objects.map((o) => `export { ${o.class_name} } from '../worker/cloudflare.ts'\n`).join('') || 'export {}\n',
)

let contract = null
if (file('scripts/sample-contract.mjs')) {
  const { sampleContract } = await import(pathToFileURL(resolve('scripts/sample-contract.mjs')))
  contract = {
    name: 'Tidepool operating agreement (sample).docx',
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    base64: Buffer.from(sampleContract()).toString('base64'),
  }
}
const hub = file('worker/chat-hub.ts')
write(
  'features.mjs',
  (hub
    ? "import { hubEnv as chat } from '../worker/chat-hub.ts'\nexport const hubEnv = (env) => chat(env.CHAT_HUB)\n"
    : 'export const hubEnv = () => ({})\n') + `export const contract = ${JSON.stringify(contract)}\n`,
)
write(
  'calendar-server.mjs',
  file('scripts/fake-caldav.mjs')
    ? "export * from '../scripts/fake-caldav.mjs'\n"
    : "export const fakeCalDav = null\nexport const fakeEvent = null\nexport const fakeOrigin = ''\n",
)

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const bundle = resolve(root, 'preview', 'wrangler.build.json')
writeFileSync(
  bundle,
  JSON.stringify({
    name: 'crm-preview-build',
    main: './worker.mjs',
    compatibility_date: config.compatibility_date,
    compatibility_flags: config.compatibility_flags,
  }),
)
execFileSync(
  'npx',
  ['--no-install', 'wrangler', 'deploy', '--dry-run', '--config', bundle, '--outdir', resolve(out, 'worker')],
  { stdio: 'inherit' },
)
rmSync(bundle)
cpSync(resolve('dist'), resolve(out, 'assets'), { recursive: true })
cpSync(resolve('migrations'), resolve(out, 'migrations'), { recursive: true })

// Every setting that could need a new resource is listed, so the deploy step can refuse
// a binding it does not know how to isolate.
const kinds = [
  'kv_namespaces',
  'queues',
  'services',
  'hyperdrive',
  'vectorize',
  'analytics_engine_datasets',
  'workflows',
  'ai',
  'browser',
  'dispatch_namespaces',
  'mtls_certificates',
  'pipelines',
  'secrets_store_secrets',
  'ratelimits',
]
const used = (value) =>
  value && (Array.isArray(value) ? value.length : Object.values(value).some((v) => v?.length ?? v))
writeFileSync(
  resolve(out, 'meta.json'),
  JSON.stringify(
    {
      compatibility_date: config.compatibility_date,
      compatibility_flags: config.compatibility_flags,
      crons: config.triggers?.crons ?? [],
      durable_objects: objects,
      migrations: config.migrations ?? [],
      unsupported: kinds.filter((kind) => used(config[kind])),
    },
    null,
    2,
  ),
)
console.log('Preview built in ' + out)
