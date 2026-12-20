import { ConfigProvider, Effect } from 'effect'
import { describe, expect, it } from 'vitest'
import { deploymentMode } from '../infra/config'

const keys = { ADMIN_TOKEN: 'a'.repeat(32), CREDENTIALS_KEY: 'b'.repeat(32) }
const source = { WRANGLER_SOURCE_D1_ID: '12345678-0000-4000-8000-123456789abc' }
const cutover = { ...keys, ...source, CUTOVER_STORAGE_ONLY: 'true' }
const mode = (stage: string, values: Record<string, string>) =>
  Effect.runPromise(
    deploymentMode(stage).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(values)))),
  )

describe('Cloudflare writer and credential gates', () => {
  it('only clones into a storage-only prod stage and never into a local stage', async () => {
    expect(await mode('prod', cutover)).toEqual({ mode: 'storage', databaseId: source.WRANGLER_SOURCE_D1_ID })
    expect(await mode('prod', keys)).toEqual({ mode: 'serve' })
    expect(await mode('test_local', {})).toEqual({ mode: 'serve' })
    await expect(mode('dev_local', cutover)).rejects.toMatchObject({ _tag: 'ConfigError' })
  })
  it.each([
    { ...keys, ...source },
    { ...keys, CUTOVER_STORAGE_ONLY: 'true' },
    { ...cutover, WRANGLER_SOURCE_D1_ID: 'wrong' },
    { ADMIN_TOKEN: keys.ADMIN_TOKEN },
    { ...keys, ADMIN_TOKEN: '' },
    { ...keys, CREDENTIALS_KEY: keys.ADMIN_TOKEN },
    { ...keys, INBOUND_EMAIL_URL: 'https://crm.example.org/api/inbound' },
    { ...keys, ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com' },
    { ...keys, ACCESS_AUD: 'aud', ACCESS_TEAM_DOMAIN: 'bad.example.org', PUBLIC_URL: 'https://crm.example.org', BETTER_AUTH_SECRET: 'c'.repeat(32) },
    { ...keys, DIAGNOSTICS_HOST: 'metrics.example.org' },
  ])('refuses incomplete or unsafe prod configuration %#', async (values) => {
    await expect(mode('prod', values)).rejects.toMatchObject({ _tag: 'ConfigError' })
  })
})
