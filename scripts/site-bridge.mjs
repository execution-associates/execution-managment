#!/usr/bin/env node
// Offline migration toolkit for an existing static website. It reads a local
// folder, reports what the site depends on, and writes a separate portable
// static project whose marked calls to action navigate to the CRM contact form.
// It never opens a network connection and never executes anything it reads.
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPORT_VERSION = 1
export const REPORT_FILE = 'site-bridge-report.json'
const COMPATIBILITY_DATE = '2026-12-01'
const MAX_FILES = 20000
const MAX_BYTES = 2 * 1024 ** 3
const MAX_SCAN_BYTES = 5 * 1024 ** 2
const MAX_DEPTH = 40
const MAX_LIST = 200

const HTML = new Set(['html', 'htm'])
const SCRIPT = new Set(['js', 'mjs', 'cjs'])
const TEXT = new Set([
  ...HTML,
  ...SCRIPT,
  'css',
  'json',
  'txt',
  'xml',
  'svg',
  'map',
  'webmanifest',
  'csv',
  'md',
])
const SERVER_CODE = new Set([
  'php',
  'phtml',
  'php5',
  'asp',
  'aspx',
  'ashx',
  'jsp',
  'cgi',
  'pl',
  'py',
  'rb',
  'sh',
  'bat',
  'cmd',
  'ps1',
  'exe',
  'dll',
])
const SENSITIVE_EXTENSION = new Set([
  'pem',
  'key',
  'p12',
  'pfx',
  'jks',
  'keystore',
  'kdbx',
  'sql',
  'sqlite',
  'sqlite3',
  'db',
  'bak',
  'old',
  'log',
  'env',
])
const SENSITIVE_NAME =
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials\.json|secrets?\.(?:json|ya?ml|toml)|wp-config.*)$/i
const SERVER_CONFIG = /^(?:\.htaccess|\.htpasswd|web\.config|nginx\.conf|wrangler\.(?:toml|jsonc?))$/i
const UNSAFE_NAME = /[<>:"|?*\\\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const SECRETS = [
  ['private-key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['stripe-secret-key', /\b(?:sk|rk)_live_[0-9a-zA-Z]{16,}/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
]
const CLIENT_REQUEST =
  /\bfetch\s*\(|XMLHttpRequest|\.sendBeacon\s*\(|new\s+WebSocket\s*\(|\$\.(?:ajax|post|get)\s*\(/
const CMS_API = /admin-ajax\.php|\/wp-json\b|\/xmlrpc\.php/
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title'])
const TAG = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g
const ATTRIBUTE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

export class BridgeError extends Error {
  constructor(code, message, exit = 1) {
    super(message)
    this.code = code
    this.exit = exit
  }
}
const usage = (message) => new BridgeError('usage', message, 2)
const extension = (name) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '')
const inside = (parent, child) => {
  const path = relative(parent, child)
  return !path || (!path.startsWith('..') && !isAbsolute(path))
}
const escapeHtml = (value) =>
  value
    .replace(/&(?![a-zA-Z#][\w]*;)/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
const pushCapped = (list, item) => list.length < MAX_LIST && list.push(item)

/** Normalizes a CRM contact address. Only the CRM public site and landing pages accept inquiries. */
export function handoffUrl(value) {
  let url
  try {
    url = new URL(String(value))
  } catch {
    throw usage('--handoff needs a full address such as https://crm.example.com/site')
  }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw usage('--handoff must use https')
  if (url.username || url.password || url.search)
    throw usage('--handoff cannot carry credentials or a query string')
  if (url.hash && url.hash !== '#contact') throw usage('--handoff may only end in #contact')
  const path = url.pathname.replace(/\/$/, '')
  if (path && path !== '/site' && !/^\/landing\/[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(path))
    throw usage(
      '--handoff must be https://<crm host>/site, https://<host>/landing/<slug> or the dedicated website origin',
    )
  return `${url.origin}${path || '/'}#contact`
}

function skipReason(name, directory) {
  if (UNSAFE_NAME.test(name)) return 'unsafe-name'
  if (SERVER_CONFIG.test(name)) return 'server-config'
  if (name.startsWith('.') && name !== '.well-known') return 'hidden'
  if (directory) return name === 'node_modules' ? 'dependencies' : ''
  if (SENSITIVE_NAME.test(name) || SENSITIVE_EXTENSION.has(extension(name))) return 'sensitive-name'
  if (SERVER_CODE.has(extension(name))) return 'server-code'
  return ''
}

/** Lists regular files beneath root without following links. Paths use forward slashes. */
function walk(root) {
  const files = []
  const skipped = []
  const pending = ['']
  let bytes = 0
  while (pending.length) {
    const directory = pending.pop()
    for (const name of readdirSync(join(root, directory))) {
      const path = directory ? `${directory}/${name}` : name
      const stat = lstatSync(join(root, path))
      if (stat.isSymbolicLink()) skipped.push({ path, reason: 'symlink' })
      else if (stat.isDirectory()) {
        const reason = skipReason(name, true) || (path.split('/').length > MAX_DEPTH ? 'too-deep' : '')
        if (reason) skipped.push({ path: `${path}/`, reason })
        else pending.push(path)
      } else if (!stat.isFile()) skipped.push({ path, reason: 'not-regular-file' })
      else {
        const reason = skipReason(name, false)
        if (reason) skipped.push({ path, reason })
        else {
          files.push({ path, bytes: stat.size })
          bytes += stat.size
          if (files.length > MAX_FILES)
            throw new BridgeError(
              'too-many-files',
              `The source has more than ${MAX_FILES} files. Point the tool at the built site folder.`,
            )
          if (bytes > MAX_BYTES)
            throw new BridgeError(
              'too-large',
              'The source is larger than 2 GB. Move large media to object storage first.',
            )
        }
      }
    }
  }
  const order = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { files: files.sort(order), skipped: skipped.sort(order), bytes }
}

function attributes(raw) {
  const list = []
  for (const match of raw.matchAll(ATTRIBUTE))
    list.push({ name: match[1].toLowerCase(), value: match[2] ?? match[3] ?? match[4] ?? null })
  return list
}
const attribute = (list, name) =>
  list
    .find((item) => item.name === name)
    ?.value?.trim()
    .replace(/&amp;/g, '&') ?? null
const has = (list, name) => list.some((item) => item.name === name)
const serialize = (tag, list) =>
  `<${tag}${list.map(({ name, value }) => (value === null ? ` ${name}` : ` ${name}="${value.replace(/"/g, '&quot;')}"`)).join('')}>`

function externalHost(reference) {
  if (!/^(?:https?:|wss?:)?\/\//i.test(reference)) return ''
  try {
    return new URL(reference.startsWith('//') ? `https:${reference}` : reference).host.toLowerCase()
  } catch {
    return 'invalid-address'
  }
}

function cssReferences(text) {
  const found = []
  for (const match of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/g))
    found.push((match[2] || match[4]).trim())
  return found
}

/** Reads one HTML document as text and records forms, references and the planned handoff edits. */
function analyzeHtml(text, file, options) {
  const result = {
    title: '',
    forms: [],
    references: [],
    edits: [],
    handoffLinks: [],
    iframes: [],
    inlineScripts: [],
    warnings: [],
  }
  const reference = (kind, value) => value && result.references.push({ kind, value })
  let form = null
  let handoffForm = null
  TAG.lastIndex = 0
  for (let match; (match = TAG.exec(text));) {
    if (!match[2]) continue
    const tag = match[2].toLowerCase()
    const start = match.index
    const end = TAG.lastIndex
    if (match[1]) {
      if (tag !== 'form') continue
      if (handoffForm) {
        result.edits.push({ start: handoffForm.start, end, text: handoffForm.replacement, kind: 'form' })
        handoffForm = null
      }
      form = null
      continue
    }
    const list = attributes(match[3])
    if (RAW_TEXT.has(tag)) {
      const close = text.slice(end).search(new RegExp(`</${tag}\\b`, 'i'))
      const inner = close < 0 ? text.slice(end) : text.slice(end, end + close)
      TAG.lastIndex = close < 0 ? text.length : end + close
      if (tag === 'title' && !result.title) result.title = inner.replace(/\s+/g, ' ').trim().slice(0, 200)
      if (tag === 'style') for (const value of cssReferences(inner)) reference('style', value)
      if (tag === 'script') {
        if (attribute(list, 'src')) reference('script', attribute(list, 'src'))
        else if (inner.trim() && !/json|template/i.test(attribute(list, 'type') || ''))
          result.inlineScripts.push(inner)
      }
      if (tag === 'textarea' && form && attribute(list, 'name')) form.fields.push(attribute(list, 'name'))
      continue
    }
    const style = attribute(list, 'style')
    if (style) for (const value of cssReferences(style)) reference('style', value)
    if (tag === 'form') {
      const action = attribute(list, 'action') || ''
      const marked = has(list, 'data-crm-form')
      form = {
        file,
        action,
        method: (attribute(list, 'method') || 'get').toLowerCase(),
        fields: [],
        marked,
        ...(!action || has(list, 'novalidate') || list.some((attr) => attr.name.startsWith('data-'))
          ? { scripted: true }
          : {}),
        handoff: false,
      }
      result.forms.push(form)
      if (options.handoff && !handoffForm && (marked || options.formActions.includes(action))) {
        form.handoff = true
        const keep = list.filter((item) => ['class', 'id'].includes(item.name) && item.value !== null)
        const label = escapeHtml(attribute(list, 'data-crm-label') || options.label)
        const link = [
          { name: 'href', value: options.handoff },
          { name: 'target', value: '_top' },
          { name: 'rel', value: 'noopener' },
          ...(options.linkClass ? [{ name: 'class', value: options.linkClass }] : []),
          { name: 'data-crm-handoff', value: 'link' },
        ]
        handoffForm = {
          start,
          replacement: `${serialize('div', [...keep, { name: 'data-crm-handoff', value: 'form' }])}${serialize('a', link)}${label}</a></div>`,
        }
      }
    } else if (['input', 'select', 'button'].includes(tag)) {
      if (form && attribute(list, 'name') && form.fields.length < 50)
        form.fields.push(attribute(list, 'name'))
    } else if (tag === 'a') {
      const href = attribute(list, 'href')
      if (has(list, 'data-crm-handoff')) result.handoffLinks.push(href || '')
      else if (
        options.handoff &&
        !handoffForm &&
        (has(list, 'data-crm-cta') || (href !== null && options.ctaHrefs.includes(href)))
      ) {
        const kept = list.filter(
          (item) => !['href', 'target', 'rel', 'download', 'data-crm-cta'].includes(item.name),
        )
        const link = [
          { name: 'href', value: options.handoff },
          ...kept,
          { name: 'target', value: '_top' },
          { name: 'rel', value: 'noopener' },
          { name: 'data-crm-handoff', value: 'link' },
        ]
        result.edits.push({ start, end, text: serialize('a', link), kind: 'link' })
      } else if (href) reference('link', href)
    } else if (tag === 'iframe' || tag === 'frame') {
      result.iframes.push(attribute(list, 'src') || '')
      reference('frame', attribute(list, 'src'))
    } else if (tag === 'link') {
      const rel = (attribute(list, 'rel') || '').toLowerCase()
      reference(
        rel.includes('stylesheet')
          ? 'style'
          : rel.includes('icon')
            ? 'image'
            : rel.includes('canonical') || rel.includes('alternate')
              ? 'link'
              : 'resource',
        attribute(list, 'href'),
      )
    } else if (['img', 'source', 'video', 'audio', 'track', 'embed', 'object'].includes(tag)) {
      const kind =
        tag === 'img' || tag === 'source' ? 'media' : tag === 'embed' || tag === 'object' ? 'frame' : 'media'
      reference(kind, attribute(list, tag === 'object' ? 'data' : 'src'))
      reference('media', attribute(list, 'poster'))
      for (const candidate of (attribute(list, 'srcset') || '').split(','))
        reference('media', candidate.trim().split(/\s+/)[0])
    }
    if (!['a', 'form'].includes(tag) && (has(list, 'data-crm-cta') || has(list, 'data-crm-form')))
      result.warnings.push({
        code: 'unsupported-marker',
        file,
        message: `A <${tag}> carries a CRM marker. Only <a data-crm-cta> and <form data-crm-form> are rewritten.`,
      })
  }
  if (handoffForm) {
    result.warnings.push({
      code: 'unclosed-form',
      file,
      message: 'A marked form has no closing tag and was left unchanged.',
    })
    for (const item of result.forms)
      if (item.handoff && !result.edits.some((edit) => edit.kind === 'form')) item.handoff = false
  }
  return result
}

function applyEdits(text, edits) {
  let output = text
  for (const edit of [...edits].sort((a, b) => b.start - a.start))
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end)
  return output
}

function pageUrl(path) {
  const clean = path.replace(/\.html?$/i, '')
  return clean === 'index' ? '/' : clean.endsWith('/index') ? `/${clean.slice(0, -5)}` : `/${clean}`
}

function normalizeOptions(options = {}) {
  const handoff = options.handoff ? handoffUrl(options.handoff) : ''
  const ctaHrefs = options.ctaHrefs || []
  const formActions = options.formActions || []
  if (!handoff && (ctaHrefs.length || formActions.length))
    throw usage('--cta-href and --form-action need --handoff')
  const linkClass = options.linkClass || ''
  if (linkClass && !/^[\w -]{1,120}$/.test(linkClass))
    throw usage('--cta-class accepts letters, digits, spaces, hyphens and underscores')
  const label = String(options.label || 'Contact us').slice(0, 80)
  return { handoff, ctaHrefs, formActions, linkClass, label }
}

function sourceRoot(source) {
  if (!source) throw usage('Name the folder that holds the exported site.')
  let root
  try {
    root = realpathSync(resolve(source))
  } catch {
    throw new BridgeError('source-missing', `No folder at ${resolve(source)}.`)
  }
  if (!lstatSync(root).isDirectory())
    throw new BridgeError('source-not-folder', 'The source must be a folder of built site files.')
  return root
}

function analyze(root, options) {
  const { files, skipped, bytes } = walk(root)
  const known = new Set(files.map((file) => file.path.toLowerCase()))
  const skippedPaths = new Map(
    skipped.map((item) => [item.path.replace(/\/$/, '').toLowerCase(), item.reason]),
  )
  const report = {
    pages: [],
    forms: [],
    external: [],
    dynamic: [],
    skipped,
    missingLocal: [],
    warnings: [],
    handoff: null,
  }
  const hosts = new Map()
  const edits = new Map()
  const included = []
  let links = 0
  let handoffForms = 0
  const existing = []
  const dynamic = (kind, file, detail) => pushCapped(report.dynamic, { kind, file, detail })

  const resolveLocal = (file, value) => {
    const [bare] = value.split(/[?#]/)
    if (!bare) return
    let path
    try {
      path = decodeURIComponent(bare)
    } catch {
      path = bare
    }
    const target = posix
      .normalize(path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(file), path))
      .replace(/\/$/, '')
    if (target.startsWith('..'))
      return pushCapped(report.missingLocal, { file, reference: value, reason: 'outside-source' })
    const key = target === '.' ? '' : target.toLowerCase()
    if (
      [
        key,
        `${key}.html`,
        `${key}.htm`,
        key ? `${key}/index.html` : 'index.html',
        key ? `${key}/index.htm` : 'index.htm',
      ].some((item) => known.has(item))
    )
      return
    pushCapped(report.missingLocal, {
      file,
      reference: value,
      reason: skippedPaths.has(key) ? `excluded:${skippedPaths.get(key)}` : 'not-found',
    })
  }
  const track = (file, kind, value) => {
    if (/^(?:#|data:|mailto:|tel:|sms:|javascript:|blob:|about:)/i.test(value)) return
    const host = externalHost(value)
    if (!host) return /^[a-z][a-z0-9+.-]*:/i.test(value) || resolveLocal(file, value)
    if (kind === 'link') return
    const entry = hosts.get(host) || { host, kinds: new Set(), count: 0, files: new Set() }
    entry.kinds.add(kind)
    entry.count += 1
    if (entry.files.size < 5) entry.files.add(file)
    hosts.set(host, entry)
  }

  for (const file of files) {
    const type = extension(file.path)
    if (!TEXT.has(type)) {
      included.push(file)
      continue
    }
    if (file.bytes > MAX_SCAN_BYTES) {
      included.push(file)
      report.warnings.push({
        code: 'not-scanned',
        file: file.path,
        message: 'The file exceeds 5 MB and was copied without inspection.',
      })
      continue
    }
    const text = readFileSync(join(root, file.path), 'utf8')
    const secret = SECRETS.find(([, pattern]) => pattern.test(text))
    if (secret) {
      skipped.push({ path: file.path, reason: `possible-secret:${secret[0]}` })
      known.delete(file.path.toLowerCase())
      skippedPaths.set(file.path.toLowerCase(), 'possible-secret')
      continue
    }
    included.push(file)
    if (type === 'css') for (const value of cssReferences(text)) track(file.path, 'style', value)
    if (SCRIPT.has(type)) {
      if (CMS_API.test(text))
        dynamic('cms-api', file.path, 'Calls a CMS endpoint that will not exist on static hosting.')
      else if (CLIENT_REQUEST.test(text))
        dynamic(
          'client-requests',
          file.path,
          'Makes browser requests. Confirm each endpoint still exists after the move.',
        )
    }
    if (!HTML.has(type)) continue
    if (/<\?(?:php|=)|<%[=@\s]/.test(text))
      dynamic('server-template', file.path, 'Contains unrendered server template code.')
    const page = analyzeHtml(text, file.path, options)
    report.pages.push({
      file: file.path,
      url: pageUrl(file.path),
      legacyUrl: `/${file.path}`,
      title: page.title,
    })
    report.warnings.push(...page.warnings)
    for (const { kind, value } of page.references) track(file.path, kind, value)
    if (page.inlineScripts.length)
      report.warnings.push({
        code: 'inline-script',
        file: file.path,
        message: 'Move inline JavaScript into a same-origin script file before publishing a CRM bundle.',
      })
    for (const script of page.inlineScripts) {
      if (CMS_API.test(script)) dynamic('cms-api', file.path, 'An inline script calls a CMS endpoint.')
      else if (CLIENT_REQUEST.test(script))
        dynamic('client-requests', file.path, 'An inline script makes browser requests.')
    }
    for (const form of page.forms) {
      const host = externalHost(form.action)
      const target = form.action.split(/[?#]/)[0]
      form.backend = host
        ? `external:${host}`
        : SERVER_CODE.has(extension(target))
          ? 'server-code'
          : form.method === 'post'
            ? 'same-site-post'
            : form.scripted
              ? 'script'
              : 'navigation'
      if (form.scripted && !form.handoff)
        report.warnings.push({
          code: 'scripted-form',
          file: file.path,
          message:
            'Handled by script: confirm where it sends. A missing action, novalidate or a data attribute may indicate JavaScript handles this form.',
        })
      if (host) track(file.path, 'form', form.action)
      report.forms.push(form)
      if (form.handoff) handoffForms += 1
      else if (form.backend !== 'navigation' && form.backend !== 'script')
        report.warnings.push({
          code: 'form-needs-backend',
          file: file.path,
          message: host
            ? `A form posts to ${host}. It keeps working only while that service does.`
            : 'A form posts to the old host. Mark it with data-crm-form or pass --form-action to hand it to the CRM.',
        })
    }
    for (const frame of page.iframes)
      if (options.handoff && externalHost(frame) === new URL(options.handoff).host)
        report.warnings.push({
          code: 'crm-frame-blocked',
          file: file.path,
          message: 'The CRM refuses to load inside a frame. Use a link that opens the CRM page instead.',
        })
    existing.push(...page.handoffLinks.map((href) => ({ file: file.path, href })))
    if (page.edits.length) {
      edits.set(file.path, applyEdits(text, page.edits))
      links += page.edits.filter((edit) => edit.kind === 'link').length
    }
  }

  for (const item of skipped) {
    if (item.reason === 'server-code')
      dynamic('server-code', item.path, 'Server code is excluded. Its behavior needs a replacement.')
    if (item.reason === 'server-config')
      dynamic(
        'server-config',
        item.path,
        'Server configuration is excluded. Carry its redirects and headers over by hand.',
      )
  }
  if ([...known, ...skippedPaths.keys()].some((path) => /^wp-(?:content|includes)\//.test(path)))
    dynamic(
      'cms-export',
      'wp-content/',
      'This looks like a WordPress export. Plugins, search and comments do not run on static hosting.',
    )
  report.skipped = skipped.sort((a, b) => (a.path < b.path ? -1 : 1))
  report.external = [...hosts.values()]
    .map((entry) => ({
      host: entry.host,
      kinds: [...entry.kinds].sort(),
      count: entry.count,
      files: [...entry.files],
    }))
    .sort((a, b) => (a.host < b.host ? -1 : 1))
  if (!known.has('index.html') && !known.has('index.htm'))
    report.warnings.push({
      code: 'no-home-page',
      message: 'The source has no index.html at its top level. Point the tool at the built output folder.',
    })
  if (options.handoff) {
    report.handoff = { url: options.handoff, links, forms: handoffForms, files: [...edits.keys()] }
    if (!links && !handoffForms)
      report.warnings.push({
        code: 'no-handoff-targets',
        message:
          'No link or form matched. Add data-crm-cta or data-crm-form to the source, or pass --cta-href or --form-action.',
      })
  } else if (report.forms.some((form) => form.marked))
    report.warnings.push({
      code: 'marker-without-handoff',
      message: 'The source has CRM markers. Pass --handoff to rewrite them.',
    })
  report.summary = {
    pages: report.pages.length,
    files: included.length,
    bytes: included.reduce((sum, file) => sum + file.bytes, 0),
    sourceBytes: bytes,
    forms: report.forms.length,
    formsNeedingBackend: report.forms.filter((form) => !form.handoff && form.backend !== 'navigation').length,
    externalHosts: report.external.length,
    dynamicSignals: report.dynamic.length,
    skipped: report.skipped.length,
    missingLocal: report.missingLocal.length,
    handoffLinks: links,
    handoffForms,
    warnings: report.warnings.length,
  }
  return { report, included, edits, existing }
}

const envelope = (command, report) => ({
  tool: 'site-bridge',
  version: REPORT_VERSION,
  ok: true,
  command,
  ...report,
})

/** Reports what a local site folder contains. Writes nothing. */
export function bundleFiles(publicRoot) {
  const { report, included } = analyze(sourceRoot(publicRoot), normalizeOptions({}))
  if (report.skipped.length)
    throw new BridgeError('unsafe-export', 'Remove excluded files from the export before publishing.')
  return included
}

export function inspect(source, options) {
  const root = sourceRoot(source)
  const { report } = analyze(root, normalizeOptions(options))
  return envelope('inspect', { source: root, ...report })
}

function outputRoot(out, root) {
  if (!out) throw usage('export needs --out <new folder>')
  const target = resolve(out)
  let ancestor = target
  while (!existsSync(ancestor)) ancestor = dirname(ancestor)
  const real = join(realpathSync(ancestor), relative(ancestor, target))
  const repository = realpathSync(dirname(dirname(fileURLToPath(import.meta.url))))
  if (inside(root, real) || inside(real, root))
    throw new BridgeError('unsafe-output', 'The output folder must be outside the source folder.')
  if (inside(repository, real))
    throw new BridgeError(
      'unsafe-output',
      'The output folder must be outside the CRM checkout. The website is a separate project.',
    )
  if (existsSync(target)) {
    const stat = lstatSync(target)
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new BridgeError('unsafe-output', 'The output path exists and is not a plain folder.')
    if (readdirSync(target).length)
      throw new BridgeError(
        'output-not-empty',
        'The output folder already has files. Choose a new folder. Nothing was written.',
      )
  }
  return real
}

/** Copies the publishable files into a new project folder and applies the handoff edits. */
export function exportSite(source, options = {}) {
  const root = sourceRoot(source)
  const settings = normalizeOptions(options)
  const out = outputRoot(options.out, root)
  const name =
    options.name ||
    basename(out)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') ||
    'website'
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name))
    throw usage('--name accepts lowercase letters, digits and hyphens')
  const { report, included, edits } = analyze(root, settings)
  if (!report.pages.length)
    throw new BridgeError('no-pages', 'The source has no HTML pages to publish. Nothing was written.')
  const publicRoot = join(out, 'public')
  mkdirSync(publicRoot, { recursive: true })
  for (const file of included) {
    const from = join(root, file.path)
    const to = join(publicRoot, file.path)
    if (!inside(publicRoot, to) || !lstatSync(from).isFile())
      throw new BridgeError('unsafe-write', `Refused to write ${file.path}.`)
    mkdirSync(dirname(to), { recursive: true })
    try {
      if (edits.has(file.path)) writeFileSync(to, edits.get(file.path), { flag: 'wx' })
      else copyFileSync(from, to, constants.COPYFILE_EXCL)
    } catch (error) {
      if (error.code === 'EEXIST')
        throw new BridgeError(
          'name-collision',
          `Two source files differ only by letter case at ${file.path}. Rename one and export to a new folder.`,
        )
      throw error
    }
  }
  const notFound = included.some((file) => file.path.toLowerCase() === '404.html')
  const generated = {
    'wrangler.jsonc': `${JSON.stringify({ name, compatibility_date: COMPATIBILITY_DATE, assets: { directory: './public', not_found_handling: notFound ? '404-page' : 'none' } }, null, 2)}\n`,
    'Caddyfile.example': `# Replace the host name and path, then merge this into the existing Caddy configuration.\nexample.com {\n  root * /srv/${name}/public\n  try_files {path} {path}.html {path}/index.html\n  file_server\n}\n`,
    '.gitignore': '.wrangler/\nnode_modules/\n.env*\n.dev.vars\n',
    'README.md': `# ${name}\n\nStatic website exported by the CRM site bridge. The \`public\` folder holds the site. \`${REPORT_FILE}\` records what was copied, what was left out and which links open the CRM contact form.\n\nFollow \`docs/site-migration.md\` in the CRM repository to review, deploy and cut over.\n`,
  }
  const result = envelope('export', {
    source: basename(root),
    ...report,
    output: { name, public: 'public', generated: [...Object.keys(generated), REPORT_FILE] },
  })
  generated[REPORT_FILE] = `${JSON.stringify(result, null, 2)}\n`
  for (const [file, text] of Object.entries(generated)) writeFileSync(join(out, file), text, { flag: 'wx' })
  return { ...result, source: root, output: { ...result.output, directory: out } }
}

/** Rechecks an exported project folder against its report. Reads only local files. */
export function verify(directory) {
  if (!directory) throw usage('verify needs the exported project folder')
  const out = sourceRoot(directory)
  let expected
  try {
    expected = JSON.parse(readFileSync(join(out, REPORT_FILE), 'utf8'))
  } catch {
    throw new BridgeError('report-missing', `No readable ${REPORT_FILE} in that folder. Run export first.`)
  }
  const publicRoot = join(out, 'public')
  if (!existsSync(publicRoot) || lstatSync(publicRoot).isSymbolicLink())
    throw new BridgeError('public-missing', 'The exported project has no public folder.')
  const url = expected.handoff?.url || ''
  const { report, existing } = analyze(publicRoot, normalizeOptions({}))
  const want = (expected.handoff?.links || 0) + (expected.handoff?.forms || 0)
  const good = existing.filter((link) => link.href === url).length
  const stray = existing.filter((link) => link.href !== url)
  const framed = url
    ? report.external.filter((entry) => entry.host === new URL(url).host && entry.kinds.includes('frame'))
    : []
  const checks = [
    {
      name: 'home-page',
      ok: report.pages.some((page) => page.url === '/'),
      detail: 'public/index.html exists',
    },
    {
      name: 'only-publishable-files',
      ok: !report.skipped.length,
      detail: report.skipped.length
        ? report.skipped
            .slice(0, 10)
            .map((item) => `${item.path} (${item.reason})`)
            .join(', ')
        : 'no links, secrets, hidden files or server code',
    },
    {
      name: 'handoff-links',
      ok: good === want && !stray.length,
      detail: `${good} of ${want} expected links open ${url || 'the CRM'}${stray.length ? `; ${stray.length} point elsewhere` : ''}`,
    },
    {
      name: 'no-crm-frames',
      ok: !framed.length,
      detail: framed.length ? 'A page frames the CRM, which the CRM blocks.' : 'no page frames the CRM',
    },
    {
      name: 'page-count',
      ok: report.pages.length === expected.summary?.pages,
      detail: `${report.pages.length} pages, report lists ${expected.summary?.pages ?? 'none'}`,
    },
  ]
  return {
    tool: 'site-bridge',
    version: REPORT_VERSION,
    ok: checks.every((check) => check.ok),
    command: 'verify',
    directory: out,
    handoff: url || null,
    checks,
    missingLocal: report.missingLocal,
  }
}

const HELP = `site-bridge: move an existing static website beside the CRM. Offline only.

  node scripts/site-bridge.mjs inspect <source> [handoff options] [--json]
  node scripts/site-bridge.mjs export  <source> --out <new folder> [--name <project>] [handoff options] [--json]
  node scripts/site-bridge.mjs verify  <exported folder> [--json]

Handoff options (all optional; nothing is rewritten without --handoff):
  --handoff <url>       https://crm.example.com/site or https://example.com/landing/<slug>
  --cta-href <value>    also rewrite links whose href equals this value (repeatable)
  --form-action <value> also replace forms whose action equals this value (repeatable)
  --cta-label <text>    link text that replaces a form (default "Contact us")
  --cta-class <names>   class for the link that replaces a form

Source markers: <a data-crm-cta> and <form data-crm-form [data-crm-label="..."]>.
Exit codes: 0 success, 1 refused or failed check, 2 usage. See docs/site-migration.md.
`

export function parse(argv) {
  const [command, ...rest] = argv
  const options = { ctaHrefs: [], formActions: [] }
  const positional = []
  const values = {
    '--out': 'out',
    '--name': 'name',
    '--handoff': 'handoff',
    '--cta-label': 'label',
    '--cta-class': 'linkClass',
  }
  const lists = { '--cta-href': 'ctaHrefs', '--form-action': 'formActions' }
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index]
    if (argument === '--json') options.json = true
    else if (values[argument] || lists[argument]) {
      const value = rest[(index += 1)]
      if (value === undefined) throw usage(`${argument} needs a value`)
      if (values[argument]) options[values[argument]] = value
      else options[lists[argument]].push(value)
    } else if (argument.startsWith('--')) throw usage(`Unknown option ${argument}`)
    else positional.push(argument)
  }
  if (positional.length > 1) throw usage('Give one folder.')
  return { command, target: positional[0], options }
}

function describe(result) {
  if (result.command === 'verify')
    return [
      ...result.checks.map((check) => `${check.ok ? 'pass' : 'FAIL'}  ${check.name}: ${check.detail}`),
      result.ok ? 'Ready to deploy.' : 'Fix the failed checks before deploying.',
    ].join('\n')
  const { summary } = result
  const lines = [
    `${summary.pages} pages, ${summary.files} publishable files, ${(summary.bytes / 1024 ** 2).toFixed(1)} MB`,
    `${summary.forms} forms (${summary.formsNeedingBackend} still need a backend), ${summary.externalHosts} external hosts, ${summary.dynamicSignals} dynamic signals`,
    `${summary.skipped} entries left out, ${summary.missingLocal} local references not found`,
  ]
  if (result.handoff)
    lines.push(
      `${result.handoff.links} links and ${result.handoff.forms} forms ${result.command === 'export' ? 'now' : 'would'} open ${result.handoff.url}`,
    )
  for (const warning of result.warnings.slice(0, 20))
    lines.push(`warning ${warning.code}${warning.file ? ` ${warning.file}` : ''}: ${warning.message}`)
  if (result.output) lines.push(`Wrote ${result.output.directory}. Review ${REPORT_FILE}, then run verify.`)
  else lines.push('Nothing was written. Add --json for the full report.')
  return lines.join('\n')
}

export function run(argv, write = (text) => process.stdout.write(`${text}\n`)) {
  let json = argv.includes('--json')
  try {
    const { command, target, options } = parse(argv)
    json = Boolean(options.json)
    if (!command || command === 'help' || command === '--help') return (write(HELP), 0)
    const result =
      command === 'inspect'
        ? inspect(target, options)
        : command === 'export'
          ? exportSite(target, options)
          : command === 'verify'
            ? verify(target)
            : null
    if (!result) throw usage(`Unknown command ${command}`)
    write(json ? JSON.stringify(result, null, 2) : describe(result))
    return result.ok ? 0 : 1
  } catch (error) {
    const code = error instanceof BridgeError ? error.code : 'failed'
    write(
      json
        ? JSON.stringify(
            {
              tool: 'site-bridge',
              version: REPORT_VERSION,
              ok: false,
              error: { code, message: error.message },
            },
            null,
            2,
          )
        : `site-bridge: ${error.message}`,
    )
    return error instanceof BridgeError ? error.exit : 1
  }
}

const invoked = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
  } catch {
    return false
  }
})()
if (invoked) process.exitCode = run(process.argv.slice(2))
