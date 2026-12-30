import type { Gateway } from '../src/assistant'
import { validModel, type AssistantStatus, type ConnectionScopes } from '../src/ai-connection'
import { allowed } from '../src/agent-permissions'
import { aiFields, decryptCredential, encryptCredential, hostAiKey, seal } from './credentials'
import { HttpError, json, requiredText } from './http'
import { sessionWriteCondition, type AuthContext, type Env } from './platform'
import { listProviderModels } from './ai-models'

type AiEnv = Env & { CREDENTIALS_KEY?: string }
type Secret = { iv: string; ciphertext: string }
type PersonalConnection = Secret & { key: string; model: string }

const providers = Object.keys(aiFields) as Gateway[]
const editable = (env: AiEnv) => (env.CREDENTIALS_KEY?.length ?? 0) >= 32
const address = (auth: AuthContext) => auth.member.email.trim().toLowerCase()
const credentialName = (auth: AuthContext, provider: Gateway) =>
  JSON.stringify(['ai-personal', auth.member.id, address(auth), provider])

export function aiProvider(value: unknown): Gateway {
  if (typeof value !== 'string' || !Object.hasOwn(aiFields, value))
    throw new HttpError(400, 'Select a supported AI provider.')
  return value as Gateway
}

function personalRow(env: AiEnv, auth: AuthContext, provider: Gateway) {
  return env.DB.prepare(
    'SELECT iv,ciphertext FROM ai_personal_connections WHERE member_id=? AND member_email=? AND provider=?',
  ).bind(auth.member.id, address(auth), provider)
}

async function readPersonal(
  env: AiEnv,
  auth: AuthContext,
  provider: Gateway,
): Promise<PersonalConnection | null> {
  if (!editable(env)) return null
  const row = await personalRow(env, auth, provider).first<Secret>()
  if (!row) return null
  try {
    const connection = JSON.parse(
      await decryptCredential(env, { ...row, name: credentialName(auth, provider) }),
    )
    return { key: connection.key, model: connection.model, ...row }
  } catch {
    throw new HttpError(503, 'Could not unlock your AI connection. Check the server credential key.')
  }
}

export async function activeAiConnection(env: AiEnv, auth: AuthContext, provider: Gateway) {
  const personal = await readPersonal(env, auth, provider)
  const [key, model] = aiFields[provider]
  const connection = personal ?? { key: env[key], model: env[model] }
  if (!connection.key || !connection.model || !validModel.test(connection.model))
    throw new HttpError(400, 'Connect your AI provider and choose a model first.')
  return { key: connection.key, model: connection.model }
}

export async function aiStatus(env: AiEnv, auth: AuthContext, pair: boolean) {
  const admin = auth.member.role === 'admin'
  const apiAllowed = allowed(auth.member, 'api')
  const names = Object.values(aiFields).flat()
  const stored = admin
    ? await env.DB.prepare(
        `SELECT name FROM provider_credentials WHERE name IN (${names.map(() => '?').join(',')})`,
      )
        .bind(...names)
        .all<{ name: string }>()
    : undefined
  const connections = {} as AssistantStatus['connections']
  const scopes = {} as AssistantStatus['scopes']
  const isStored = (field: string) => stored?.results.some((row) => row.name === field) ?? false
  await Promise.all(
    providers.map(async (provider) => {
      const [key, model] = aiFields[provider]
      const personal = apiAllowed ? await readPersonal(env, auth, provider) : null
      const teamConfigured = apiAllowed && Boolean(env[key] && env[model] && validModel.test(env[model]))
      const active = personal ? 'personal' : teamConfigured ? 'team' : null
      const scope: ConnectionScopes = {
        active,
        personal: personal ? { hasKey: true, model: personal.model, saved: true } : null,
      }
      if (admin) {
        scope.team =
          env[key] || isStored(key) || isStored(model)
            ? { hasKey: Boolean(env[key]), model: env[model] || '', saved: isStored(key) || isStored(model) }
            : null
      }
      scopes[provider] = scope
      connections[provider] = {
        configured: active !== null,
        model: personal?.model ?? (admin ? env[model] || '' : ''),
        saved: Boolean(personal) || (admin && isStored(key)),
      }
    }),
  )
  return json({ pair, editable: apiAllowed && editable(env), connections, scopes } satisfies AssistantStatus)
}

