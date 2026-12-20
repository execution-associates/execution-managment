import * as Contracts from '../src/contracts'
import { Effect, Result } from 'effect'
import * as Fx from './effects'
import { aiFields, seal } from './credentials'
import { allowed, hasStudio } from '../src/agent-permissions'
import { agentPrompt, agentSuggestion, applyAgentAction } from './agent-permissions'
import { type Gateway, type ChatTurn } from '../src/assistant'
import type { AuthContext, Env } from './platform'
import { HttpError, isObject, json, reply, readBoundedStream, readJsonObject, requiredText } from './http'
import { sections } from './access'
import { clientAdmin, connectedClient } from './studio-client'
import { canPair, pairedChat } from './paired'
import { parsePageAnswer } from '../src/site-edit'
import { draftFormat, parseDraft } from './structured'
import { sitePrompt } from './site-prompt'

export const endpoints = {
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  cheaperinference: 'https://api.cheaperinference.com/v1/chat/completions',
}
const validModel = /^[\w.:/-]{1,160}$/
export function assistantRoute(request: Request, env: Env & { CREDENTIALS_KEY?: string }, auth: AuthContext) {
  return Effect.gen(function* () {
    const member = auth.member
    const admin = member.role === 'admin'
    const deny = () => new HttpError(403, 'Ask an administrator for this AI permission.')
    if (!hasStudio(member)) return yield* deny()
    const path = new URL(request.url).pathname
    if (path === '/api/assistant/apply') return yield* applyAgentAction(request, env, auth)
    if (!admin && (path === '/api/assistant/connection' || path === '/api/assistant/pair'))
      return yield* deny()
    if ((path === '/api/assistant/client' || path === '/api/assistant/live') && !allowed(member, 'cli'))
      return yield* deny()
    if (path === '/api/assistant' && request.method === 'POST' && !allowed(member, 'api'))
      return yield* deny()
    if (path === '/api/assistant/client') return yield* clientAdmin(request, env, auth)
    if (path === '/api/assistant/live' && request.method === 'POST') {
      const client = yield* connectedClient(env, auth.sessionHash)
      if (!client) return yield* new HttpError(409, 'Pair your CLI again.')
      return yield* pairedChat(request, env, auth, client)
    }
    if (path === '/api/assistant/pair' && request.method === 'POST')
      return yield* pairedChat(request, env, auth)
    if (request.method === 'GET' && path === '/api/assistant') {
      const stored = yield* Fx.query(() =>
        env.DB.prepare('SELECT name FROM provider_credentials WHERE name IN (?,?,?,?)')
          .bind(...Object.values(aiFields).flat())
          .all<{ name: string }>(),
      )
      const connection = (provider: keyof typeof aiFields) => {
        const [key, model] = aiFields[provider]
        return {
          configured: allowed(member, 'api') && Boolean(env[key] && env[model]),
          model: admin ? env[model] || '' : '',
          saved: admin && stored.results.some((s) => s.name === key),
        }
      }
      return yield* reply(Contracts.AssistantStatus, {
        pair: admin && (yield* canPair(env)),
        editable: admin && (env.CREDENTIALS_KEY?.length ?? 0) >= 32,
        connections: {
          openrouter: connection('openrouter'),
          cheaperinference: connection('cheaperinference'),
        },
      })
    }
    if (request.method !== 'POST' || !['/api/assistant', '/api/assistant/connection'].includes(path))
      return yield* new HttpError(404, 'Unknown assistant endpoint.')
    const body = yield* Fx.wait(readJsonObject(request, path.endsWith('connection') ? 8192 : 2_200_000))
    if (typeof body.provider !== 'string' || !Object.hasOwn(endpoints, body.provider))
      return yield* new HttpError(400, 'Select a supported AI provider.')
    const provider = body.provider as Gateway
    const [key, model] = aiFields[provider]
    if (path.endsWith('/connection')) {
      if (body.remove === true) {
        yield* Fx.query(() =>
          env.DB.prepare('DELETE FROM provider_credentials WHERE name IN (?,?)').bind(key, model).run(),
        )
      } else {
        const secret = yield* Fx.validate(requiredText, body.key, 'API key', 2048)
        const id = yield* Fx.validate(requiredText, body.model, 'model ID', 160)
        if (!validModel.test(id) || !/^[!-~]+$/.test(secret))
          return yield* new HttpError(400, 'Check your API key and model ID.')
        const sealedKey = yield* seal(env, key, secret)
        const sealedModel = yield* seal(env, model, id)
        yield* Fx.query(() => env.DB.batch([sealedKey, sealedModel]))
      }
      return yield* reply(Contracts.Ok, { ok: true })
    }
    if (!env[key] || !env[model] || !validModel.test(env[model]))
      return yield* new HttpError(400, 'Connect your AI provider and choose a model first.')
    const message = yield* Fx.validate(requiredText, body.message, 'request', 4000)
    const history = body.history ?? []
    if (!Array.isArray(history) || history.length > 8)
      return yield* new HttpError(400, 'Start a new conversation.')
    const turns: ChatTurn[] = yield* Fx.guard(() =>
      history.map((item): ChatTurn => {
        if (!isObject(item) || (item.role !== 'user' && item.role !== 'assistant'))
          throw new HttpError(400, 'Check the chat history.')
        return { role: item.role, content: requiredText(item.content, 'chat message', 5000) }
      }),
    )
    const section = sections.find((s) => s === body.section) ?? 'Overview'
    const image = body.image
    if (
      image !== undefined &&
      (typeof image !== 'string' ||
        image.length > 2_100_000 ||
        !/^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[A-Za-z0-9+/]+=*$/.test(image))
    )
      return yield* new HttpError(400, 'Use a JPEG or PNG screenshot up to 1.5 MB.')
    if (
      !admin &&
      (body.siteEdit !== undefined || body.operations || body.briefing || body.report || body.kind)
    )
      return yield* deny()
    const page = yield* Fx.validate(sitePrompt, body.siteEdit)
    const kind =
      body.operations === true
        ? 'operations'
        : body.briefing === true
          ? 'briefing'
          : body.report === true
            ? 'report'
            : undefined
    const payload = {
      model: env[model],
      max_tokens: 2600,
      messages: [
        {
          role: 'system',
          content:
            draftFormat(kind) ?? page ?? agentPrompt(auth.state.workspace, member, section, auth.state),
        },
        ...(kind ? [] : turns),
        {
          role: 'user',
          content:
            image && !kind
              ? [
                  { type: 'text', text: message },
                  { type: 'image_url', image_url: { url: image } },
                ]
              : message,
        },
      ],
    }
    let answer: unknown
    const completionResult = yield* Effect.result(
      Effect.gen(function* () {
        const res = yield* Fx.wait(
          fetch(endpoints[provider], {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + env[key],
            },
            redirect: 'error',
            signal: AbortSignal.timeout(45000),
            body: JSON.stringify(payload),
          }),
        )
        if (!res.ok) {
          yield* Fx.wait(res.body?.cancel())
          return yield* Effect.fail(
            new HttpError(
              502,
              'AI provider returned ' + res.status + '. Check model access, image support and credits.',
            ),
          )
        }
        const result = yield* Fx.validate(
          JSON.parse,
          new TextDecoder().decode(yield* Fx.wait(readBoundedStream(res.body, 128_000))),
        )
        answer = result?.choices?.[0]?.message?.content
      }),
    )
    if (Result.isFailure(completionResult)) {
      const e = completionResult.failure

      if (e instanceof HttpError) return yield* Effect.fail(Fx.failure(e))
      return yield* new HttpError(
        502,
        'Could not reach the AI provider. Check your connection and try again.',
      )
    }
    if (typeof answer !== 'string') return yield* new HttpError(502, 'The model did not return an answer.')
    try {
      if (kind) return yield* reply(Contracts.DraftAnswer, parseDraft(kind, answer))
      return json(page ? parsePageAnswer(answer) : agentSuggestion(answer, auth.state.workspace, member))
    } catch (error) {
      if (error instanceof HttpError) return yield* Effect.fail(Fx.failure(error))
      return yield* new HttpError(
        422,
        'The model returned an unsupported proposal. Try a more specific request or another model.',
      )
    }
  })
}
