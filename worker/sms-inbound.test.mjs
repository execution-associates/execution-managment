import * as Fx from './effects'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { enqueueAutomation, isAutomationOptedOut, listAutomationOutbox } from './automation'
import { storeInboundEmail } from './files'
import { initializeWorkspace, writeWorkspace } from './platform'
import runtime from './runtime'

const origin = 'https://crm.example.org'
const endpoint = origin + '/api/twilio/inbound'
const credentials = {
  PUBLIC_URL: origin,
  TWILIO_ACCOUNT_SID: 'AC' + '1'.repeat(32),
  TWILIO_FROM: '+12025550121',
  TWILIO_INBOX_EMAIL: 'sales@example.org',
  TWILIO_AUTH_TOKEN: randomUUID(),
}
const incoming = {
  To: credentials.TWILIO_FROM,
  From: '+12025550133',
  AccountSid: credentials.TWILIO_ACCOUNT_SID,
  MessageSid: 'SM' + '2'.repeat(32),
  Body: '  See you at 5, café + lunch?  ',
  SmsStatus: 'received',
  NewField: 'Verify all parameters',
}

function webhook(fields = {}, url = endpoint, secret = credentials.TWILIO_AUTH_TOKEN) {
  const values = { ...incoming, ...fields }
  const payload =
    url +
    Object.keys(values)
      .sort()
      .map((key) => key + values[key])
      .join('')
  return {
    method: 'POST',
    body: new URLSearchParams(values).toString(),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
      'X-Twilio-Signature': createHmac('sha1', secret).update(payload).digest('base64'),
    },
  }
}

