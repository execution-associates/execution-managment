import * as Fx from './effects'
import { afterEach, expect, it, vi } from 'vitest'
import { sendGmail } from './gmail'
import { emailPreview } from './files'

afterEach(() => vi.unstubAllGlobals())
it('uses real From and Reply-To addresses instead of the bounce envelope for replies', async () => {
  const raw = new TextEncoder().encode(
    'From: Alex <alex@example.org>\r\nReply-To: hello@example.org\r\nSubject: Intro\r\n\r\nWelcome',
  )
  expect(
    await Fx.run(emailPreview(raw.buffer, {
      sender: 'bounce@cf-bounce.example.org',
      recipient: 'you@example.org',
      subject: 'Intro',
      contentType: 'text/plain',
      transferEncoding: '',
    })),
  ).toMatchObject({ from: 'alex@example.org', replyTo: 'hello@example.org', body: 'Welcome' })
})
it('turns multipart mail into a text-only preview', async () => {
  const raw = new TextEncoder().encode(
    [
      'Subject: =?utf-8?B?SGVsbG8=?=',
      'Content-Type: multipart/alternative; boundary=split',
      '',
      '--split',
      'Content-Type: text/plain',
      '',
      'Original content',
      '--split',
      'Content-Type: text/html',
      '',
      '<strong>Styled</strong>',
      '--split--',
      '',
    ].join('\r\n'),
  )
  const result = await Fx.run(emailPreview(raw.buffer, {
    sender: 'a@example.com',
    recipient: 'b@example.org',
    contentType: 'multipart/alternative',
    transferEncoding: '',
    subject: 'fallback',
  }))
  expect(result).toEqual({ subject: 'Hello', body: 'Original content' })
})
it('prefers OAuth and sends a properly encoded Gmail message using a refreshed access token', async () => {
  const post = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'access' }))
    .mockResolvedValueOnce(Response.json({ id: 'gmail-result' }))
  vi.stubGlobal('fetch', post)
  const result = await sendGmail(
    {
      GOOGLE_CLIENT_ID: 'client',
      GOOGLE_CLIENT_SECRET: 'secret',
      GMAIL_REFRESH_TOKEN: 'refresh',
      GMAIL_USER: 'x@example.com',
      GMAIL_APP_PASSWORD: 'app',
    },
    { to: 'a@example.com', subject: 'Hello', text: 'A line\nAnother' },
  )
  expect(result).toBe('gmail-result')
  expect(post).toHaveBeenCalledTimes(2)
  expect(post.mock.calls[0][1].body.get('refresh_token')).toBe('refresh')
  expect(post.mock.calls[1][1].headers.Authorization).toBe('Bearer access')
  const mail = Buffer.from(JSON.parse(post.mock.calls[1][1].body).raw, 'base64url').toString()
  expect(mail).toContain('To: a@example.com\r\n')
  expect(mail).toContain('Subject: =?UTF-8?B?SGVsbG8=?=')
})
it('handles SMTP multiline replies, app passwords and message acceptance', async () => {
  const writes: string[] = []
  const responses = [
    '220 ready',
    '250-test',
    '250 ok',
    '235 authenticated',
    '250 ok',
    '250 ok',
    '354 send message',
    '250 queued',
    '',
  ].join('\r\n')
  const close = vi.fn(async () => {})
  const openMailSocket = () => ({
    readable: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(responses))
        controller.close()
      },
    }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        writes.push(new TextDecoder().decode(chunk))
      },
    }),
    close,
  })
  const env = { GMAIL_USER: 'x@example.com', GMAIL_APP_PASSWORD: 'ap pp', openMailSocket }
  await sendGmail(env, { to: 'a@example.com', subject: 'Test', text: 'Body' })
  expect(writes[1]).toBe('AUTH PLAIN ' + btoa('\0x@example.com\0appp') + '\r\n')
  expect(writes[3]).toBe('RCPT TO:<a@example.com>\r\n')
  expect(writes[5]).toContain('From: x@example.com')
  expect(close).toHaveBeenCalledOnce()
  await expect(
    sendGmail(env, { to: 'a@example.com', subject: 'Test\nBcc: second@example.com', text: 'Body' }),
  ).rejects.toThrow('Invalid Gmail')
})
