#!/usr/bin/env node
// Repoint a site-bridge export. The only network operation is the opt-in form probe.
import { createHash } from 'node:crypto'
import {
  constants,
  copyFileSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { BridgeError, handoffUrl, REPORT_FILE, REPORT_VERSION, verify } from './site-bridge.mjs'
import { readPublicPage } from '../vm/public-page.mjs'

const help = [
  'node scripts/site-links.mjs preview <export> --from <old URL> --to <new URL>',
  'node scripts/site-links.mjs stage <export> --from <old URL> --to <new URL> --plan <preview hash> --out <new folder>',
  'node scripts/site-links.mjs verify <candidate> --to <new URL> --plan <preview hash> [--probe] [--bookings]',
  'All results are JSON. Only --probe contacts the destination. No command deploys or submits a form.',
].join('\n')

function check(ok, message) {
  if (!ok) throw new BridgeError('refused', message)
}
function usage(ok, message) {
  if (!ok) throw new BridgeError('usage', message, 2)
}
function parse(args) {
  const [command, source, ...flags] = args
  usage(['preview', 'stage', 'verify'].includes(command) && source && !source.startsWith('--'), help)
  const allowed = { preview: ['from', 'to'], stage: ['from', 'to', 'out', 'plan'], verify: ['to', 'plan'] }
  const options = {}
  for (let index = 0; index < flags.length; index++) {
    const key = flags[index].slice(2)
    usage(flags[index].startsWith('--') && !Object.hasOwn(options, key), 'Invalid or repeated option.')
    if (command === 'verify' && ['probe', 'bookings'].includes(key)) options[key] = true
    else {
      usage(allowed[command].includes(key), 'Unexpected option. Use --help for usage.')
      const value = flags[++index]
      usage(value && !value.startsWith('--'), 'Supply a value for --' + key)
      options[key] = value
    }
  }
  for (const key of allowed[command]) usage(options[key], 'Missing --' + key)
  usage(!options.bookings || options.probe, '--bookings requires --probe.')
  usage(!options.plan || /^[a-f0-9]{64}$/.test(options.plan), 'Copy the plan hash returned by preview.')
  const to = handoffUrl(options.to)
  const from = command === 'verify' ? to : handoffUrl(options.from)
  usage(
    [from, to].every((value) => /^[a-z0-9.-]+$/.test(new URL(value).hostname)),
    'Use a standard hostname for each site.',
  )
  usage(command === 'verify' || from !== to, 'The old and new addresses are the same.')
  return { command, source, ...options, from, to }
}

function inside(root, target) {
  const path = relative(root, target)
  return !path || (!isAbsolute(path) && !/^\.\.(?:[\\/]|$)/.test(path))
}
function newFolder(out, root) {
  const dest = resolve(out)
  const target = join(realpathSync(dirname(dest)), basename(dest))
  const repo = realpathSync(join(import.meta.dirname, '..'))
  check(
    !inside(root, target) && !inside(repo, target),
    'Choose a new folder outside the export and CRM checkout.',
  )
  check(!lstatSync(target, { throwIfNoEntry: false }), 'Output already exists. Choose a new folder.')
  return target
}
function* publicFiles(root, dir = '') {
  for (const part of readdirSync(join(root, dir)).sort()) {
    const file = dir ? dir + '/' + part : part
    const stat = lstatSync(join(root, file))
    if (stat.isDirectory()) yield* publicFiles(root, file)
    else {
      check(stat.isFile(), 'Only regular public files may be staged.')
      yield { file, size: stat.size }
    }
  }
}

// Match the exact anchor layout produced by site-bridge. Refuse hand edits to
// the marker, href or navigation attributes. Skip inert examples in raw text.
function rewrite(html, from, to) {
  let links = 0,
    unmarked = 0
  const tag =
    /<!--[\s\S]*?(?:-->|$)|<(script|style|title|textarea)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<([a-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi
  const text = html.replace(tag, (whole, raw, name, attrs) => {
    if (raw || name?.toLowerCase() !== 'a') return whole
    const tokens = Array.from(
      attrs.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g),
      ([, key, a, b, c]) => [key.toLowerCase(), a ?? b ?? c],
    )
    const values = (key) => tokens.filter(([k]) => k === key).map(([, val]) => val)
    if (!values('data-crm-handoff').length) {
      if (values('href')[0] === from) unmarked++
      return whole
    }
    const prefix = '<a href="' + from + '"'
    check(
      whole.startsWith(prefix) &&
        whole.endsWith(' data-crm-handoff="link">') &&
        values('href').length === 1 &&
        values('target').length === 1 &&
        values('target')[0] === '_top' &&
        values('data-crm-handoff').length === 1 &&
        !values('download').length,
      'A CRM link was edited outside the exporter. Review the original markup and export again.',
    )
    links++
    return '<a href="' + to + '"' + whole.slice(prefix.length)
  })
  return { text, links, unmarked }
}

async function inventory(root, from, to, output) {
  const reportFile = join(root, REPORT_FILE),
    site = join(root, 'public')
  const stat = lstatSync(reportFile)
  check(stat.isFile() && stat.size <= 16 * 1024 * 1024, 'A regular site-bridge report is required.')
  const report = JSON.parse(readFileSync(reportFile, 'utf8'))
  check(
    report.tool === 'site-bridge' &&
      report.command === 'export' &&
      report.version === REPORT_VERSION &&
      report.handoff?.url === from,
    'Choose a site-bridge export with the exact expected current CRM address.',
  )
  const baseline = verify(root)
  check(
    baseline.ok,
    'Site verification failed. Check ' +
      baseline.checks
        .filter((c) => !c.ok)
        .map((c) => c.name)
        .join(', ') +
      '.',
  )
  check(!baseline.missingLocal.length, 'Resolve missing local links and files before staging.')
  const digest = createHash('sha256')
  const changes = []
  const untouched = []
  let total = 0,
    bytes = 0,
    count = 0
  for (const { file, size } of publicFiles(site)) {
    const path = join(site, file)
    const dest = output && join(output, 'public', file)
    if (dest) mkdirSync(dirname(dest), { recursive: true })
    const fileHash = createHash('sha256')
    if (/\.html?$/i.test(file)) {
      check(size <= 5 * 1024 * 1024, 'HTML exceeds the site-bridge scan limit.')
      const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
      const { text, links, unmarked } = rewrite(html, from, to)
      if (links) changes.push({ file, links })
      if (unmarked) untouched.push({ file, links: unmarked })
      total += links
      bytes += Buffer.byteLength(text)
      fileHash.update(text)
      if (dest) writeFileSync(dest, text, { flag: 'wx' })
    } else {
      if (dest) copyFileSync(path, dest, constants.COPYFILE_EXCL)
      for await (const chunk of createReadStream(dest || path)) fileHash.update(chunk)
      bytes += size
    }
    count++
    digest.update(JSON.stringify([file, fileHash.digest('hex')]))
  }
  check(
    total > 0 &&
      total === report.handoff.links + report.handoff.forms &&
      JSON.stringify(changes.map((c) => c.file).sort()) ===
        JSON.stringify(report.handoff.files.slice().sort()),
    'The original CRM link locations or counts changed. Rebuild the export before updating it.',
  )
  check(
    count === report.summary.files,
    'The public file count changed. Rebuild the export before updating it.',
  )
  report.handoff.url = to
  if (from !== to) report.linkUpdate = { from }
  report.summary.bytes = bytes
  const content = JSON.stringify(report, null, 2) + '\n'
  digest.update(content)
  if (output) writeFileSync(join(output, REPORT_FILE), content, { flag: 'wx' })
  return { plan: digest.digest('hex'), links: total, files: changes, unmarked: untouched }
}

async function readPage(response) {
  const max = 1024 * 1024
  if (
    response.status !== 200 ||
    !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') || '') ||
    Number(response.headers.get('content-length')) > max ||
    !response.body
  ) {
    await response.body?.cancel()
    throw new BridgeError(
      'probe',
      'Expected a published HTML page without a redirect. Check the final public URL.',
    )
  }
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.byteLength
    check(size <= max, 'Response exceeds 1 MB.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// Compare with the built-in website renderer, without running page code, sending
// a token back, fetching assets or following a redirect to a different address.
const getPage = (href, { signal }) => readPublicPage(new URL(href), signal)
export async function probeForm(address, bookings = false, request = getPage) {
  const url = new URL(handoffUrl(address))
  url.hash = ''
  check(
    url.protocol === 'https:' &&
      !url.port &&
      /^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(url.hostname) &&
      !/\.(?:localhost|local|internal|lan|home|arpa)$/.test(url.hostname),
    'Use the published public HTTPS address for --probe.',
  )
  const response = await request(url.href, {
    method: 'GET',
    redirect: 'manual',
    credentials: 'omit',
    headers: { Accept: 'text/html' },
    signal: AbortSignal.timeout(12000),
  })
  const html = (await readPage(response)).replace(
    /<!--[\s\S]*?(?:-->|$)|<(style|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    '',
  )
  const action = url.pathname.startsWith('/landing/') ? url.pathname + '/submit' : '/site/submit'
  const section = html.match(/<section class="section contact" id="contact">([\s\S]*?)<\/section>/)?.[1]
  const form = section?.match(/<form class="contact-form" method="post" action="([^"]+)">([\s\S]*?)<\/form>/)
  check(
    form &&
      form[1] === action &&
      html.includes('<link rel="canonical" href="' + url.href + '">') &&
      !/<(?:base|script|template|noscript)\b|\bformaction\s*=/i.test(html) &&
      html.match(/<form\b/gi)?.length === 1,
    'The published contact form or submission route does not match this address.',
  )
  const fields = form[2]
  const token = fields.match(
    /<input type="hidden" name="token" value="(\d{13})\.[a-f0-9-]{36}\.[a-f0-9]{64}">/,
  )
  const age = Date.now() - Number(token?.[1])
  check(
    token &&
      age >= -60000 &&
      age < 7200000 &&
      !/<[^>]*\sdisabled(?:\s|=|>)/i.test(fields) &&
      fields.includes('<input name="name" ') &&
      fields.includes('<input name="email" type="email" ') &&
      fields.includes('<textarea name="message" ') &&
      fields.includes('<button class="button" type="submit">'),
    'Missing inquiry fields, submit button or fresh form token.',
  )
  const dates = fields.includes('<input type="date" name="date">')
  const times = fields.includes('<input type="time" name="time">')
  check(dates === times && (!bookings || dates), 'Booking date and time fields are missing or incomplete.')
  return { page: url.href, action, bookings: dates, submitted: false }
}

export async function execute(args, request = getPage) {
  const { command, source, from, to, plan, out, probe, bookings } = parse(args)
  const root = realpathSync(resolve(source))
  const info = await inventory(root, from, to)
  if (plan) check(info.plan === plan, 'The site or destination changed after preview. Preview again.')
  const result = { ok: true, command, from, to, ...info }
  if (command === 'stage') {
    const output = newFolder(out, root)
    mkdirSync(output)
    await inventory(root, from, to, output)
    const staged = await inventory(output, to, to)
    check(
      staged.plan === plan,
      'Staged content changed during copying. Discard the candidate and preview again.',
    )
    result.output = output
  }
  if (probe) result.probe = await probeForm(to, bookings, request)
  return result
}
if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') console.log(help)
  else
    execute(args)
      .then((result) => console.log(JSON.stringify(result, null, 2)))
      .catch((error) => {
        const known = error instanceof BridgeError
        console.error(
          JSON.stringify({
            ok: false,
            error: known
              ? error.message
              : 'Unable to check the files or destination. Check the folder paths, permissions and connectivity.',
          }),
        )
        process.exitCode = known ? error.exit : 1
      })
}
