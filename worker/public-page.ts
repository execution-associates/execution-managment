import { HttpError, json, readBoundedStream, readJsonObject } from './http'
import type { Env } from './platform'

function destination(value: unknown, origin: string) {
  const url = typeof value === 'string' && value.length <= 1200 ? URL.parse(value) : null
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.origin === origin ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    !/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(url.hostname) ||
    /\.(localhost|local|internal|lan|home|arpa|test|invalid|onion)$/.test(url.hostname)
  )
    throw new HttpError(400, 'Enter a public HTTPS page you own, without credentials or query parameters.')
  return url
}
export async function readWebsite(request: Request, env: Env) {
  const body = await readJsonObject(request, 2048)
  const origin = new URL(request.url).origin
  let url = destination(body.url, origin)
  if (!env.readPublicPage)
    throw new HttpError(
      503,
      'Page reading is unavailable here. Copy the URL instructions to an agent with web access.',
    )
  const signal = AbortSignal.timeout(12000)
  try {
    for (let hop = 0; hop < 4; hop++) {
      const response = await env.readPublicPage(url, signal)
      if (
        response.status !== 200 ||
        !/^text\/html(?:;|$)/i.test(response.headers.get('Content-Type') || '')
      ) {
        await response.body?.cancel()
        const location = response.headers.get('Location')
        if (!location || ![301, 302, 303, 307, 308].includes(response.status)) break
        url = destination(new URL(location, url).href, origin)
        continue
      }
      const html = new TextDecoder().decode(await readBoundedStream(response.body, 2_000_000))
      if (html.trim()) return json({ html, source: url.href })
      break
    }
  } catch {
    /* Don't echo remote content or network errors. */
  }
  throw new HttpError(
    422,
    'Could not read a public HTML page. Give your agent the site link to inspect in a browser.',
  )
}
