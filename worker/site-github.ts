import * as Contracts from '../src/contracts'
import { Effect, Result, Schema } from 'effect'
import * as Fx from './effects'
import { checkedCopy, pageCopy, pageFile } from '../src/site-edit'
import { readSecret, seal } from './credentials'
import { HttpError, isObject, json, reply, readBoundedStream, readJsonObject, requiredText } from './http'
import type { Env } from './platform'

const secret = 'WEBSITE_GITHUB'
const namePattern = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/
const pathPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/
const shaPattern = /^[a-f0-9]{40}$/
type Connection = { repo: string; id: number; token: string; branch: string }
type Saved = { revision: number; draft: string } | null
function github(token: string, path: string, method = 'GET', data?: unknown, missing = false) {
  return Effect.gen(function* () {
    const remoteResult = yield* Effect.result(
      Effect.gen(function* () {
        const result = yield* Fx.wait(
          fetch('https://api.github.com/' + path, {
            method,
            redirect: 'error',
            signal: AbortSignal.timeout(12000),
            headers: {
              Authorization: 'Bearer ' + token,
              Accept: 'application/vnd.github+json',
              'User-Agent': 'Execution-Managment',
              'Content-Type': 'application/json',
            },
            body: data ? JSON.stringify(data) : undefined,
          }),
        )
        if (!result.ok) {
          yield* Fx.wait(result.body?.cancel())
          if (missing && result.status === 404) return null
          if (method === 'PUT' && [409, 422].includes(result.status))
            return yield* Effect.fail(
              new HttpError(
                409,
                'GitHub refused the change. Check the current file and branch protections before retrying.',
              ),
            )
          return yield* Effect.fail(
            new HttpError(
              502,
              'GitHub returned ' + result.status + '. Check the repository name, token and permissions.',
            ),
          )
        }
        const obj: unknown = yield* Fx.validate(
          JSON.parse,
          new TextDecoder().decode(yield* Fx.wait(readBoundedStream(result.body, 200_000))),
        )
        if (!isObject(obj)) return yield* Effect.fail(Fx.failure(Error()))
        return obj
      }),
    )
    if (Result.isSuccess(remoteResult)) return remoteResult.success
    const e = remoteResult.failure

    if (e instanceof HttpError) return yield* Effect.fail(Fx.failure(e))
    return yield* new HttpError(
      502,
      'Could not confirm the GitHub result. Check the repository before trying again.',
    )
  })
}
function verifyRepo(data: Record<string, unknown> | null, repo: string) {
  if (
    !data ||
    data.private !== true ||
    typeof data.full_name !== 'string' ||
    !pathPattern.test(data.full_name) ||
    data.full_name.toLowerCase() !== repo.toLowerCase() ||
    typeof data.id !== 'number' ||
    typeof data.default_branch !== 'string' ||
    !data.default_branch ||
    data.archived
  )
    throw new HttpError(409, 'Choose an active private GitHub repository.')
  return { repo: data.full_name, id: data.id, branch: data.default_branch }
}

