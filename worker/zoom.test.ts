import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Miniflare } from 'miniflare'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspace, type Member } from '../src/model'
import worker from './index'
import { scopeWorkspace } from './access'
import { digest, newToken } from './http'
import { mailMigrations, testDatabase } from './mail-fixture'
import type { Env } from './platform'

const origin = 'https://crm.example.org'
const join = 'https://us04web.zoom.us/j/12345678901?pwd=guest'
const secret = 'host-only'
const access = 'host-access-token'
const token = (expires = 3600) =>
  Response.json({
    access_token: access,
    refresh_token: 'rotating-token',
    expires_in: expires,
    scope: 'meeting:update:meeting meeting:write:meeting meeting:delete:meeting',
  })
const remote = (url = join) =>
  Response.json({ id: 12345678901, join_url: url, start_url: secret }, { status: 201 })
const sent = vi.fn<typeof fetch>()
const members: Member[] = ['host', 'other', 'blocked', 'administrator'].map((id) => ({
  id,
  name: id,
  email: id + '@example.org',
  active: true,
  quotaGB: 1,
  access: id === 'blocked' ? [] : ['Calendar'],
  role: id === 'administrator' ? 'admin' : 'member',
}))
const credentials = members.map(() => newToken())
const event = {
  id: 'appointment',
  title: 'New project',
  notes: 'PRIVATE',
  shared: false,
  memberId: 'host',
  start: '2030-01-01T10:00:00.000Z',
  end: '2030-01-01T10:30:00.000Z',
}
const workspace = { ...emptyWorkspace(), members, events: [event] }
let env: Env, db: DatabaseSync
const request = (path: string, body?: unknown, who = 0, method = body ? 'POST' : 'GET') =>
  worker.fetch(
    new Request(origin + '/api/' + path, {
      method,
      headers: {
        Cookie: 'execution_session=' + credentials[who],
        Origin: origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }),
    env,
  )
const post = (action: string, who = 0) => request('zoom', { eventId: event.id, action }, who)
const get = async (who = 0) =>
  (await request('zoom?event=' + event.id, undefined, who)).json() as Promise<{
    connected: boolean
    meeting: { joinUrl: string; stale: boolean; review: boolean } | null
  }>
async function start() {
  const res = await request('zoom', { action: 'connect' })
  const url = new URL(((await res.json()) as { url: string }).url)
  expect(url.origin).toBe('https://zoom.us')
  expect(url.searchParams.get('redirect_uri')).toBe(origin + '/api/zoom/callback')
  expect(url.href).not.toContain('client-secret')
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  return (withCookie = true) =>
    worker.fetch(
      new Request(origin + '/api/zoom/callback?code=test&state=' + url.searchParams.get('state'), {
        headers: { Cookie: withCookie ? cookie : '', 'Sec-Fetch-Site': 'cross-site' },
      }),
      env,
    )
}
async function connect(lifetime = 3600) {
  const callback = await start()
  sent.mockResolvedValueOnce(token(lifetime))
  expect((await callback()).headers.get('location')).toBe(origin + '/?zoom=connected#Calendar')
  return callback
}
function replaceEvent(patch: Partial<typeof event>) {
  db.prepare('UPDATE workspace_state SET document=?, revision=revision+1').run(
    JSON.stringify({ ...workspace, events: [{ ...event, ...patch }] }),
  )
}

describe('Calendar Zoom', () => {
  beforeEach(async () => {
    db = new DatabaseSync(':memory:')
    for (const file of mailMigrations)
      db.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    db.prepare('INSERT INTO workspace_state VALUES(1,?,1,?,?)').run(
      JSON.stringify(workspace),
      'fixture',
      new Date().toISOString(),
    )
    for (const [i, m] of members.entries())
      db.prepare(
        'INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,?,?)',
      ).run(
        await digest(credentials[i]),
        m.id,
        m.email,
        new Date().toISOString(),
        new Date(Date.now() + 360000).toISOString(),
      )
    env = {
      DB: testDatabase(db),
      PUBLIC_URL: origin,
      ZOOM_CLIENT_ID: 'client',
      ZOOM_CLIENT_SECRET: 'client-secret',
      CREDENTIALS_KEY: newToken(),
    } as Env
    sent.mockReset()
    vi.stubGlobal('fetch', sent)
  })
  afterEach(() => {
    db.close()
    vi.unstubAllGlobals()
  })
  it('ties single-use OAuth to a cookie, an active session and the correct member', async () => {
    const callback = await start()
    expect((await callback(false)).headers.get('location')).toContain('failed')
    sent.mockResolvedValueOnce(token())
    expect((await callback()).headers.get('location')).toContain('connected')
    expect((await callback()).headers.get('location')).toContain('failed')
    expect(sent).toHaveBeenCalledTimes(1)
    expect(await get()).toMatchObject({ connected: true })
    expect(await (await request('zoom', undefined, 1)).json()).toMatchObject({ connected: false })
    expect(JSON.stringify(db.prepare('SELECT * FROM zoom_accounts').all())).not.toContain('rotating-token')
    expect((await request('zoom', undefined, 2)).status).toBe(403)
    expect((await request('zoom', undefined, 9)).status).toBe(401)
  })
  it('rejects expired, revoked or incomplete authorizations and unconfigured deployments', async () => {
    const first = await start()
    db.exec('UPDATE zoom_accounts SET expires=0')
    expect((await first()).headers.get('location')).toContain('failed')
    const second = await start()
    sent.mockResolvedValueOnce(
      Response.json({ access_token: access, refresh_token: 'x', expires_in: 600, scope: 'user:read' }),
    )
    expect((await second()).headers.get('location')).toContain('failed')
    const third = await start()
    db.exec("UPDATE member_sessions SET revoked_at='now'")
    expect((await third()).headers.get('location')).toContain('failed')
    db.exec('UPDATE member_sessions SET revoked_at=NULL')
    delete env.ZOOM_CLIENT_SECRET
    expect((await request('zoom', { action: 'connect' })).status).toBe(503)
    expect(sent).toHaveBeenCalledTimes(1)
  })
  it('creates once, limits data, scopes sharing, syncs time changes and cancels', async () => {
    await connect()
    sent.mockResolvedValueOnce(remote())
    expect((await post('create')).status).toBe(200)
    const [url, opts] = sent.mock.calls[1]
    expect(url).toBe('https://api.zoom.us/v2/users/me/meetings')
    expect(opts?.redirect).toBe('error')
    expect(JSON.parse(String(opts?.body))).toEqual({
      type: 2,
      topic: event.title,
      start_time: '2030-01-01T10:00:00Z',
      timezone: 'UTC',
      duration: 30,
      settings: { use_pmi: false, join_before_host: false, waiting_room: true },
    })
    expect((await post('create')).status).toBe(409)
    expect((await request('zoom?event=appointment', undefined, 1)).status).toBe(404)
    replaceEvent({ shared: true })
    expect((await get(1)).meeting?.joinUrl).toBe(join)
    expect((await post('cancel', 1)).status).toBe(404)
    expect((await post('unlink', 1)).status).toBe(404)
    expect(JSON.stringify(db.prepare('SELECT * FROM zoom_meetings').all())).not.toContain(secret)
    replaceEvent({ title: 'Changed' })
    expect((await get()).meeting).toMatchObject({ stale: true, joinUrl: null })
    sent.mockResolvedValueOnce(new Response(null, { status: 204 }))
    expect((await post('update')).status).toBe(200)
    expect(sent.mock.calls[2][1]?.method).toBe('PATCH')
    expect((await get()).meeting?.joinUrl).toBe(join)
    sent.mockResolvedValueOnce(new Response(null, { status: 204 }))
    expect((await post('cancel')).status).toBe(200)
    expect(sent.mock.calls[3][1]?.method).toBe('DELETE')
    expect((await get()).meeting).toBeNull()
  })
  it('rotates expired credentials, and removes local access even when revocation fails', async () => {
    await connect(5)
    sent.mockResolvedValueOnce(token()).mockResolvedValueOnce(remote())
    expect((await post('create')).status).toBe(200)
    expect(String(sent.mock.calls[1][1]?.body)).toContain('refresh_token=rotating-token')
    sent.mockRejectedValueOnce(new Error('provider down'))
    expect(await (await request('zoom', { action: 'disconnect' })).json()).toEqual({ revoked: false })
    expect((await get()).connected).toBe(false)
    expect((await post('cancel')).status).toBe(409)
    expect((await post('unlink')).status).toBe(200)
  })
  it.each([
    'timeout',
    'https://zoom.us.example.org/j/12345678901',
    'https://zoom.us/j/12345678901?zak=private',
    'https://zoom.us/s/12345678901',
  ])('holds uncertain results for review (%s)', async (bad) => {
    await connect()
    if (bad === 'timeout') sent.mockRejectedValueOnce(new Error('lost'))
    else sent.mockResolvedValueOnce(remote(bad))
    expect((await post('create')).status).toBe(502)
    expect((await get()).meeting).toMatchObject({ review: true, joinUrl: null })
    expect((await post('create')).status).toBe(502)
    expect((await post('unlink')).status).toBe(409)
    db.exec('UPDATE zoom_meetings SET pending_until=0')
    expect((await post('unlink')).status).toBe(200)
    expect(sent).toHaveBeenCalledTimes(2)
  })
  it('allows retry after an explicit rejection without exposing the response', async () => {
    await connect()
    sent.mockResolvedValueOnce(new Response(secret, { status: 429 })).mockResolvedValueOnce(remote())
    expect(await (await post('create')).text()).not.toContain(secret)
    expect((await get()).meeting).toBeNull()
    expect((await post('create')).status).toBe(200)
  })
  it('guards concurrent creates and blocks deleting a linked appointment', async () => {
    await connect()
    sent.mockResolvedValueOnce(remote())
    const responses = await Promise.all([post('create'), post('create')])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409])
    expect(sent).toHaveBeenCalledTimes(2)
    const res = await request(
      'workspace',
      { revision: 1, workspace: { ...scopeWorkspace(workspace, members[0]), events: [] } },
      0,
      'PUT',
    )
    expect(res.status).toBe(409)
    expect(await res.text()).toContain('unlink')
  })

  it('supports local D1, including connection removal on lost Calendar access', async () => {
    vi.unstubAllGlobals()
    const mf = new Miniflare({
      enableDevRegistry: false,
      telemetry: { enabled: false },
      workers: [
        {
          config: {
            name: 'zoom',
            compatibilityDate: '2026-12-01',
            manifest: {
              mainModule: 'worker.js',
              modules: {
                'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
              },
            },
            env: { DB: { type: 'd1', id: 'zoom' } },
          },
        },
      ],
    })
    try {
      const database = await mf.getD1Database('DB')
      for (const file of mailMigrations) {
        const sql = readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8')
          .split(';')
          .filter((s) => s.trim())
        await database.batch(sql.map((s) => database.prepare(s)))
      }
      env.DB = database as unknown as D1Database
      for (const table of ['workspace_state', 'member_sessions']) {
        for (const row of db.prepare('SELECT * FROM ' + table).all()) {
          const fields = Object.keys(row)
          await env.DB.prepare(
            'INSERT INTO ' +
              table +
              ' (' +
              fields.join(',') +
              ') VALUES (' +
              fields.map(() => '?').join(',') +
              ')',
          )
            .bind(...Object.values(row))
            .run()
        }
      }
      vi.stubGlobal('fetch', sent)
      await connect(5)
      sent.mockResolvedValueOnce(token()).mockResolvedValueOnce(remote())
      expect((await post('create')).status).toBe(200)
      expect((await get()).meeting?.joinUrl).toBe(join)
      const limited = members.map((m) => (m.id === 'host' ? { ...m, access: [] } : m))
      const res = await request(
        'workspace',
        { revision: 1, workspace: { ...scopeWorkspace(workspace, members[3]), members: limited } },
        3,
        'PUT',
      )
      expect(res.status).toBe(200)
      expect(await env.DB.prepare('SELECT 1 FROM zoom_accounts').first()).toBeNull()
      expect((await request('zoom')).status).toBe(403)
    } finally {
      vi.unstubAllGlobals()
      await mf.dispose()
    }
  }, 30000)
})
