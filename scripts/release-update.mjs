// Run from a trusted deployment host. This module is never imported by the app.
import { spawnSync } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repo = 'execution-associates/execution-managment'
const source = 'https://github.com/' + repo + '.git'
const latest = 'https://api.github.com/repos/' + repo + '/releases/latest'
const stable = /^v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const sha = /^[0-9a-f]{40}$/

function compare(a, b) {
  const left = a.slice(1).split('.').map(Number)
  const right = b.slice(1).split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

async function getRelease(fetcher, git) {
  const response = await fetcher(latest, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'execution-managment-update' },
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error('GitHub release check failed with HTTP ' + response.status)
  const { tag_name: tag, draft, prerelease } = await response.json()
  if (draft !== false || prerelease !== false || typeof tag !== 'string' || !stable.test(tag))
    throw new Error('Expected a published vX.Y.Z release.')
  // Capture the peeled commit now. Refuse a tag moved before the subsequent fetch.
  const ref = 'refs/tags/' + tag
  const lines = git('ls-remote', '--tags', source, ref, ref + '^{}').split('\n')
  const refs = new Map(lines.map((line) => line.trim().split(/\s+/).reverse()))
  const commit = refs.get(ref + '^{}') || refs.get(ref)
  if (!sha.test(commit)) throw new Error('Cannot resolve the release tag.')
  return { tag, commit }
}

function validateHost(root, target, env) {
  const hook = env.CRM_UPDATE_BACKUP
  if (!hook || !isAbsolute(hook)) throw new Error('Set CRM_UPDATE_BACKUP to an absolute executable path.')
  const backup = realpathSync(hook)
  const path = relative(root, backup)
  if (!isAbsolute(path) && !/^\.\.([\\/]|$)/.test(path))
    throw new Error('Keep the backup executable outside this checkout.')
  accessSync(backup, constants.X_OK)
  const health = new URL(env.CRM_UPDATE_ORIGIN || 'about:blank')
  if (
    health.protocol !== 'https:' ||
    health.username ||
    health.password ||
    health.search ||
    health.hash ||
    health.pathname !== '/'
  )
    throw new Error('Set CRM_UPDATE_ORIGIN to the exact HTTPS CRM origin.')
  health.pathname = '/api/health'
  if (target === 'cloudflare') {
    if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN)
      throw new Error('Cloudflare updates require a scoped API token and account ID.')
    accessSync(join(root, 'alchemy.run.ts'), constants.R_OK)
    accessSync(join(root, 'deploy.env'), constants.R_OK)
    if (env.CRM_UPDATE_STAGE !== 'prod')
      throw new Error('Confirm an existing Alchemy prod installation with CRM_UPDATE_STAGE=prod first.')
  } else if (env.CRM_UPDATE_SERVICE && !/^[a-zA-Z0-9][\w.-]*\.service$/.test(env.CRM_UPDATE_SERVICE)) {
    throw new Error('Use a systemd user service name ending in .service.')
  }
  return { backup, health }
}

async function confirmHealth(fetcher, url, wait) {
  for (let attempt = 0; attempt < 12; attempt++) {
    if (attempt) await wait(5000)
    try {
      const response = await fetcher(url, {
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      })
      if (response.ok && (await response.json()).ok === true) return
    } catch {
      /* A service may still be starting. */
    }
  }
  throw new Error('CRM health check failed. Verify deployment and data before retrying.')
}

function execute(file, args, { root, env, capture }) {
  const result = spawnSync(file, args, {
    cwd: root,
    env,
    timeout: capture ? 120000 : 1800000,
    stdio: capture ? ['ignore', 'pipe', 'ignore'] : ['ignore', 'inherit', 'inherit'],
    encoding: 'utf8',
    shell: false,
  })
  if (result.status !== 0)
    throw new Error(
      capture
        ? file + ' ' + args[0] + ' failed. Inspect your deployment and local history.'
        : 'Host command failed. Check the deployment log.',
    )
  return result.stdout?.trimEnd()
}