// Called only after site admin + same-origin checks. Never attach GitHub credentials to an AI request.
export function siteGithub(
  request: Request,
  env: Env & { CREDENTIALS_KEY?: string },
  slug: string,
  saved: () => Promise<Saved>,
) {
  return Effect.gen(function* () {
    if (request.method === 'GET') {
      const stored = yield* readSecret(env, secret)
      const config: Connection | null = stored ? yield* Fx.validate(JSON.parse, stored) : null
      return yield* reply(Contracts.SiteGitHubConfig, {
        editable: (env.CREDENTIALS_KEY?.length ?? 0) >= 32,
        repo: config?.repo,
        branch: config?.branch,
      })
    }
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    const body = yield* Fx.wait(readJsonObject(request, 4096))
    if (body.action === 'disconnect') {
      yield* Fx.query(() =>
        env.DB.prepare('DELETE FROM provider_credentials WHERE name=?').bind(secret).run(),
      )
      return yield* reply(Contracts.Ok, { ok: true })
    }
    if (body.action === 'create' || body.action === 'connect') {
      const token = yield* Fx.validate(requiredText, body.token, 'GitHub token', 1024)
      const repo = yield* Fx.validate(requiredText, body.repo, 'repository', 140)
      if (!/^[\w-]{16,1024}$/.test(token)) return yield* new HttpError(400, 'Check your GitHub token.')
      if (body.action === 'create') {
        if (!namePattern.test(repo))
          return yield* new HttpError(400, 'Enter the new repository name without an owner.')
        const created = yield* github(token, 'user/repos', 'POST', {
          name: repo,
          private: true,
          auto_init: true,
        })
        if (
          !created ||
          created.private !== true ||
          typeof created.full_name !== 'string' ||
          !pathPattern.test(created.full_name)
        )
          return yield* new HttpError(502, 'Check your GitHub account before retrying creation.')
        return json({ repo: created.full_name })
      }
      if (!pathPattern.test(repo)) return yield* new HttpError(400, 'Enter owner/repository.')
      const target = yield* Fx.validate(verifyRepo, yield* github(token, 'repos/' + repo), repo)
      yield* Fx.wait((yield* seal(env, secret, JSON.stringify({ ...target, token }))).run())
      return json({ repo: target.repo, branch: target.branch })
    }
    if (body.action !== 'read' && body.action !== 'commit')
      return yield* new HttpError(400, 'Unknown GitHub action.')
    const stored = yield* readSecret(env, secret)
    if (!stored) return yield* new HttpError(409, 'Connect a private GitHub repository first.')
    const { repo, id, token, branch }: Connection = yield* Fx.validate(JSON.parse, stored)
    if (body.repo !== repo || body.branch !== branch)
      return yield* new HttpError(409, 'Your connection changed. Reopen the editor.')
    const root = 'repos/' + repo
    const current = yield* Fx.validate(verifyRepo, yield* github(token, root), repo)
    if (current.id !== id || current.branch !== branch)
      return yield* new HttpError(409, 'Your repository changed. Reconnect GitHub.')
    const file = pageFile(slug)
    const path = root + '/contents/' + file
    const info = yield* github(token, path + '?ref=' + encodeURIComponent(branch), 'GET', undefined, true)
    let copy
    if (info) {
      try {
        if (
          info.type !== 'file' ||
          info.path !== file ||
          info.encoding !== 'base64' ||
          typeof info.content !== 'string' ||
          typeof info.sha !== 'string' ||
          !shaPattern.test(info.sha)
        )
          throw Error()
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(
          Uint8Array.from(atob(info.content), (c) => c.charCodeAt(0)),
        )
        copy = Schema.decodeUnknownSync(Contracts.PageCopy)(checkedCopy(JSON.parse(raw)))
      } catch {
        return yield* new HttpError(409, 'This file is not a valid CRM page. Check the JSON on GitHub.')
      }
    }
    const sha = typeof info?.sha === 'string' ? info.sha : null
    if (body.action === 'read') return yield* reply(Contracts.SiteGitHubRemote, { copy, sha })
    if (body.sha !== sha)
      return yield* new HttpError(409, 'The file changed on GitHub. Review the latest version first.')
    const local = yield* Fx.wait(saved())
    if (!local?.draft || body.revision !== local.revision)
      return yield* new HttpError(409, 'Save or reload the current draft first.')
    const source = pageCopy(yield* Fx.validate(JSON.parse, local.draft))
    const bytes = new TextEncoder().encode(JSON.stringify(source, null, 2) + '\n')
    const content = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
    if (info && sha && String(info.content).replace(/\s/g, '') === content)
      return yield* reply(Contracts.SiteGitHubCommit, { sha, unchanged: true })
    const result = yield* github(token, path, 'PUT', {
      message: 'Update ' + file,
      branch,
      content,
      ...(sha ? { sha } : {}),
    })
    if (
      !result ||
      !isObject(result.content) ||
      typeof result.content.sha !== 'string' ||
      !shaPattern.test(result.content.sha)
    )
      return yield* new HttpError(502, 'Check the saved page on GitHub before retrying.')
    return yield* reply(Contracts.SiteGitHubCommit, { sha: result.content.sha })
  })
}
