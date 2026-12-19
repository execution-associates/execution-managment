import { version } from '../package.json'
import { categories, project, stableVersion, type Counts, type InstallInfo } from '../src/update-check'
import { HttpError, json, readBoundedStream, readJsonObject } from './http'
import type { AuthContext, Env } from './platform'

export function installation(env: Env, auth: AuthContext): InstallInfo {
  const { state } = auth
  const counts = {} as Counts
  for (const k of categories) counts[k] = state.workspace[k].length
  counts.contacts = state.contactCount ?? counts.contacts
  counts.deals = state.dealCount ?? counts.deals
  return {
    host: env.RUNTIME_HOST ?? 'Unknown',
    receipt: {
      format: 'execution-managment-counts-v1',
      captured: Date.now(),
      version: 'v' + version,
      counts,
    },
  }
}

export async function updateRoute(request: Request, env: Env, auth: AuthContext) {
  if (auth.member.role !== 'admin') throw new HttpError(403, 'Administrator access required.')
  if (request.method === 'GET') return json(installation(env, auth))
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const { action } = await readJsonObject(request, 256)
  if (action !== 'check') throw new HttpError(400, 'Choose Check for updates.')
  // No install details, authentication, incoming headers or cookies accompany this request.
  try {
    const response = await fetch('https://api.github.com/repos/' + project + '/releases/latest', {
      headers: { 'User-Agent': 'execution-managment-update', Accept: 'application/vnd.github+json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error()
    }
    const release = JSON.parse(new TextDecoder().decode(await readBoundedStream(response.body, 256000)))
    if (release.draft !== false || release.prerelease !== false || !stableVersion(release.tag_name))
      throw Error()
    return json({ latest: release.tag_name, ...installation(env, auth) })
  } catch {
    throw new HttpError(
      502,
      'Could not verify the latest stable release. Check GitHub directly or retry later.',
    )
  }
}
