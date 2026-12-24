import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decodeModuleManifest, type ModuleInstallation } from '../src/modules/manifest'
import sample from '../src/modules/weekly-review.json'
import { moduleRoute } from './modules'
import type { AuthContext, Env } from './platform'

describe('declarative module manifest', () => {
  it('accepts the bundled checklist and literal text', () => {
    const manifest = decodeModuleManifest(sample)
    expect(manifest.components).toHaveLength(2)
    expect(
      decodeModuleManifest({
        ...sample,
        permissions: [],
        components: [{ type: 'text', text: '<script>literal</script>' }],
      }).permissions,
    ).toEqual([])
  })

  it.each([
    { script: 'alert(1)' },
    { permissions: ['contacts:read'] },
    { permissions: [] },
    { schemaVersion: 2 },
    { components: [{ type: 'image', src: 'https://example.test/asset' }] },
    { components: [{ type: 'text', text: 'Test', html: '<img>' }] },
    { components: [{ ...sample.components[1], action: 'fetch' }] },
    { components: [sample.components[1], sample.components[1]] },
  ])('rejects a manifest outside its allowlist %#', (patch) => {
    expect(() => decodeModuleManifest({ ...sample, ...patch })).toThrow(
      'Unsupported declarative module manifest.',
    )
  })
})

describe('personal module route', () => {
  let db: DatabaseSync
  let env: Env
  const alice = {
    member: { id: 'alice', email: 'alice@example.test', active: true, role: 'member' },
  } as AuthContext
  const bob = { member: { id: 'bob', email: 'bob@example.test', active: true, role: 'admin' } } as AuthContext
  const install = {
    action: 'install',
    moduleId: sample.id,
    version: sample.version,
    permissions: sample.permissions,
  }

  beforeEach(() => {
    db = new DatabaseSync(':memory:')
    db.exec(readFileSync(new URL('../migrations/0051_modules.sql', import.meta.url), 'utf8'))
    env = {
      DB: {
        prepare: (sql: string) => ({
          bind: (...values: SQLInputValue[]) => ({
            all: async () => ({ results: db.prepare(sql).all(...values) }),
            run: async () => ({ meta: { changes: db.prepare(sql).run(...values).changes } }),
          }),
        }),
      } as unknown as Env['DB'],
    } as Env
  })
  afterEach(() => db.close())

  async function request(body?: object, auth = alice): Promise<ModuleInstallation[]> {
    const response = await moduleRoute(
      new Request(
        'https://crm.example.test/api/modules',
        body
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : undefined,
      ),
      env,
      auth,
    )
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    return ((await response.json()) as { installations: ModuleInstallation[] }).installations
  }

  it('installs once per account and confines data and mutations to that account', async () => {
    const [installed] = await request(install)
    expect((await request(install))[0].installationId).toBe(installed.installationId)
    const toggle = {
      action: 'set-checked',
      installationId: installed.installationId,
      moduleId: sample.id,
      itemId: 'pipeline',
      checked: true,
    }
    expect(await request(undefined, bob)).toEqual([])
    const [other] = await request(install, bob)
    await expect(request(toggle, bob)).rejects.toMatchObject({ status: 409 })
    const [updated] = await request(toggle)
    expect(updated.checked).toEqual({ pipeline: true })
    expect((await request(undefined, bob))[0]).toEqual(other)
    expect(
      await request(undefined, {
        member: { ...alice.member, email: 'replacement@example.test' },
      } as AuthContext),
    ).toEqual([])
  })

  it('requires an active member, matching approval, declared action and declared item', async () => {
    await expect(
      request(install, { member: { ...alice.member, active: false } } as AuthContext),
    ).rejects.toMatchObject({ status: 403 })
    await expect(request({ ...install, permissions: ['contacts:read'] })).rejects.toMatchObject({
      status: 409,
    })
    await expect(request({ ...install, version: 0 })).rejects.toMatchObject({ status: 409 })
    await expect(request({ ...install, owner: bob.member.id })).rejects.toMatchObject({ status: 400 })
    const [entry] = await request(install)
    const toggle = {
      action: 'set-checked',
      moduleId: sample.id,
      installationId: entry.installationId,
      itemId: 'pipeline',
      checked: true,
    }
    await expect(request({ ...toggle, itemId: 'unknown' })).rejects.toMatchObject({ status: 400 })
    await expect(request({ ...toggle, action: 'fetch' })).rejects.toMatchObject({ status: 400 })
    db.exec("UPDATE personal_module_installations SET permissions = '[]'")
    expect((await request())[0].available).toBe(false)
    await expect(request(toggle)).rejects.toMatchObject({ status: 409 })
  })

  it('erases data on uninstall and excludes old requests after reinstall', async () => {
    const [old] = await request(install)
    const target = { moduleId: sample.id, installationId: old.installationId }
    const toggle = { ...target, action: 'set-checked', itemId: 'pipeline', checked: true }
    await request(toggle)
    const uninstall = { ...target, action: 'uninstall' }
    await request(uninstall, bob)
    expect((await request())[0].checked).toEqual({ pipeline: true })
    expect(await request(uninstall)).toEqual([])
    expect(db.prepare('SELECT count(*) AS total FROM personal_module_installations').get()?.total).toBe(0)
    const [fresh] = await request(install)
    expect(fresh.checked).toEqual({})
    expect(fresh.installationId).not.toBe(old.installationId)
    await expect(request(toggle)).rejects.toMatchObject({ status: 409 })
    expect(await request(uninstall)).toEqual([fresh])
  })
})