describe('Twilio SMS on SQLite', () => {
  let env, directory, session
  const call = (url, init) => runtime.fetch(new Request(url, init), env, {})
  const submit = (fields) => call(endpoint, webhook(fields))
  const admin = (path, body) =>
    call(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Cookie: session, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
  const messages = async () =>
    (await env.DB.prepare('SELECT message FROM mailbox').all()).results.map(({ message }) =>
      JSON.parse(message),
    )
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'em-inbound-sms-'))
    env = {
      ...credentials,
      ADMIN_TOKEN: randomUUID(),
      ADMIN_EMAIL: credentials.TWILIO_INBOX_EMAIL,
      CREDENTIALS_KEY: randomUUID(),
      DB: openDatabase(directory),
    }
    const login = await call(origin + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: env.ADMIN_TOKEN }),
    })
    session = login.headers.get('Set-Cookie').split(';')[0]
  })
  afterEach(() => {
    env.DB.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it('combines stored sender settings with a server-only token and stores one unread message across retries', async () => {
    delete env.TWILIO_FROM
    delete env.TWILIO_ACCOUNT_SID
    expect((await submit()).status).toBe(404)
    expect(
      (
        await admin('providers/configure', {
          provider: 'twilio',
          TWILIO_ACCOUNT_SID: credentials.TWILIO_ACCOUNT_SID,
          TWILIO_FROM: credentials.TWILIO_FROM,
          TWILIO_API_KEY_SID: 'SK' + '3'.repeat(32),
          TWILIO_API_KEY_SECRET: randomUUID(),
        })
      ).status,
    ).toBe(200)
    expect((await (await admin('integrations')).json()).inboxSmsReceiving).toBe(true)
    expect(await (await submit()).text()).toBe('<Response/>')
    expect((await submit()).status).toBe(200)
    const mailbox = await (await admin('mail?folder=messages&channel=sms')).json()
    expect((await (await admin('mail?folder=messages&channel=email')).json()).messages).toEqual([])
    expect(mailbox).toMatchObject({
      unread: 1,
      messages: [
        {
          subject: 'Text message',
          channel: 'sms',
          provider: 'twilio',
          memberId: 'administrator',
          from: incoming.From,
          to: incoming.To,
          body: incoming.Body,
          read: false,
        },
      ],
    })
    expect((await admin('mail', { id: mailbox.messages[0].id, read: true })).status).toBe(200)
    expect((await submit()).status).toBe(200)
    expect(await (await admin('mail/count')).json()).toEqual({ unread: 0 })
    expect(await messages()).toHaveLength(1)
  })

  it('cancels only same-channel follow-ups on verified inbound SMS and stored email', async () => {
    env.FILES = localFiles(directory)
    env.AUTOMATION_SEND_ENABLED = 'true'
    const { workspace } = await initializeWorkspace(env)
    const contact = {
      id: 'contact',
      name: 'Ada',
      email: 'ada@example.org',
      phone: incoming.From,
      emailConsent: true,
      smsConsent: true,
    }
    workspace.contacts = [contact]
    workspace.rules = ['sms', 'email'].map((channel) => ({
      id: channel,
      name: 'Follow-up',
      trigger: 'contact.created',
      channel,
      provider: channel === 'sms' ? 'twilio' : 'cloudflare',
      subject: 'Example',
      body: 'Following up',
      stageId: '',
      delayMinutes: 60,
      enabled: true,
      replyMode: 'unless-reply',
      replyMemberId: 'administrator',
    }))
    const state = async () =>
      Object.fromEntries((await Fx.run(listAutomationOutbox(env))).map((row) => [row.channel, row.status]))
    expect(
      await Fx.run(enqueueAutomation(env, workspace, {
        id: 'welcome',
        trigger: 'contact.created',
        contactId: contact.id,
      })),
    ).toBe(2)
    expect(await state()).toEqual({ sms: 'queued', email: 'queued' })
    expect((await submit()).status).toBe(200)
    expect(await state()).toEqual({ sms: 'skipped', email: 'queued' })
    const raw = new TextEncoder().encode(
      `From: ${contact.email}\r\nTo: ${env.ADMIN_EMAIL}\r\nSubject: Hello\r\n\r\nHi`,
    ).buffer
    await Fx.run(storeInboundEmail(
      env,
      {
        recipient: env.ADMIN_EMAIL,
        sender: contact.email,
        subject: 'Hello',
        contentType: 'text/plain',
        transferEncoding: '7bit',
      },
      raw,
    ))
    expect(await state()).toEqual({ sms: 'skipped', email: 'skipped' })
  })

  it('rejects invalid signatures, changes to signed content, wrong routing and malformed payloads', async () => {
    expect((await call(endpoint, webhook({}, endpoint, randomUUID()))).status).toBe(403)
    const forged = webhook()
    forged.body = forged.body.replace('NewField=Verify', 'NewField=Modified')
    expect((await call(endpoint, forged)).status).toBe(403)
    const duplicate = webhook()
    duplicate.body += '&Body=STOP'
    expect((await call(endpoint, duplicate)).status).toBe(403)
    expect((await call(endpoint + '?test', webhook({}, endpoint + '?test'))).status).toBe(404)
    expect((await submit({ To: '+12025550122' })).status).toBe(403)
    expect((await submit({ AccountSid: 'AC' + '4'.repeat(32) })).status).toBe(403)
    expect((await submit({ SmsStatus: 'sent' })).status).toBe(400)
    expect((await submit({ Body: 'a'.repeat(33000) })).status).toBe(413)
    delete env.TWILIO_AUTH_TOKEN
    expect((await submit()).status).toBe(404)
    expect((await (await admin('integrations')).json()).inboxSmsReceiving).toBe(false)
    expect(await messages()).toEqual([])
    expect(await Fx.run(isAutomationOptedOut(env, 'sms', incoming.From))).toBe(false)
  })

  it('respects the selected private inbox and records STOP even when the member loses access', async () => {
    env.TWILIO_INBOX_EMAIL = 'other@example.org'
    const initial = await initializeWorkspace(env)
    const owner = {
      id: 'other',
      email: env.TWILIO_INBOX_EMAIL,
      name: 'Other',
      role: 'member',
      access: ['Inbox'],
      quotaGB: 1,
      active: true,
    }
    const current = await writeWorkspace(env, initial, {
      ...initial.workspace,
      members: [...initial.workspace.members, owner],
    })
    expect((await (await admin('integrations')).json()).inboxSmsReceiving).toBe(false)
    expect((await submit()).status).toBe(200)
    expect((await messages())[0].memberId).toBe('other')
    expect((await (await admin('mail')).json()).messages).toEqual([])
    await writeWorkspace(env, current, {
      ...current.workspace,
      members: [...initial.workspace.members, { ...owner, active: false }],
    })
    expect((await submit({ MessageSid: 'SM' + '6'.repeat(32), Body: ' stop ' })).status).toBe(503)
    expect(await Fx.run(isAutomationOptedOut(env, 'sms', incoming.From))).toBe(true)
    expect(await messages()).toHaveLength(1)
  })
})

it('accepts signed form data on a Worker with D1 and honors Advanced Opt-Out', async () => {
  const bundle = await build({
    entryPoints: ['worker/cloudflare.ts'],
    external: ['cloudflare:sockets', 'node:*'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  const worker = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'sms-test',
          compatibilityDate: '2026-12-01',
          compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: bundle.outputFiles[0].text } },
          },
          env: {
            DB: { type: 'd1', id: 'sms-test' },
            ...Object.fromEntries(
              Object.entries(credentials).map(([name, value]) => [name, { type: 'text', value }]),
            ),
          },
        },
      },
    ],
  })
  try {
    const DB = await worker.getD1Database('DB')
    const statements = readdirSync('migrations')
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .flatMap((name) => readFileSync(join('migrations', name), 'utf8').split(';'))
      .map((s) => s.trim())
      .filter(Boolean)
    await DB.batch(statements.map((sql) => DB.prepare(sql)))
    await initializeWorkspace({ DB, ADMIN_EMAIL: credentials.TWILIO_INBOX_EMAIL })
    const response = await worker.dispatchFetch(endpoint, webhook({ OptOutType: 'STOP', Body: 'Baja' }))
    expect(response.status).toBe(200)
    expect(await Fx.run(isAutomationOptedOut({ DB }, 'sms', incoming.From))).toBe(true)
    expect(await DB.prepare('SELECT count(*) FROM mailbox').first('count(*)')).toBe(1)
  } finally {
    await worker.dispose()
  }
}, 20000)
