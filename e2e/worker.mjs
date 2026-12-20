// Only selected by the local test_* stage. No fixture routes or external
// transport substitutions are compiled into the deployable Worker.
import worker from '../worker/alchemy.ts'
import { checkListener, installProviders, smtpPeer } from './providers.mjs'

let installed = false
const now = Date.now
let offset = 0
function bindings(env) {
  if (!installed) {
    if (env.CRM_PROVIDER_URL) installProviders(env.CRM_PROVIDER_URL)
    if (env.CRM_MANUAL_CRON) Date.now = () => now() + offset
    installed = true
  }
  return {
    ...env,
    ...(env.CRM_PROVIDER_URL && { EMAIL: undefined, openMailSocket: smtpPeer }),
    ...(env.CRM_PUBLIC_PAGE && { readPublicPage: (url, signal) => fetch(url.href, { signal }) }),
  }
}

async function seed(request, env, action) {
  if (
    request.method !== 'POST' ||
    !env.CRM_FIXTURE_TOKEN ||
    request.headers.get('Authorization') !== `Bearer ${env.CRM_FIXTURE_TOKEN}`
  )
    return new Response(null, { status: 403 })
  const data = await request.json()
  switch (action) {
    case 'providers':
      try {
        await checkListener(env.CRM_PROVIDER_URL)
      } catch (error) {
        return new Response(error.message, { status: 502 })
      }
      break
    case 'clock':
      offset = data.offset
      break
    case 'inventory':
      for (const key of data.keys) await env.FILES.put(key, 'hello')
      break
    case 'age': {
      const { meta } = await env.DB.prepare(
        "UPDATE crm_stage_visits SET entered_at=? WHERE deal_id='tracked'",
      )
        .bind(data.enteredAt)
        .run()
      if (meta.changes !== 1) return new Response('Expected one measured stage', { status: 409 })
      break
    }
    default:
      return new Response(null, { status: 404 })
  }
  return new Response('ok')
}
export default {
  ...worker,
  fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/__fixture/')) return seed(request, env, url.pathname.split('/').at(-1))
    if (env.PUBLIC_URL.startsWith('https:')) {
      url.protocol = 'https:'
      url.host = new URL(env.PUBLIC_URL).host
      request = new Request(url, request)
    }
    return worker.fetch(request, bindings(env), ctx)
  },
  scheduled(event, env, ctx) {
    return worker.scheduled(event, bindings(env), ctx)
  },
}
