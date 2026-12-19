import { checkedCopy, pageCopy, pageFile } from '../src/site-edit'
import { readSecret, seal } from './credentials'
import { HttpError, isObject, json, readBoundedStream, readJsonObject, requiredText } from './http'
import type { Env } from './platform'

const secret = 'WEBSITE_GITHUB'
const namePattern = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/
const pathPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/
const shaPattern = /^[a-f0-9]{40}$/
type Connection = { repo: string; id: number; token: string; branch: string }
type Saved = { revision: number; draft: string } | null
async function github(token: string, path: string, method = 'GET', data?: unknown, missing = false) {
  try {
    const result = await fetch('https://api.github.com/' + path, {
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
    })
    if (!result.ok) {
      await result.body?.cancel()
      if (missing && result.status === 404) return null
      if (method === 'PUT' && [409, 422].includes(result.status))
        throw new HttpError(
          409,
          'GitHub refused the change. Check the current file and branch protections before retrying.',
        )
      throw new HttpError(
        502,
        'GitHub returned ' + result.status + '. Check the repository name, token and permissions.',
      )
    }
    const obj: unknown = JSON.parse(new TextDecoder().decode(await readBoundedStream(result.body, 200_000)))
    if (!isObject(obj)) throw Error()
    return obj
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(502, 'Could not confirm the GitHub result. Check the repository before trying again.')
  }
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
export async function siteGithub(
  request: Request,
  env: Env & { CREDENTIALS_KEY?: string },
  slug: string,
  saved: () => Promise<Saved>,
) {
  if (request.method === 'GET') {
    const stored = await readSecret(env, secret)
    const config: Connection | null = stored ? JSON.parse(stored) : null
    return json({
      editable: (env.CREDENTIALS_KEY?.length ?? 0) >= 32,
      repo: config?.repo,
      branch: config?.branch,
    })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const body = await readJsonObject(request, 4096)
  if (body.action === 'disconnect') {
    await env.DB.prepare('DELETE FROM provider_credentials WHERE name=?').bind(secret).run()
    return json({ ok: true })
  }
  if (body.action === 'create' || body.action === 'connect') {
    const token = requiredText(body.token, 'GitHub token', 1024)
    const repo = requiredText(body.repo, 'repository', 140)
    if (!/^[\w-]{16,1024}$/.test(token)) throw new HttpError(400, 'Check your GitHub token.')
    if (body.action === 'create') {
      if (!namePattern.test(repo)) throw new HttpError(400, 'Enter the new repository name without an owner.')
      const created = await github(token, 'user/repos', 'POST', {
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
        throw new HttpError(502, 'Check your GitHub account before retrying creation.')
      return json({ repo: created.full_name })
    }
    if (!pathPattern.test(repo)) throw new HttpError(400, 'Enter owner/repository.')
    const target = verifyRepo(await github(token, 'repos/' + repo), repo)
    await (await seal(env, secret, JSON.stringify({ ...target, token }))).run()
    return json({ repo: target.repo, branch: target.branch })
  }
  if (body.action !== 'read' && body.action !== 'commit') throw new HttpError(400, 'Unknown GitHub action.')
  const stored = await readSecret(env, secret)
  if (!stored) throw new HttpError(409, 'Connect a private GitHub repository first.')
  const { repo, id, token, branch }: Connection = JSON.parse(stored)
  if (body.repo !== repo || body.branch !== branch)
    throw new HttpError(409, 'Your connection changed. Reopen the editor.')
  const root = 'repos/' + repo
  const current = verifyRepo(await github(token, root), repo)
  if (current.id !== id || current.branch !== branch)
    throw new HttpError(409, 'Your repository changed. Reconnect GitHub.')
  const file = pageFile(slug)
  const path = root + '/contents/' + file
  const info = await github(token, path + '?ref=' + encodeURIComponent(branch), 'GET', undefined, true)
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
      copy = checkedCopy(JSON.parse(raw))
    } catch {
      throw new HttpError(409, 'This file is not a valid CRM page. Check the JSON on GitHub.')
    }
  }
  const sha = info?.sha ?? null
  if (body.action === 'read') return json({ copy, sha })
  if (body.sha !== sha)
    throw new HttpError(409, 'The file changed on GitHub. Review the latest version first.')
  const local = await saved()
  if (!local?.draft || body.revision !== local.revision)
    throw new HttpError(409, 'Save or reload the current draft first.')
  const source = pageCopy(JSON.parse(local.draft))
  const bytes = new TextEncoder().encode(JSON.stringify(source, null, 2) + '\n')
  const content = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
  if (info && String(info.content).replace(/\s/g, '') === content) return json({ sha, unchanged: true })
  const result = await github(token, path, 'PUT', {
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
    throw new HttpError(502, 'Check the saved page on GitHub before retrying.')
  return json({ sha: result.content.sha })
}