export async function run(
  argv,
  {
    root = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
    env = process.env,
    fetcher = fetch,
    command = execute,
    wait = sleep,
  } = {},
) {
  const [mode, target] = argv
  const apply = mode === 'apply' && ['cloudflare', 'vm'].includes(target) && argv.length === 2
  if (!apply && !(mode === 'check' && argv.length === 1))
    throw new Error('Usage: node scripts/release-update.mjs check | apply vm | apply cloudflare')
  root = realpathSync(root)
  const host = { ...env, CI: 'true', GIT_TERMINAL_PROMPT: '0' }
  const git = (...args) => command('git', args, { root, env: host, capture: true })
  const runHost = (file, ...args) => command(file, args, { root, env: host, capture: false })
  const lock = resolve(root, git('rev-parse', '--git-path', 'crm-update.lock'))
  if (existsSync(lock))
    throw new Error('Update active or interrupted. Review the crm-update.lock recovery instructions.')
  const current = git('rev-parse', 'HEAD')
  const tags = git('tag', '--points-at', 'HEAD')
    .split('\n')
    .filter((tag) => stable.test(tag))
  const installed =
    tags.sort(compare).at(-1) || 'v' + JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const release = await getRelease(fetcher, git)
  if (!release) return { status: 'No public stable release found', current, installed }
  const { tag, commit } = release
  const state = { current, installed, tag, commit }
  if (current === commit) return { status: 'Up to date', ...state }
  const newer = stable.test(installed) && compare(tag, installed) > 0
  const compatible = newer && tag.split('.')[0] === installed.split('.')[0]
  if (!apply) return { status: compatible ? 'Update available' : 'Manual review required', ...state }
  if (!compatible) throw new Error('Only newer releases in the installed major version are eligible.')
  const { backup, health } = validateHost(root, target, env)
  const compose = target === 'vm' && !env.CRM_UPDATE_SERVICE
  const config = target === 'cloudflare' ? 'alchemy.run.ts' : compose ? 'compose.yaml' : null
  function guardCheckout() {
    if (
      git('remote', 'get-url', 'origin') !== source ||
      git('branch', '--show-current') !== 'main' ||
      git('rev-parse', 'HEAD') !== current
    )
      throw new Error('Expected an unchanged official HTTPS checkout on main.')
    const changes = git('status', '--porcelain=v1', '--untracked-files=normal')
    if (changes && !(compose && changes === ' M ' + config))
      throw new Error('Local edits or untracked files detected. Review the release manually.')
  }
  guardCheckout()
  if (compose && !command('docker', ['compose', 'ps', '-q', 'workspace'], { root, env: host, capture: true }))
    throw new Error('No running workspace in this Compose project. Check COMPOSE_PROJECT_NAME.')
  if (target === 'vm' && env.CRM_UPDATE_SERVICE)
    runHost('systemctl', '--no-ask-password', 'is-active', '--quiet', env.CRM_UPDATE_SERVICE)
  writeFileSync(lock, JSON.stringify({ target, ...state, started: new Date().toISOString() }) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  let deploying = false
  try {
    const ref = 'refs/tags/' + tag
    git('fetch', '--no-tags', '--no-recurse-submodules', source, ref + ':' + ref)
    if (git('rev-parse', ref + '^{commit}') !== commit)
      throw new Error('The release tag changed. Inspect it manually.')
    if (git('merge-base', current, commit) !== current)
      throw new Error('History diverged. Merge your customizations manually.')
    if (config && git('diff', '--name-only', current, commit, '--', config, ...(compose ? [] : ['infra/'])))
      throw new Error('The release changed ' + config + '. Reconcile configuration manually.')
    runHost(backup, target, current, commit)
    guardCheckout()
    deploying = true
    git('merge', '--ff-only', '--no-overwrite-ignore', '--no-edit', commit)
    if (git('rev-parse', 'HEAD') !== commit) throw new Error('Unexpected checkout after update.')
    if (compose) {
      runHost('docker', 'compose', 'build', 'workspace')
      runHost('docker', 'compose', 'up', '--no-build', '-d', 'workspace')
    } else {
      runHost('npm', 'ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund')
      runHost('npm', 'run', 'check')
      if (target === 'cloudflare') runHost('npm', 'run', 'cf:deploy')
      else {
        runHost('npm', 'run', 'build')
        runHost('systemctl', '--no-ask-password', 'restart', env.CRM_UPDATE_SERVICE)
      }
    }
    await confirmHealth(fetcher, health, wait)
    deploying = false
    return { status: 'Updated', target, ...state }
  } finally {
    // A partial deployment must never be mistaken for a successful installation.
    if (!deploying) unlinkSync(lock)
    else console.error('Updates paused. See docs/updates.md and the recovery record at ' + lock)
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  run(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
}
