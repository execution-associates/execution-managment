import { describe, expect, it } from 'vitest'
import { dnsComment, ourRecord, owned, preview, workerConfig } from './names.mjs'

const meta = {
  compatibility_date: '2026-12-01',
  compatibility_flags: ['global_fetch_strictly_public'],
  crons: ['* * * * *'],
  durable_objects: [{ name: 'CHAT_HUB', class_name: 'ChatHub' }],
  migrations: [{ tag: 'chat-hub', new_sqlite_classes: ['ChatHub'] }],
  unsupported: [],
}

describe('pull request previews', () => {
  it('deletes only what is named for that pull request', () => {
    for (const mine of ['crm-pr-1', 'crm-pr-1-files', 'crm-pr-1.execution.associates/*'])
      expect(owned(1, mine)).toBe(mine)
    for (const other of [
      'exa-crm',
      'exa-files',
      'crm-pr-14',
      'crm-pr-1-files-old',
      'crm.execution.associates',
    ])
      expect(() => owned(1, other)).toThrow()
    for (const bad of ['', '0', '1 ', '1/../x', 'x']) expect(() => preview(bad)).toThrow()
  })

  it('leaves a DNS record it did not make', () => {
    const record = {
      name: 'crm-pr-7.execution.associates',
      type: 'AAAA',
      content: '100::',
      comment: dnsComment,
    }
    expect(ourRecord(7, record)).toBe(true)
    expect(ourRecord(7, { ...record, type: 'CNAME', content: 'tunnel.cfargotunnel.com' })).toBe(false)
    expect(ourRecord(7, { ...record, comment: null })).toBe(false)
    expect(ourRecord(7, { ...record, name: 'crm.execution.associates' })).toBe(false)
  })

  it('binds only the preview’s own resources, whatever the pull request says', () => {
    const config = workerConfig(7, { ...meta, vars: { PUBLIC_URL: 'x' } }, 'id', '/b')
    expect(config.d1_databases[0].database_name).toBe('crm-pr-7')
    expect(config.r2_buckets[0].bucket_name).toBe('crm-pr-7-files')
    expect(config.vars.PUBLIC_URL).toBe('https://crm-pr-7.execution.associates')
    expect(config.send_email).toBeUndefined()
    expect(config.services).toBeUndefined()
    const refused = [
      { unsupported: ['services'] },
      { durable_objects: [{ name: 'A', class_name: 'B', script_name: 'exa-crm' }] },
      { migrations: [{ tag: 't', transferred_classes: [{ from: 'A', from_script: 'exa-crm', to: 'A' }] }] },
    ]
    for (const change of refused) expect(() => workerConfig(7, { ...meta, ...change }, 'id', '/b')).toThrow()
  })
})
