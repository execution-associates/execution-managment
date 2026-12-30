import type { Gateway } from '../src/assistant'
import { validModel, type ProviderModel } from '../src/ai-connection'
import { HttpError, isObject, readBoundedStream } from './http'

const catalogs = {
  refuseless: 'https://api.refuseless.com/v1/models',
  openrouter: 'https://openrouter.ai/api/v1/models/user',
  cheaperinference: 'https://api.cheaperinference.com/v1/models?type=text',
} as const

export async function listProviderModels(provider: Gateway, key: string): Promise<ProviderModel[]> {
  const unavailable = 'Could not load the provider’s models. Try again or enter a custom model ID.'
  let payload: unknown
  try {
    const response = await fetch(catalogs[provider], {
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new HttpError(
        502,
        response.status === 401 || response.status === 403
          ? 'The provider rejected access to its model list. Check the API key and its permissions.'
          : unavailable,
      )
    }
    payload = JSON.parse(new TextDecoder().decode(await readBoundedStream(response.body, 4_000_000)))
  } catch (error) {
    if (error instanceof HttpError && error.status === 502) throw error
    throw new HttpError(502, unavailable)
  }
  if (!isObject(payload) || !Array.isArray(payload.data)) throw new HttpError(502, unavailable)
  const models = new Map<string, ProviderModel>()
  for (const model of payload.data) {
    if (!isObject(model) || typeof model.id !== 'string' || !validModel.test(model.id)) continue
    if (model.id.includes(key)) continue
    if (provider === 'cheaperinference' && model.type && model.type !== 'text') continue
    if (Array.isArray(model.endpoints) && !model.endpoints.some(isChatEndpoint)) continue
    if (
      provider === 'cheaperinference' &&
      typeof model.endpoint === 'string' &&
      !isChatEndpoint(model.endpoint)
    )
      continue
    const name = typeof model.name === 'string' ? model.name.trim().slice(0, 160) : ''
    if (!models.has(model.id))
      models.set(model.id, { id: model.id, name: name && !name.includes(key) ? name : model.id })
    if (models.size === 2000) break
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

function isChatEndpoint(endpoint: unknown) {
  return endpoint === '/v1/chat/completions' || endpoint === '/api/v1/chat/completions'
}
