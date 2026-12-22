import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { exportSite, handoffUrl, inspect, run, verify } from '../scripts/site-bridge.mjs'

let directory, source, out
const handoff = 'https://crm.example.com/site#contact'

function put(path, text) {
  mkdirSync(dirname(join(source, path)), { recursive: true })
  writeFileSync(join(source, path), text)
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'em-bridge-'))
  source = join(directory, 'old-site')
  out = join(directory, 'new-site')
  put(
    'index.html',
    `<!doctype html><title>Acme  Roofing</title>
<link rel="stylesheet" href="css/site.css"><script src="https://cdn.example.net/lib.js"></script>
<!-- <a data-crm-cta href="/ignored">comment</a> -->
<a class="button" data-crm-cta href="contact.php" download>Get a quote</a>
<a href="/book">Book</a> <a href="about.html">About</a> <a href="missing.html">Gone</a>
<script>var html = '<a data-crm-cta href="x">not markup</a>'; fetch('/api/track')</script>
<form class="lead" id="quote" data-crm-form data-crm-label="Request a quote" action="contact.php" method="post">
  <input name="email"><textarea name="message"></textarea><a data-crm-cta href="#">inner</a>
</form>
<form action="https://forms.example.org/f/1" method="post"><input name="q"></form>
<iframe src="https://crm.example.com/site"></iframe>`,
  )
  put('about.html', '<title>About</title><a href="/">Home</a><img src="img/logo.png">')
  put('css/site.css', 'body{background:url("https://fonts.example.net/a.woff2")}')
  put('img/logo.png', 'png')
  put('contact.php', '<?php mail($to); ?>')
  put('.env', 'TOKEN=1')
  put('.htaccess', 'Redirect /old /new')
  put('backup.sql', 'select 1')
  put('js/keys.js', `var key = "${'sk_' + 'live_'}${'a'.repeat(24)}"`)
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('normalizes and restricts the CRM handoff address', () => {
  expect(handoffUrl('https://crm.example.com/site/')).toBe(handoff)
  expect(handoffUrl('https://example.com/landing/spring-sale')).toBe(
    'https://example.com/landing/spring-sale#contact',
  )
  expect(handoffUrl('https://example.com')).toBe('https://example.com/#contact')
  for (const bad of [
    'http://crm.example.com/site',
    'https://user:pw@crm.example.com/site',
    'https://crm.example.com/api/site',
    'https://crm.example.com/site?x=1',
    'javascript:alert(1)',
    'https://crm.example.com/site#other',
  ])
    expect(() => handoffUrl(bad)).toThrow()
})

it('inspects a site without writing and reports forms, dependencies and exclusions', () => {
  const report = inspect(source, { handoff })
  expect(report.summary).toMatchObject({
    pages: 2,
    forms: 2,
    handoffLinks: 1,
    handoffForms: 1,
    formsNeedingBackend: 1,
  })
  expect(report.pages[1]).toMatchObject({ file: 'index.html', url: '/', title: 'Acme Roofing' })
  expect(report.pages[0]).toMatchObject({ url: '/about', legacyUrl: '/about.html' })
  expect(report.forms[0]).toMatchObject({
    marked: true,
    handoff: true,
    backend: 'server-code',
    fields: ['email', 'message'],
  })
  expect(report.forms[1].backend).toBe('external:forms.example.org')
  expect(report.external.map((entry) => entry.host)).toEqual([
    'cdn.example.net',
    'crm.example.com',
    'fonts.example.net',
    'forms.example.org',
  ])
  expect(Object.fromEntries(report.skipped.map((item) => [item.path, item.reason]))).toEqual({
    '.env': 'hidden',
    '.htaccess': 'server-config',
    'backup.sql': 'sensitive-name',
    'contact.php': 'server-code',
    'js/keys.js': 'possible-secret:stripe-secret-key',
  })
  expect(report.dynamic.map((item) => item.kind).sort()).toEqual([
    'client-requests',
    'server-code',
    'server-config',
  ])
  expect(report.missingLocal).toEqual([
    { file: 'index.html', reference: '/book', reason: 'not-found' },
    { file: 'index.html', reference: 'missing.html', reason: 'not-found' },
  ])
  expect(report.warnings.map((warning) => warning.code).sort()).toEqual([
    'crm-frame-blocked',
    'form-needs-backend',
    'inline-script',
  ])
  expect(JSON.stringify(report)).not.toContain('sk_' + 'live_')
  expect(existsSync(out)).toBe(false)
})

