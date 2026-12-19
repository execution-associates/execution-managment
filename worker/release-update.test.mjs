import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { run } from '../scripts/release-update.mjs'

const official = 'https://github.com/execution-associates/execution-managment.git'
const old = '1'.repeat(40),
  next = '2'.repeat(40)
let tmp, root, env, git, host, options, release
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'em-release-'))
  root = join(tmp, 'crm')
  mkdirSync(root)
  writeFileSync(join(root, 'package.json'), '{"version":"0.1.0"}')
  writeFileSync(join(root, 'alchemy.run.ts'), '')
  writeFileSync(join(root, 'deploy.env'), 'PUBLIC_URL=https://crm.example.org')
  env = {
    CRM_UPDATE_BACKUP: process.execPath,
    CRM_UPDATE_ORIGIN: 'https://crm.example.org',
    CLOUDFLARE_ACCOUNT_ID: 'test',
    CRM_UPDATE_STAGE: 'prod',
    CLOUDFLARE_API_TOKEN: 'test',
  }
  release = { tag_name: 'v0.10.0', draft: false, prerelease: false }
  git = {
    head: old,
    status: '',
    remote: official,
    branch: 'main',
    diff: '',
    'merge-base': old,
    tag: 'v0.9.0',
  }
  host = vi.fn()
  options = {
    root,
    env,
    fetcher: vi.fn(async (url) =>
      String(url).includes('/releases/') ? Response.json(release) : Response.json({ ok: true }),
    ),
    wait: async () => {},
    command: vi.fn((file, args) => {
      if (file === 'docker' && args[1] === 'ps') return git.missingProject ? '' : 'existing-container'
      if (file !== 'git') return host(file, ...args)
      const [name, arg] = args
      if (name === 'rev-parse')
        return arg === '--git-path' ? 'crm-update.lock' : arg === 'HEAD' ? git.head : git.resolved || next
      if (name === 'ls-remote')
        return (
          old + '\trefs/tags/' + release.tag_name + '\n' + next + '\trefs/tags/' + release.tag_name + '^{}'
        )
      if (name === 'merge') git.head = next
      return git[name] || ''
    }),
  }
})
afterEach(() => {
  if (tmp && tmp.startsWith(join(tmpdir(), 'em-release-'))) rmSync(tmp, { recursive: true, force: true })
})

it('checks the latest stable tag including annotated tags without changing the installation', async () => {
  expect(await run(['check'], options)).toMatchObject({
    current: old,
    commit: next,
    status: 'Update available',
  })
  expect(options.command.mock.calls.map(([, args]) => args[0])).toEqual([
    'rev-parse',
    'rev-parse',
    'tag',
    'ls-remote',
  ])
  expect(host).not.toHaveBeenCalled()
  options.fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }))
  expect((await run(['check'], options)).status).toContain('No public stable')
  git.head = next
  expect((await run(['apply', 'vm'], options)).status).toBe('Up to date')
})

it.each([
  { prerelease: true },
  { draft: true },
  { tag_name: 'v0.10.0-beta' },
  { tag_name: '--help' },
  { tag_name: 'v0.8.0' },
  { tag_name: 'v1.0.0' },
])('refuses ineligible release %o', async (patch) => {
  Object.assign(release, patch)
  await expect(run(['apply', 'vm'], options)).rejects.toThrow()
  expect(host).not.toHaveBeenCalled()
})

it.each([
  { remote: 'file:///fork' },
  { status: ' M scripts/extra.mjs' },
  { branch: 'fork' },
  { 'merge-base': next },
  { resolved: old },
  { status: ' M alchemy.run.ts' },
])('preserves local work and rejects moved tags %o', async (patch) => {
  Object.assign(git, patch)
  await expect(run(['apply', 'vm'], options)).rejects.toThrow()
  expect(git.head).toBe(old)
  expect(host).not.toHaveBeenCalled()
})

