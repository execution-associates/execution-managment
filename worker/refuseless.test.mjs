import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import worker from './runtime'

it('stores the Refuseless key encrypted and sends only validated page preferences to its fixed API', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'crm-ai-'))
  const env = {
    DB: openDatabase(directory),
    ADMIN_TOKEN: crypto.randomUUID(),
    CREDENTIALS_KEY: crypto.randomUUID(),
  }
  const origin = 'https://crm.example.org'
  let cookie = ''
  const api = (path, body) =>
    worker.fetch(
      new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { origin, cookie, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
      {},
    )
  const key = crypto.randomUUID()
  const model = 'deepseek-v4.1-flash-fast'
  const provider = 'refuseless'
  const chat = { provider, section: 'Contacts', message: 'Change the accent to black' }
  const answer = { reply: 'Try this', appearance: { accent: 'black' } }
  const gateway = vi.fn(async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] }),
  )
  vi.stubGlobal('fetch', gateway)
  try {
    const login = await api('login', { token: env.ADMIN_TOKEN })
    cookie = login.headers.get('Set-Cookie').split(';')[0]
    expect((await api('assistant/connection', { provider, key, model })).status).toBe(200)
    const stored = await env.DB.prepare(
      "SELECT ciphertext FROM provider_credentials WHERE name='REFUSELESS_API_KEY'",
    ).first()
    expect(stored.ciphertext).toBeTruthy()
    expect(stored.ciphertext).not.toContain(key)
    const status = await (await api('assistant')).json()
    expect(status.connections.refuseless).toEqual({ configured: true, model, saved: true })
    expect(JSON.stringify(status)).not.toContain(key)
    const appearance = { accent: 'blue', theme: 'dark', menu: 'side' }
    expect(
      (await api('assistant', { ...chat, pageContext: { appearance: { ...appearance, accent: 'invalid' } } }))
        .status,
    ).toBe(400)
    expect(
      (await api('assistant', { ...chat, pageContext: { appearance, layout: { panels: [] } } })).status,
    ).toBe(400)
    expect(gateway).not.toHaveBeenCalled()
    const result = await api('assistant', {
      ...chat,
      pageContext: { appearance, privateNote: 'DO_NOT_INCLUDE' },
    })
    expect(await result.json()).toEqual(answer)
    expect(gateway).toHaveBeenCalledTimes(1)
    const [url, init] = gateway.mock.calls[0]
    expect(url).toBe('https://api.refuseless.com/v1/chat/completions')
    expect(init.redirect).toBe('manual')
    expect(init.headers.Authorization).toBe('Bearer ' + key)
    expect(init.body).not.toContain(key)
    expect(init.body).not.toContain('DO_NOT_INCLUDE')
    const request = JSON.parse(init.body)
    expect(request.model).toBe(model)
    expect(request.messages[0].content).toContain('The current CRM page is Contacts.')
    expect(request.messages[0].content).toContain(JSON.stringify(appearance))
    gateway.mockResolvedValueOnce(Response.redirect('https://example.org/other'))
    expect((await api('assistant', chat)).status).toBe(502)
    expect(gateway).toHaveBeenCalledTimes(2)
    gateway.mockClear()
    expect((await api('assistant/connection', { provider, remove: true })).ok).toBe(true)
    expect((await api('assistant', chat)).status).toBe(400)
    expect(gateway).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    env.DB.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