it('exports a separate project with explicit top-level CRM navigation', () => {
  const result = exportSite(source, { out, handoff, ctaHrefs: ['/book'], linkClass: 'button primary' })
  const html = readFileSync(join(out, 'public/index.html'), 'utf8')
  expect(html).toContain(
    `<a href="${handoff}" class="button" target="_top" rel="noopener" data-crm-handoff="link">Get a quote</a>`,
  )
  expect(html).toContain(`<a href="${handoff}" target="_top" rel="noopener" data-crm-handoff="link">Book</a>`)
  expect(html).toContain(
    `<div class="lead" id="quote" data-crm-handoff="form"><a href="${handoff}" target="_top" rel="noopener" class="button primary" data-crm-handoff="link">Request a quote</a></div>`,
  )
  expect(html).not.toContain('name="email"')
  expect(html).toContain('<!-- <a data-crm-cta href="/ignored">comment</a> -->')
  expect(html).toContain(`'<a data-crm-cta href="x">not markup</a>'`)
  expect(html).toContain('action="https://forms.example.org/f/1"')
  expect(result.handoff).toMatchObject({ links: 2, forms: 1, files: ['index.html'] })
  for (const path of [
    'public/about.html',
    'public/css/site.css',
    'public/img/logo.png',
    'wrangler.jsonc',
    'Caddyfile.example',
    '.gitignore',
    'README.md',
    'site-bridge-report.json',
  ])
    expect(existsSync(join(out, path)), path).toBe(true)
  for (const path of ['contact.php', '.env', '.htaccess', 'backup.sql', 'js/keys.js'])
    expect(existsSync(join(out, 'public', path)), path).toBe(false)
  expect(JSON.parse(readFileSync(join(out, 'wrangler.jsonc'), 'utf8'))).toMatchObject({
    name: 'new-site',
    assets: { directory: './public', not_found_handling: 'none' },
  })
  const saved = readFileSync(join(out, 'site-bridge-report.json'), 'utf8')
  expect(saved).not.toContain(directory)
  expect(JSON.parse(saved).source).toBe('old-site')
  expect(readFileSync(join(source, 'index.html'), 'utf8')).toContain('data-crm-cta')

  // The CRM frame in the source survives the copy, so verification must reject it.
  const checked = verify(out)
  expect(Object.fromEntries(checked.checks.map((check) => [check.name, check.ok]))).toEqual({
    'home-page': true,
    'only-publishable-files': true,
    'handoff-links': true,
    'no-crm-frames': false,
    'page-count': true,
  })
  writeFileSync(
    join(out, 'public/index.html'),
    html.replace(/<iframe[^>]*><\/iframe>/, '').replace(handoff, 'https://elsewhere.example/site#contact'),
  )
  expect(verify(out).checks.find((check) => check.name === 'handoff-links').ok).toBe(false)
  writeFileSync(join(out, 'public/index.html'), html.replace(/<iframe[^>]*><\/iframe>/, ''))
  expect(verify(out).ok).toBe(true)
})

it('leaves markup untouched without a handoff address', () => {
  const result = exportSite(source, { out })
  expect(readFileSync(join(out, 'public/index.html'), 'utf8')).toBe(
    readFileSync(join(source, 'index.html'), 'utf8'),
  )
  expect(result.handoff).toBeNull()
  expect(result.warnings.map((warning) => warning.code)).toContain('marker-without-handoff')
  expect(() => inspect(source, { ctaHrefs: ['/book'] })).toThrow(/need --handoff/)
})

it('refuses unsafe or occupied output folders and never overwrites', () => {
  expect(() => exportSite(source, { out: join(source, 'dist') })).toThrow(/outside the source/)
  expect(() => exportSite(source, { out: directory })).toThrow(/outside the source/)
  expect(() => exportSite(source, { out: join(import.meta.dirname, 'bridge-output') })).toThrow(
    /outside the CRM checkout/,
  )
  mkdirSync(out)
  writeFileSync(join(out, 'keep.txt'), 'mine')
  expect(() => exportSite(source, { out })).toThrow(/already has files/)
  expect(readFileSync(join(out, 'keep.txt'), 'utf8')).toBe('mine')
  expect(existsSync(join(out, 'public'))).toBe(false)
})

it('does not follow links out of the source', () => {
  const outside = join(directory, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'private.html'), '<title>Private</title>')
  try {
    symlinkSync(outside, join(source, 'linked'), 'junction')
  } catch {
    return
  }
  const result = exportSite(source, { out })
  expect(result.skipped).toContainEqual({ path: 'linked', reason: 'symlink' })
  expect(existsSync(join(out, 'public/linked'))).toBe(false)
})

it('returns a machine-readable result and exit codes from the command line', () => {
  const lines = []
  expect(run(['inspect', source, '--json'], (text) => lines.push(text))).toBe(0)
  expect(JSON.parse(lines.pop())).toMatchObject({
    tool: 'site-bridge',
    version: 1,
    ok: true,
    command: 'inspect',
  })
  expect(run(['export', source, '--json'], (text) => lines.push(text))).toBe(2)
  expect(JSON.parse(lines.pop())).toMatchObject({ ok: false, error: { code: 'usage' } })
  expect(run(['inspect', join(directory, 'absent'), '--json'], (text) => lines.push(text))).toBe(1)
  expect(JSON.parse(lines.pop()).error.code).toBe('source-missing')
  expect(run(['inspect', source, '--fetch'], (text) => lines.push(text))).toBe(2)
})
