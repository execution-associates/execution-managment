export interface MailSocket {
  readable: ReadableStream<Uint8Array>
  writable: WritableStream<Uint8Array>
  close: () => Promise<void>
}

export type GmailEnv = {
  GMAIL_USER?: string
  GMAIL_APP_PASSWORD?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  GMAIL_REFRESH_TOKEN?: string
  openMailSocket?: () => MailSocket
}
type Email = { to: string; subject: string; text: string }

export function base64(text: string) {
  const bytes = new TextEncoder().encode(text)
  let result = ''
  for (let i = 0; i < bytes.length; i += 4096) result += String.fromCharCode(...bytes.subarray(i, i + 4096))
  return btoa(result)
}
export function urlSafe(value: string) {
  return value.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
export async function googleTokens(fields: Record<string, string>) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams(fields),
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw new Error('Google authorization failed. Reconnect Gmail in Settings.')
  return response.json() as Promise<{ access_token: string; refresh_token?: string }>
}

export async function sendGmail(env: GmailEnv, message: Email): Promise<string> {
  const validAddress = (value: string) => /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value)
  if (!validAddress(message.to) || /[\r\n]/.test(message.subject))
    throw new Error('Invalid Gmail recipient or subject.')
  const id = crypto.randomUUID() + '@execution.local'
  const mime = [
    'To: ' + message.to,
    'Message-ID: <' + id + '>',
    'Date: ' + new Date().toUTCString(),
    'Subject: =?UTF-8?B?' + base64(message.subject) + '?=',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(message.text)
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '',
  ].join('\r\n')
  if (env.GMAIL_REFRESH_TOKEN && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    const result = await googleTokens({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: env.GMAIL_REFRESH_TOKEN,
    })
    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + result.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: urlSafe(base64(mime)) }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error('Gmail did not confirm delivery.')
    return ((await response.json()) as { id: string }).id
  }
  const user = env.GMAIL_USER
  if (!env.openMailSocket || !user || !validAddress(user) || !env.GMAIL_APP_PASSWORD)
    throw new Error('Gmail is not configured.')
  const socket = env.openMailSocket()
  const reader = socket.readable.getReader()
  const writer = socket.writable.getWriter()
  const timeout = setTimeout(() => {
    void socket.close().catch(() => {})
  }, 20000)
  let buffer = ''
  const decoder = new TextDecoder()
  async function command(line: string | null, expected: number) {
    if (line !== null) await writer.write(new TextEncoder().encode(line + '\r\n'))
    while (true) {
      while (!buffer.includes('\r\n')) {
        const { done, value } = await reader.read()
        if (done || buffer.length > 16384) throw new Error('Gmail closed the connection.')
        buffer += decoder.decode(value, { stream: true })
      }
      const end = buffer.indexOf('\r\n')
      const reply = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      if (Number(reply.slice(0, 3)) !== expected)
        throw new Error('Unexpected Gmail SMTP response (' + reply.slice(0, 3) + ').')
      if (reply[3] !== '-') return
    }
  }
  try {
    await command(null, 220)
    await command('EHLO workspace.local', 250)
    await command('AUTH PLAIN ' + base64('\0' + user + '\0' + env.GMAIL_APP_PASSWORD.replace(/\s/g, '')), 235)
    await command('MAIL FROM:<' + user + '>', 250)
    await command('RCPT TO:<' + message.to + '>', 250)
    await command('DATA', 354)
    await command('From: ' + user + '\r\n' + mime + '\r\n.', 250)
    return id
  } finally {
    clearTimeout(timeout)
    reader.releaseLock()
    writer.releaseLock()
    await socket.close().catch(() => {})
  }
}
