import { Effect } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { afterAll, expect, it, vi } from 'vitest'
import { run } from '../src/client'
import { loadLane } from '../src/CRM'
import { readHealth } from '../src/DashboardTools'

// Browser modules read the hostname at import time.
vi.hoisted(() => {
  vi.stubGlobal('location', new URL('https://workspace.invalid/'))
})
afterAll(() => {
  vi.unstubAllGlobals()
})

it('keeps linked names and the retry offset when a duplicate page precedes a failure', async () => {
  const deal = {
    id: 'd',
    title: 'Design',
    contactId: 'c',
    stageId: 's',
    ownerId: 'm',
    value: 20,
    updatedAt: '',
    notes: '',
  }
  const contact = {
    id: 'c',
    name: 'Test Contact',
    company: '',
    email: '',
    phone: '',
    notes: '',
    smsConsent: false,
    emailConsent: false,
  }
  const names = new Map<string, string>()
  const page = loadLane(
    's',
    { q: '', deals: [], next: 0, total: 2, value: 0, loading: true, error: '' },
    [deal],
    (rows) => rows.forEach((row) => names.set(row.id, row.name)),
  )
  const transport: typeof fetch = async (url) =>
    new URL(String(url)).searchParams.get('offset') === '0'
      ? Response.json({ contacts: [contact], deals: [deal], total: 2, value: 50 })
      : Response.json({ error: 'Unavailable' }, { status: 503 })
  const lane = await run(page.pipe(Effect.provideService(FetchHttpClient.Fetch, transport)))
  expect(lane).toMatchObject({ next: 1, value: 50, deals: [], loading: false, error: 'Unavailable' })
  expect(names.get(deal.contactId)).toBe(contact.name)
})

it('starts assistant and client checks together and keeps the online client if its sibling fails', async () => {
  const started = new Set<string>()
  const both = Promise.withResolvers<void>()
  const transport: typeof fetch = async (url) => {
    const path = new URL(String(url)).pathname
    if (path === '/api/assistant' || path === '/api/assistant/client') {
      started.add(path)
      if (started.size === 2) both.resolve()
      await both.promise
      if (path.endsWith('/client')) return Response.json({ client: 'codex', online: true })
    }
    return Response.json({ error: 'Unavailable' }, { status: 503 })
  }
  const health = await run(
    readHealth(new AbortController().signal).pipe(
      Effect.provideService(FetchHttpClient.Fetch, transport),
      Effect.timeout('1 second'),
    ),
  )
  expect(health.client).toEqual({ client: 'codex', online: true })
  expect(health.assistant).toBeUndefined()
})