it('requires an external backup, verified host setup and successful backup before advancing', async () => {
  env.CRM_UPDATE_BACKUP = join(root, 'package.json')
  await expect(run(['apply', 'vm'], options)).rejects.toThrow(/outside/)
  env.CRM_UPDATE_BACKUP = process.execPath
  env.CRM_UPDATE_ORIGIN = 'http://example.com'
  await expect(run(['apply', 'vm'], options)).rejects.toThrow(/HTTPS/)
  env.CRM_UPDATE_ORIGIN = 'https://example.com'
  delete env.CLOUDFLARE_API_TOKEN
  await expect(run(['apply', 'cloudflare'], options)).rejects.toThrow(/token/)
  host.mockImplementationOnce(() => {
    throw new Error('backup failed')
  })
  await expect(run(['apply', 'vm'], options)).rejects.toThrow(/backup failed/)
  expect(git.head).toBe(old)
  expect(existsSync(join(root, 'crm-update.lock'))).toBe(false)
})

it('keeps Cloudflare bindings local and refuses updates changing the template', async () => {
  delete env.CRM_UPDATE_STAGE
  await expect(run(['apply', 'cloudflare'], options)).rejects.toThrow(/existing Alchemy/)
  env.CRM_UPDATE_STAGE = 'prod'
  git.diff = 'alchemy.run.ts'
  await expect(run(['apply', 'cloudflare'], options)).rejects.toThrow(/configuration/)
  git.diff = ''
  expect((await run(['apply', 'cloudflare'], options)).status).toBe('Updated')
  expect(host.mock.calls[0].slice(1)).toEqual(['cloudflare', old, next])
  expect(host).toHaveBeenLastCalledWith('npm', 'run', 'cf:deploy')
  expect(String(options.fetcher.mock.lastCall[0])).toBe('https://crm.example.org/api/health')
})

it('will not create a second Compose project by accident', async () => {
  git.missingProject = true
  await expect(run(['apply', 'vm'], options)).rejects.toThrow(/COMPOSE_PROJECT_NAME/)
  expect(host).not.toHaveBeenCalled()
})

it('can restart a native systemd service', async () => {
  env.CRM_UPDATE_SERVICE = 'crm.service'
  await run(['apply', 'vm'], options)
  expect(host).toHaveBeenLastCalledWith('systemctl', '--no-ask-password', 'restart', 'crm.service')
})

it('pauses all further updates after a failed health check', async () => {
  options.fetcher
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValue(Response.json({ ok: false }))
  await expect(run(['apply', 'vm'], options)).rejects.toThrow(/health/)
  expect(JSON.parse(readFileSync(join(root, 'crm-update.lock'), 'utf8'))).toMatchObject({
    target: 'vm',
    current: old,
    commit: next,
  })
  await expect(run(['apply', 'vm'], options)).rejects.toThrow(/interrupted/)
  expect(host).toHaveBeenCalledTimes(3)
})

it('fast forwards a real local fixture, preserving ignored files, without contacting a provider', async () => {
  const upstream = join(tmp, 'upstream')
  const invoke = (cwd, ...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'tag.gpgSign=false',
        ...args,
      ],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trimEnd()
  invoke(root, 'init', '--initial-branch=main')
  invoke(root, 'remote', 'add', 'origin', official)
  writeFileSync(join(root, '.gitignore'), '.env\n')
  writeFileSync(join(root, '.env'), 'local')
  invoke(root, 'add', '.')
  invoke(root, 'commit', '-m', 'old')
  invoke(root, 'clone', '--local', root, upstream)
  writeFileSync(join(upstream, 'package.json'), '{"version":"0.10.0"}')
  invoke(upstream, 'commit', '-am', 'new')
  invoke(upstream, 'tag', '-a', 'v0.10.0', '-m', 'release')
  options.command = (file, args) =>
    file === 'docker' && args[1] === 'ps'
      ? 'existing-container'
      : file === 'git'
        ? invoke(root, ...args.map((item) => (item === official ? upstream : item)))
        : host(file, ...args)
  expect((await run(['apply', 'vm'], options)).status).toBe('Updated')
  expect(invoke(root, 'rev-parse', 'HEAD')).toBe(invoke(upstream, 'rev-parse', 'HEAD'))
  expect(readFileSync(join(root, '.env'), 'utf8')).toBe('local')
  expect(host).toHaveBeenLastCalledWith('docker', 'compose', 'up', '--no-build', '-d', 'workspace')
}, 20000)
