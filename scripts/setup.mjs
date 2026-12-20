import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

const args = process.argv.slice(2)
const worker = args[0] === '--worker'
if (args.length > 1 || (!worker && args[0]?.startsWith('-')))
  throw Error('Use npm run setup [-- --worker] or npm run setup -- https://yourdomain.example')
const url = new URL((worker ? null : args[0]) || 'http://127.0.0.1:8787')
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.href !== url.origin + '/') {
  throw Error('Enter an HTTPS origin with no path, user information or query.')
}
const generate = () => randomBytes(32).toString('base64url')
const config = {
  ENVIRONMENT: local ? 'development' : 'production',
  ...(worker ? {} : { PUBLIC_URL: url.origin }),
  ADMIN_TOKEN: generate(),
  BETTER_AUTH_SECRET: generate(),
  CREDENTIALS_KEY: generate(),
  MCP_TOKEN: '',
  MCP_SCOPES: '',
  INBOX_SEND_DOMAIN: '',
  AUTOMATION_PUBLIC_URL: local ? '' : url.origin,
  AUTOMATION_UNSUBSCRIBE_SECRET: generate(),
  AUTOMATION_SEND_ENABLED: 'false',
  SOCIAL_PUBLISH_ENABLED: 'false',
}
const path = worker ? '.dev.vars' : '.env'
try {
  await writeFile(
    path,
    Object.entries(config)
      .map(([name, value]) => name + '=' + value + '\n')
      .join(''),
    { flag: 'wx', mode: 0o600 },
  )
  console.log('Created ' + path + '. Keep this file private. Back it up separately from the data.')
  console.log(
    'For owner setup follow docs/first-sign-in.md with a local desktop agent. Keep the recovery token in your vault.',
  )
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  console.error(path + ' already exists. Your secrets were left unchanged.')
  process.exitCode = 1
}