export async function aiConnectionRoute(
  env: AiEnv,
  auth: AuthContext,
  body: Record<string, unknown>,
  catalog: boolean,
) {
  if (!allowed(auth.member, 'api')) throw new HttpError(403, 'Ask an administrator for AI chat access.')
  const scope = body.scope === undefined ? 'team' : body.scope
  if (scope !== 'personal' && scope !== 'team') throw new HttpError(400, 'Choose a connection scope.')
  if (scope === 'team' && auth.member.role !== 'admin')
    throw new HttpError(403, 'Only an administrator can manage team connections.')
  const provider = aiProvider(body.provider)
  const [keyField, modelField] = aiFields[provider]
  const guard = sessionWriteCondition(auth)
  if (body.remove === true && !catalog) {
    if (scope === 'personal') {
      await env.DB.prepare(
        'DELETE FROM ai_personal_connections WHERE member_id=? AND member_email=? AND provider=? AND ' +
          guard.sql,
      )
        .bind(auth.member.id, address(auth), provider, ...guard.params)
        .run()
    } else {
      await env.DB.prepare('DELETE FROM provider_credentials WHERE name IN (?,?) AND ' + guard.sql)
        .bind(keyField, modelField, ...guard.params)
        .run()
    }
    return json({ ok: true })
  }
  const replacement = body.key === undefined ? undefined : requiredText(body.key, 'API key', 2048)
  if (replacement && !/^[!-~]+$/.test(replacement)) throw new HttpError(400, 'Check your API key.')
  const savedKey = async () =>
    scope === 'personal' ? (await readPersonal(env, auth, provider))?.key : env[keyField]
  if (catalog) {
    const key = replacement ?? (await savedKey())
    if (!key) throw new HttpError(400, 'Enter an API key to load available models.')
    return json({ models: await listProviderModels(provider, key) })
  }
  if (!editable(env)) throw new HttpError(503, 'Enable encrypted credential storage on the server first.')
  const model = requiredText(body.model, 'model ID', 160)
  if (!validModel.test(model)) throw new HttpError(400, 'Check your model ID.')
  if (scope === 'personal') return savePersonal(env, auth, provider, model, replacement)
  if (replacement) {
    if (model === replacement) throw new HttpError(400, 'Enter a model ID in the model field.')
    const results = await env.DB.batch([
      await seal(env, keyField, replacement, guard),
      await seal(env, modelField, model, guard),
    ])
    if (!results[0].meta.changes) throw staleConnection()
    return json({ ok: true })
  }
  const saved = await env.DB.prepare('SELECT iv,ciphertext FROM provider_credentials WHERE name=?')
    .bind(keyField)
    .first<Secret>()
  const key = saved ? await decryptCredential(env, { name: keyField, ...saved }) : hostAiKey(env, keyField)
  if (!key) throw new HttpError(400, 'Enter an API key for the team connection.')
  if (model === key) throw new HttpError(400, 'Enter a model ID in the model field.')
  const sameKey = 'EXISTS (SELECT 1 FROM provider_credentials WHERE name=? AND ciphertext=?)'
  const result = await (
    await seal(env, modelField, model, {
      sql:
        guard.sql +
        ' AND ' +
        (saved ? sameKey : 'NOT EXISTS (SELECT 1 FROM provider_credentials WHERE name=?)'),
      params: [...guard.params, keyField, ...(saved ? [saved.ciphertext] : [])],
    })
  ).run()
  if (!result.meta.changes) throw staleConnection()
  return json({ ok: true })
}

async function savePersonal(
  env: AiEnv,
  auth: AuthContext,
  provider: Gateway,
  model: string,
  replacement?: string,
) {
  const old = replacement ? null : await readPersonal(env, auth, provider)
  const key = replacement ?? old?.key
  if (!key) throw new HttpError(400, 'Enter an API key for your personal connection.')
  if (model === key) throw new HttpError(400, 'Enter a model ID in the model field.')
  const { iv, ciphertext } = await encryptCredential(
    env,
    credentialName(auth, provider),
    JSON.stringify({ key, model }),
  )
  const guard = sessionWriteCondition(auth)
  const result = old
    ? await env.DB.prepare(
        'UPDATE ai_personal_connections SET iv=?, ciphertext=? WHERE member_id=? AND member_email=? AND provider=? AND ciphertext=? AND ' +
          guard.sql,
      )
        .bind(iv, ciphertext, auth.member.id, address(auth), provider, old.ciphertext, ...guard.params)
        .run()
    : await env.DB.prepare(
        'INSERT OR REPLACE INTO ai_personal_connections (member_id,member_email,provider,iv,ciphertext) SELECT ?,?,?,?,? WHERE ' +
          guard.sql,
      )
        .bind(auth.member.id, address(auth), provider, iv, ciphertext, ...guard.params)
        .run()
  if (!result.meta.changes) throw staleConnection()
  return json({ ok: true })
}

function staleConnection() {
  return new HttpError(409, 'The connection or workspace changed. Refresh and try again.')
}
