import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import worker from './runtime'
import { openDatabase } from '../vm/storage.mjs'
import { applyPageAnswer, pageCopy, parsePageAnswer } from '../src/site-edit'
import { defaultWebsite } from '../src/website-template'

const origin = 'https://crm.example.org'
let directory, env, session
const api = (path, body, extra = {}) =>
  worker.fetch(
    new Request(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Cookie: session || '', ...extra },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    {},
  )
const draft = {
  ...defaultWebsite('Café Luna', 'administrator'),
  headline: 'Summer',
  heroColor: '#dd0000',
  privacy: 'Private routing note',
  bookings: true,
  visual: {
    order: ['contact', 'hero'],
    labels: { submit: 'Send' },
    styles: { headline: { color: '#2255ff' } },
  },
}
const siteEdit = { slug: 'summer', target: 'Hero', copy: pageCopy(draft) }
const changes = { reply: 'Blue hero', changes: { heroColor: '#2255ff' } }
const connection = { repo: 'alice/private', branch: 'main' }
const target = { private: true, full_name: connection.repo, id: 805, default_branch: 'main' }
const token = crypto.randomUUID()
const github = (body) => api('website/github?page=summer', body)
const answer = (content) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] })
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'em-site-edit-'))
  env = {
    DB: openDatabase(directory),
    ADMIN_TOKEN: crypto.randomUUID(),
    CREDENTIALS_KEY: crypto.randomUUID(),
    OPENROUTER_MODEL: 'example/model',
    OPENROUTER_API_KEY: 'example',
  }
  session = (await api('login', { token: env.ADMIN_TOKEN })).headers.get('Set-Cookie').split(';')[0]
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(directory, { recursive: true, force: true })
})

