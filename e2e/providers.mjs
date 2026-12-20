// Loaded only by the isolated pilot processes. Preserve the platform's fetch
// for the loopback bridge; no provider URL ever reaches the network.
const send = globalThis.fetch.bind(globalThis)
export async function checkListener(address) {
  const response = await send(address, { method: 'HEAD', redirect: 'error' })
  if (response.status !== 204) throw Error('Provider listener returned ' + response.status)
}
export function installProviders(address) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}$/.test(address)) throw Error('Invalid fixture listener')
  globalThis.fetch = async (input, init = {}) => {
    const { method, headers, body } = init
    const form = body instanceof URLSearchParams
    if (body != null && typeof body !== 'string' && !form) throw Error('Unsupported external fixture body')
    return send(address, {
      method: 'POST',
      signal: init.signal,
      redirect: 'error',
      body: JSON.stringify({
        url: String(input),
        method: method ?? 'GET',
        headers: Object.fromEntries(new Headers(headers)),
        body: form ? body.toString() : body,
        form,
      }),
    })
  }
}

// Simulate the external TLS peer, not Gmail's CRM transport. The pilot still
// exercises the real SMTP conversation, MIME encoding and provider selection.
export function smtpPeer() {
  const encoder = new TextEncoder()
  let input
  const reply = (text) => input.enqueue(encoder.encode(text + '\r\n'))
  const readable = new ReadableStream({
    start(controller) {
      input = controller
      reply('220 SMTP pilot ready')
    },
  })
  const writable = new WritableStream({
    async write(chunk) {
      const line = new TextDecoder().decode(chunk)
      if (line.startsWith('EHLO ')) return reply('250 SMTP pilot ready')
      if (line.startsWith('AUTH PLAIN ')) return reply('235 Accepted')
      if (/^(MAIL FROM|RCPT TO):/.test(line)) return reply('250 Accepted')
      if (line === 'DATA\r\n') return reply('354 Continue')
      if (!line.endsWith('\r\n.\r\n')) throw Error('Incomplete message')
      const result = await fetch('smtp://smtp.gmail.com', { method: 'POST', body: line })
      reply(result.ok ? '250 Accepted' : '500 Rejected')
    },
  })
  return {
    readable,
    writable,
    async close() {
      input.close()
    },
  }
}
