import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { execute, probeForm } from '../scripts/site-links.mjs'
import { exportSite, verify, REPORT_FILE } from '../scripts/site-bridge.mjs'
import { defaultWebsite, renderWebsite } from '../src/website-template'

const old = 'https://crm.example.org/site#contact',
  target = 'https://crm.example.org/landing/intro'
const opts = ['--from', old, '--to', target]
let dir, source, stage
const probe = vi.fn(() => {
  throw Error('Network is disabled')
})
const run = (...args) => execute(args, probe)
const read = (root, path) => readFileSync(join(root, path), 'utf8')
const write = (root, path, text) => writeFileSync(join(root, path), text)
const token = Date.now() + '.' + crypto.randomUUID() + '.' + 'a'.repeat(64)
function page(canonical, bookings = true) {
  const path = new URL(canonical).pathname
  return renderWebsite(
    { ...defaultWebsite('Studio', 'staff'), bookings },
    { canonical, submitPath: path === '/' ? '/site/submit' : path + '/submit', token },
  )
}
function response(html) {
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}
beforeEach(() => {
  probe.mockClear()
  dir = mkdtempSync(join(tmpdir(), 'site-links-test-'))
  source = join(dir, 'export')
  stage = join(dir, 'candidate')
  const original = join(dir, 'original')
  mkdirSync(join(original, 'sub'), { recursive: true })
  const ignored = '<a href="' + old + '" target="_top" rel="noopener" data-crm-handoff="link">sample</a>'
  write(
    original,
    'index.html',
    '<!doctype html><title>Company</title><a data-crm-cta class="go">Call us</a><a href="' +
      old +
      '">Unmarked</a><!-- ' +
      ignored +
      " --><script>const html='" +
      ignored +
      '\'</script><a href="/sub/">Next</a>',
  )
  write(original, 'sub/index.html', '<form data-crm-form class="booking"><input name="email"></form>')
  write(original, 'sub/logo.png', Buffer.from([12, 59, 178, 0]))
  exportSite(original, { handoff: old, out: source })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('previews only marked links, keeps the export intact and validates the exact candidate offline', async () => {
  const html = read(source, 'public/index.html'),
    manifest = read(source, REPORT_FILE)
  const preview = await run('preview', source, ...opts)
  expect(preview).toMatchObject({
    links: 2,
    files: [
      { file: 'index.html', links: 1 },
      { file: 'sub/index.html', links: 1 },
    ],
    unmarked: [{ file: 'index.html', links: 1 }],
    to: target + '#contact',
  })
  expect(preview.plan).toMatch(/^[0-9a-f]{64}$/)
  expect(existsSync(stage)).toBe(false)
  await run('stage', source, ...opts, '--out', stage, '--plan', preview.plan)
  expect(readdirSync(stage).sort()).toEqual(['public', REPORT_FILE])
  expect(read(source, 'public/index.html')).toBe(html)
  expect(read(source, REPORT_FILE)).toBe(manifest)
  expect(read(stage, 'public/index.html')).toBe(html.replace(old, target + '#contact'))
  expect(read(stage, 'public/sub/index.html')).toContain('href="' + target + '#contact"')
  expect(readFileSync(join(stage, 'public/sub/logo.png'))).toEqual(Buffer.from([12, 59, 178, 0]))
  expect(verify(stage).ok).toBe(true)
  expect(await run('verify', stage, '--to', target, '--plan', preview.plan)).toMatchObject({
    ok: true,
    plan: preview.plan,
    links: 2,
  })
  expect(probe).not.toHaveBeenCalled()
})

it('refuses drift in sources, destinations, staging plans and even unrelated assets', async () => {
  const { plan } = await run('preview', source, ...opts)
  const create = (out = stage) => run('stage', source, ...opts, '--plan', plan, '--out', out)
  await expect(
    run('stage', source, '--from', old, '--to', 'https://new.example.org', '--plan', plan, '--out', stage),
  ).rejects.toThrow(/changed after preview/)
  expect(existsSync(stage)).toBe(false)
  await create()
  write(source, 'public/sub/logo.png', 'Δ')
  await expect(create(join(dir, 'another'))).rejects.toThrow(/changed after preview/)
  expect(existsSync(join(dir, 'another'))).toBe(false)
  write(stage, 'public/sub/logo.png', 'a')
  await expect(run('verify', stage, '--to', target, '--plan', plan, '--probe')).rejects.toThrow(
    /changed after preview/,
  )
  expect(probe).not.toHaveBeenCalled()
})
it('supports the CLI entrypoint with machine-readable errors and no echo of invalid credentials', () => {
  const cli = (...args) =>
    spawnSync(process.execPath, ['scripts/site-links.mjs', ...args], { encoding: 'utf8', windowsHide: true })
  const result = cli('preview', source, ...opts)
  expect(result.status).toBe(0)
  const { plan } = JSON.parse(result.stdout)
  expect(cli('stage', source, ...opts, '--out', stage, '--plan', plan).status).toBe(0)
  expect(cli('verify', stage, '--to', target, '--plan', plan).status).toBe(0)
  const rejected = cli(
    'preview',
    source,
    '--from',
    old,
    '--to',
    'https://user:private-value@crm.example.org/site',
  )
  expect(rejected.status).toBe(2)
  expect(JSON.parse(rejected.stderr).ok).toBe(false)
  expect(rejected.stderr).not.toContain('private-value')
}, 20000)
it('requires explicit options, matching current destination, and a new directory outside the export', async () => {
  const { plan } = await run('preview', source, ...opts)
  for (const flags of [
    ['preview', source, '--to', target],
    ['preview', source, '--from', old, '--to', old],
    ['preview', source, ...opts, '--probe'],
    ['preview', source, ...opts, '--from', old],
    ['preview', source, '--from', 'https://other.example.org', '--to', target],
    ['preview', source, '--from', old, '--to', 'https://u:p@crm.example.org/site'],
    ['stage', source, ...opts, '--out', stage],
    ['stage', source, ...opts, '--plan', plan, '--out', join(source, 'new')],
    ['stage', source, ...opts, '--plan', plan, '--out', join(process.cwd(), 'unexpected-export')],
    ['verify', source, '--to', old, '--plan', plan, '--bookings'],
  ])
    await expect(run(...flags)).rejects.toThrow()
  mkdirSync(stage)
  await expect(run('stage', source, ...opts, '--out', stage, '--plan', plan)).rejects.toThrow(
    /already exists/,
  )
  expect(readdirSync(stage)).toEqual([])
  expect(probe).not.toHaveBeenCalled()
})
it('rejects moved links, unsafe targets and missing files', async () => {
  const html = read(source, 'public/index.html')
  const attempt = () => run('preview', source, ...opts)
  write(source, 'public/index.html', html.replace('target="_top"', 'target="_blank"'))
  await expect(attempt()).rejects.toThrow(/link was edited/)
  write(source, 'public/index.html', html.replace(old, 'https://other.example.org/site'))
  await expect(attempt()).rejects.toThrow(/handoff-links/)
  write(source, 'public/index.html', html + '<img src="/missing.jpg">')
  await expect(attempt()).rejects.toThrow(/missing local/)
})
it('refuses links to files outside the source', async () => {
  symlinkSync(join(dir, 'original'), join(source, 'public/junction'), 'junction')
  await expect(run('preview', source, ...opts)).rejects.toThrow(/publishable-files/)
})
it('probes only the exact CRM page with one GET and returns no signed form token', async () => {
  const { plan } = await run('preview', source, ...opts)
  await run('stage', source, ...opts, '--out', stage, '--plan', plan)
  const request = vi.fn(async () => response(page(target)))
  const result = await execute(
    ['verify', stage, '--to', target, '--plan', plan, '--probe', '--bookings'],
    request,
  )
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith(
    target,
    expect.objectContaining({ method: 'GET', redirect: 'manual', credentials: 'omit' }),
  )
  expect(result.probe).toEqual({
    page: target,
    action: '/landing/intro/submit',
    bookings: true,
    submitted: false,
  })
  expect(JSON.stringify(result)).not.toContain(token)
})
it.each(['https://example.org/', 'https://crm.example.org/site'])(
  'checks the main form route at %s',
  async (url) => {
    const request = async () => response(page(url, false))
    expect(await probeForm(url, false, request)).toMatchObject({ action: '/site/submit', bookings: false })
    await expect(probeForm(url, true, request)).rejects.toThrow(/Booking/)
  },
)
it('refuses redirects, wrong routes, incomplete forms, stale tokens and oversized responses', async () => {
  const html = page(target)
  const oldToken = token.replace(/^\d{13}/, '1000000000000')
  for (const body of [
    html.replace('/landing/intro/submit', '/site/submit'),
    html.replace('name="email"', 'name="mail"'),
    html.replace(token, oldToken),
    html.replace('name="time"', 'name="hours"'),
    html.replace('name="name"', 'disabled name="name"'),
    html + '<script>void 0</script>',
    html + '<base href="https://elsewhere.example.org">',
    html + 'a'.repeat(1024 * 1024),
    '<!-- ' + html + ' -->',
  ])
    await expect(probeForm(target, false, async () => response(body))).rejects.toThrow()
  const redirect = vi.fn(async () => Response.redirect(target))
  await expect(probeForm(target, false, redirect)).rejects.toThrow(/redirect/)
  expect(redirect).toHaveBeenCalledTimes(1)
  for (const blocked of ['https://localhost/site', 'http://127.0.0.1/site', 'https://192.168.0.1/site'])
    await expect(probeForm(blocked, false, probe)).rejects.toThrow()
  expect(probe).not.toHaveBeenCalled()
})