it('sends only public page content to the API and accepts a narrow edit', async () => {
  const req = { siteEdit, provider: 'openrouter', message: 'Make this blue' }
  fetch.mockResolvedValueOnce(answer(changes))
  expect(await (await api('assistant', req)).json()).toEqual(changes)
  const ctx = JSON.parse(fetch.mock.calls[0][1].body).messages[0].content
  expect(ctx).toContain('/landing/summer')
  expect(ctx).toContain('Café Luna')
  expect(ctx).toContain('"target":"Hero"')
  expect(ctx).not.toMatch(/Private routing note|administrator|stages":/)
  expect((await api('assistant', { ...req, siteEdit: { ...siteEdit, copy: draft } })).status).toBe(400)
  expect(fetch).toHaveBeenCalledTimes(1)
  fetch.mockResolvedValueOnce(answer({ reply: 'done', changes: { ownerId: 'other' } }))
  expect((await api('assistant', req)).status).toBe(422)
  expect((await (await api('website?page=summer')).json()).draft).toBeNull()
})
it('keeps API proposals within the requested target and reports only preview status', async () => {
  const req = { siteEdit, provider: 'openrouter', message: 'Only change the hero background to black.' }
  const patch = { heroColor: '#000000', buttonColor: '#000000' }
  fetch.mockResolvedValueOnce(answer({ reply: 'Done', changes: patch }))
  const rejected = await (await api('assistant', req)).json()
  expect(rejected.changes).toBeUndefined()
  expect(rejected.reply).toContain('outside the requested area')

  fetch.mockResolvedValueOnce(answer({ reply: 'Your page is now live.', changes: { heroColor: '#000000' } }))
  const preview = await (await api('assistant', req)).json()
  expect(preview.changes).toEqual({ heroColor: '#000000' })
  expect(preview.reply).toMatch(/Review the proposed changes.*Publish website/)
  expect((await (await api('website?page=summer')).json()).publishedAt).toBeNull()

  fetch.mockResolvedValueOnce(answer({ reply: 'Hero and buttons updated', changes: patch }))
  const multiple = await (
    await api('assistant', {
      ...req,
      message: 'Change the hero to black and set the buttons to black.',
    })
  ).json()
  expect(multiple.changes).toEqual(patch)
})

it('rejects scriptable colors, arbitrary changes and embedded routing fields', () => {
  for (const patch of [
    { buttonColor: 'red;}' },
    { dealStageId: 'x' },
    { sections: [{ heading: 'ok', body: 'ok', extra: 1 }] },
    { template: 'unknown' },
    { sectionOrder: ['hero', 'services', 'about', 'contact', 'hero'] },
    { headline: 'x'.repeat(126) },
  ])
    expect(() => parsePageAnswer(JSON.stringify({ reply: 'ok', changes: patch }))).toThrow()
})
for (const client of ['codex', 'claude'])
  it('routes a page edit through the connected ' + client + ' runner', async () => {
    const { key } = await (await api('assistant/client', { action: 'begin', client })).json()
    const runner = (token, action, data = {}) =>
      api('studio-runner', { action, client, ...data }, { Authorization: 'Bearer ' + token, Cookie: '' })
    const { grant } = await (await runner(key, 'connect')).json()
    const { id } = await (
      await api('assistant/live', { action: 'ask', client, siteEdit, message: 'Change this to blue' })
    ).json()
    const turn = await (await runner(grant, 'next')).json()
    expect(turn.format).toContain('pages/landing/summer.json')
    expect(turn.format).not.toContain(draft.privacy)
    expect(
      (
        await runner(grant, 'reply', {
          turnId: id,
          answer: JSON.stringify({ reply: 'No', changes: { privacy: 'x' } }),
        })
      ).status,
    ).toBe(400)
    expect((await runner(grant, 'reply', { turnId: id, answer: JSON.stringify(changes) })).status).toBe(200)
    expect((await (await api('assistant/live', { action: 'poll', client, id })).json()).answer).toEqual(
      changes,
    )
    const { id: scopedId } = await (
      await api('assistant/live', {
        action: 'ask',
        client,
        siteEdit,
        message: 'Only change the hero background.',
      })
    ).json()
    expect(
      (
        await runner(grant, 'reply', {
          turnId: scopedId,
          answer: JSON.stringify({
            reply: 'Your page is now live.',
            changes: { ...changes.changes, buttonColor: '#000000' },
          }),
        })
      ).status,
    ).toBe(200)
    const { answer: scoped } = await (
      await api('assistant/live', { action: 'poll', client, id: scopedId })
    ).json()
    expect(scoped.changes).toBeUndefined()
    expect(scoped.reply).toContain('outside the requested area')
  })
it('creates only private repos, discards the creation credential and rejects public destinations', async () => {
  const create = { action: 'create', token, repo: 'private' }
  expect((await api('website/github', create, { Cookie: '' })).status).toBe(401)
  expect((await api('website/github', create, { Origin: 'https://other.example.org' })).status).toBe(403)
  expect((await github({ ...create, repo: '../other' })).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
  fetch.mockResolvedValueOnce(Response.json(target))
  expect((await github(create)).status).toBe(200)
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe('https://api.github.com/user/repos')
  expect(init.redirect).toBe('error')
  expect(JSON.parse(init.body)).toEqual({ name: 'private', private: true, auto_init: true })
  expect((await (await github()).json()).repo).toBeUndefined()
  fetch.mockResolvedValueOnce(Response.json({ ...target, private: false }))
  expect((await github({ ...connection, token, action: 'connect' })).status).toBe(409)
})
it('syncs the selected draft, rejects concurrent changes, preserves CRM settings and disconnects', async () => {
  let file = null,
    writes = 0
  fetch.mockImplementation(async (url, init) => {
    expect(init.headers.Authorization).toBe('Bearer ' + token)
    if (url.endsWith('/repos/alice/private')) return Response.json(target)
    const path = 'pages/landing/summer.json'
    expect(url).toContain('/contents/' + path)
    if (init.method === 'GET') return file ? Response.json(file) : new Response('', { status: 404 })
    const { content, branch } = JSON.parse(init.body)
    expect(branch).toBe('main')
    writes++
    file = { type: 'file', path, sha: 'a'.repeat(40), encoding: 'base64', content }
    return Response.json({ content: file })
  })
  expect((await github({ ...connection, token, action: 'connect' })).status).toBe(200)
  expect(await (await github()).json()).toEqual({ ...connection, editable: true })
  expect(JSON.stringify(await env.DB.prepare('SELECT * FROM provider_credentials').all())).not.toContain(
    token,
  )
  const read = { ...connection, action: 'read' }
  const commit = { ...connection, action: 'commit', revision: 1, sha: null }
  expect((await (await github(read)).json()).sha).toBeNull()
  expect((await github(commit)).status).toBe(409)
  const body = { action: 'save', revision: 0, draft }
  expect((await api('website?page=summer', body)).status).toBe(200)
  expect((await github(commit)).status).toBe(200)
  expect(JSON.parse(Buffer.from(file.content, 'base64').toString())).toEqual(siteEdit.copy)
  expect((await (await github(read)).json()).copy).toEqual(siteEdit.copy)
  expect((await github(commit)).status).toBe(409)
  expect((await github({ ...commit, sha: file.sha, revision: 0 })).status).toBe(409)
  expect((await github({ ...commit, sha: file.sha, branch: 'other' })).status).toBe(409)
  expect((await (await github({ ...commit, sha: file.sha })).json()).unchanged).toBe(true)
  expect(writes).toBe(1)
  file.content = Buffer.from(JSON.stringify(draft)).toString('base64')
  expect((await github(read)).status).toBe(409)
  expect((await github({ action: 'disconnect' })).status).toBe(200)
  expect((await github(read)).status).toBe(409)
})

it('limits API proposals to the clicked text and merges partial styles without replacing siblings', async () => {
  const selection = 'services.1.name'
  const services = [
    { name: 'One', description: 'Keep' },
    { name: 'Two', description: 'Original' },
  ]
  const input = {
    ...draft,
    services,
    visual: {
      ...draft.visual,
      styles: { ...draft.visual.styles, [selection]: { align: 'center', width: 65 } },
    },
  }
  const req = {
    siteEdit: { ...siteEdit, selection, selectionSize: 22.5, copy: pageCopy(input) },
    provider: 'openrouter',
    message: 'Make this blue and bigger, call it Growth',
  }
  const proposed = {
    reply: 'Review',
    text: 'Growth',
    changes: { visual: { styles: { [selection]: { fontSize: 32, color: '#123456' } } } },
  }
  fetch.mockResolvedValueOnce(answer(proposed))
  const result = await (await api('assistant', req)).json()
  expect(result).toEqual(proposed)
  const prompt = JSON.parse(fetch.mock.calls[0][1].body).messages[0].content
  expect(prompt).toContain(selection)
  expect(prompt).toContain('"renderedFontSize":22.5')
  expect(prompt).toContain('"text":"Two"')
  expect(prompt).not.toMatch(/Private routing note|Original|administrator/)
  const next = applyPageAnswer(input, result, selection)
  expect(next.services).toEqual([services[0], { name: 'Growth', description: 'Original' }])
  expect(next.visual).toEqual({
    ...input.visual,
    styles: {
      ...input.visual.styles,
      [selection]: { align: 'center', width: 65, fontSize: 32, color: '#123456' },
    },
  })
  expect(services[1].name).toBe('Two')
  for (const outside of [
    { services: [] },
    { visual: { order: ['hero'] } },
    { visual: { styles: { headline: { fontSize: 44 } } } },
    { visual: { styles: { [selection]: { fontSize: 9999 } } } },
  ]) {
    fetch.mockResolvedValueOnce(answer({ ...proposed, changes: outside }))
    expect((await api('assistant', req)).status).toBe(422)
  }
  expect(
    (await api('assistant', { ...req, siteEdit: { ...req.siteEdit, selection: 'services.3.name' } })).status,
  ).toBe(400)
})
it('edits a label, preserves adjacent section text and declines private copy changes', () => {
  const ask = { reply: 'Updated', text: 'Try it' }
  expect(applyPageAnswer(draft, ask, 'labels.submit').visual.labels).toEqual({ submit: 'Try it' })
  const copy = { ...draft, sections: [{ heading: 'Pricing', body: 'Before' }] }
  expect(applyPageAnswer(copy, ask, 'sections.0.body').sections).toEqual([
    { heading: 'Pricing', body: 'Try it' },
  ])
  for (const id of ['privacy', 'services.0.name', 'sections.0.body', 'hero', '__proto__', undefined])
    expect(() => applyPageAnswer(draft, ask, id)).toThrow()
})
it('retains the selected element through the CLI reply and poll', async () => {
  const client = 'codex'
  const { key } = await (await api('assistant/client', { action: 'begin', client })).json()
  const runner = (token, action, data = {}) =>
    api('studio-runner', { action, client, ...data }, { Authorization: 'Bearer ' + token, Cookie: '' })
  const { grant } = await (await runner(key, 'connect')).json()
  const { id } = await (
    await api('assistant/live', {
      action: 'ask',
      client,
      siteEdit: { ...siteEdit, selection: 'headline' },
      message: 'Call this Blue',
    })
  ).json()
  expect((await (await runner(grant, 'next')).json()).format).toContain('"selection":"headline"')
  expect((await runner(grant, 'reply', { turnId: id, answer: JSON.stringify(changes) })).status).toBe(400)
  const proposal = { reply: 'Try Blue', text: 'Blue' }
  expect((await runner(grant, 'reply', { turnId: id, answer: JSON.stringify(proposal) })).status).toBe(200)
  expect((await (await api('assistant/live', { action: 'poll', client, id })).json()).answer).toEqual(
    proposal,
  )
})
