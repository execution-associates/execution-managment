export const project = 'execution-associates/execution-managment'
export const releases = 'https://github.com/' + project + '/releases'
export const categories = [
  'contacts',
  'deals',
  'pipelines',
  'stages',
  'projects',
  'tasks',
  'members',
  'files',
  'rules',
  'payments',
] as const
export type Category = (typeof categories)[number]
export type Counts = Record<Category, number>
export type Receipt = {
  format: 'execution-managment-counts-v1'
  captured: number
  version: string
  counts: Counts
}
export type InstallInfo = { receipt: Receipt; host: 'VM' | 'Cloudflare' | 'Unknown' }
export function stableVersion(tag: unknown): tag is string {
  return typeof tag === 'string' && /^v(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(tag)
}
export function compareStable(latest: string, current: string) {
  if (!stableVersion(latest) || !stableVersion(current))
    throw Error('Only stable version numbers can be compared.')
  const a = latest.slice(1).split('.').map(Number),
    b = current.slice(1).split('.').map(Number)
  return Math.sign(a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
}
export function readReceipt(text: string): Receipt {
  const invalid = () => new Error('Choose a valid count summary downloaded from Software updates.')
  if (text.length > 4096) throw invalid()
  let r
  try {
    r = JSON.parse(text)
  } catch {
    throw invalid()
  }
  if (
    r?.format !== 'execution-managment-counts-v1' ||
    !stableVersion(r.version) ||
    !Number.isSafeInteger(r.captured) ||
    r.captured <= 0 ||
    r.captured > 8640000000000000 ||
    !r.counts
  )
    throw invalid()
  const counts = {} as Counts
  for (const k of categories) {
    const n = r.counts[k]
    if (!Number.isSafeInteger(n) || n < 0) throw invalid()
    counts[k] = n
  }
  return { format: r.format, version: r.version, captured: r.captured, counts }
}
export function upgradePrompt(install?: InstallInfo, tag?: string) {
  const target = stableVersion(tag) ? releases + '/tag/' + tag : releases + '/latest'
  const current =
    install && stableVersion(install.receipt.version)
      ? ' The running server reports ' +
        install.receipt.version +
        (install.host === 'VM' || install.host === 'Cloudflare' ? ' on ' + install.host : '') +
        '.'
      : ''
  return (
    'Help me update my existing Execution Managment CRM.' +
    current +
    ' Check the latest official stable release at ' +
    target +
    ' and confirm the version, host and Git origin independently. If I am up to date or ahead, do not reinstall or downgrade. Identify local changes and preserve branding, domains, database, files, credentials and integrations. Never ask for secrets in chat or print them. Review upgrade notes and migrations, reconcile customizations on a separate branch, and rehearse on a copy. Verify a restorable backup of data, files and private configuration. Show me the rollback plan and ask before changing production. Once approved, pause writers and scheduled jobs for the cutover, capture fresh backups and record counts, apply migrations in order, then deploy. Verify /api/health, sign-in, version, counts, a linked deal, a private file and AI settings before reopening writes. If verification fails, stop and explain recovery steps. If access is missing, tell me what connection is needed.'
  )
}
