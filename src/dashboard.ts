import type { Member, Rule, Section, Workspace } from './model'
import { names, type Status, type Provider } from './providers'

export const metrics = [
  ['pipeline', 'Open pipeline', 'Pipeline'],
  ['payments', 'Payments received', 'Payments'],
  ['projects', 'Projects', 'Projects'],
  ['tasks', 'My tasks', 'Projects'],
  ['contacts', 'Contacts', 'Contacts'],
  ['meetings', 'Meetings today', 'Calendar'],
  ['files', 'Files', 'Files'],
  ['social', 'Scheduled posts', 'Social'],
] as const
export const panels = [
  ['agenda', 'Agenda', 'Calendar'],
  ['inbox', 'Inbox', 'Inbox'],
  ['sales', 'Sales pipeline', 'Pipeline'],
  ['todo', 'My task list', 'Projects'],
] as const
export type MetricKey = (typeof metrics)[number][0]
export type PanelKey = (typeof panels)[number][0]
export interface Layout {
  metrics: MetricKey[]
  panels: PanelKey[]
  checklist: boolean
}

export const has = (me: Member, section: Section) =>
  me.active &&
  (me.role === 'admin' ||
    section === 'Overview' ||
    (section !== 'Settings' && section !== 'Team' && me.access.includes(section)))

export function layoutOptions(me: Member) {
  return {
    metrics: metrics.filter(([, , section]) => has(me, section)),
    panels: panels.filter(([, , section]) => has(me, section)),
  }
}

export function readLayout(me: Member, autoSetup: boolean, input?: unknown): Layout {
  const allowed = layoutOptions(me)
  const raw = input && typeof input === 'object' ? (input as Partial<Layout>) : {}
  const defaults = allowed.metrics.filter(
    ([id]) => id !== 'contacts' && id !== 'meetings' && id !== 'files' && id !== 'social',
  )
  const selected = Array.isArray(raw.metrics) ? raw.metrics : []
  const visible = Array.isArray(raw.panels) ? raw.panels : undefined
  const filtered = [...new Set(selected.filter((id) => allowed.metrics.some(([key]) => id === key)))].slice(
    0,
    4,
  )
  const blocks = visible
    ? [...new Set(visible.filter((id) => allowed.panels.some(([key]) => id === key)))]
    : allowed.panels.map(([id]) => id)
  const empty = !filtered.length && !blocks.length
  return {
    metrics:
      filtered.length || (!empty && Array.isArray(raw.metrics))
        ? filtered
        : (defaults.length ? defaults : allowed.metrics).slice(0, 4).map(([id]) => id),
    panels: empty ? allowed.panels.map(([id]) => id) : blocks,
    checklist: has(me, 'Settings') && (typeof raw.checklist === 'boolean' ? raw.checklist : autoSetup),
  }
}

type Signal = { title: string; detail: string; section: Section; id?: string }
export type ServiceStatus = Status & {
  workflowChat?: Partial<Record<'slack' | 'mattermost', boolean>>
  inboxSending?: boolean
  inboxSmsReceiving?: boolean
}
export type DeliverySummary = { status: string; updatedAt: number; provider: Rule['provider'] }
export type HealthSnapshot = {
  services?: ServiceStatus
  gmail?: { oauth: boolean; client: boolean }
  assistant?: boolean
  client?: { client: string | null; online: boolean }
  phone?: { saved?: { enabled: boolean; provider: string }; prepared: boolean }
}
export function workspaceAlerts(
  data: Workspace,
  me: Member,
  unread: number,
  day: string,
  now: number,
): Signal[] {
  const reports: Signal[] = []
  if (has(me, 'Projects')) {
    const mine = data.tasks
      .filter((t) => t.assigneeId === me.id && !t.done && t.due && t.due < day)
      .sort((a, b) => a.due.localeCompare(b.due))
    for (const task of mine.slice(0, 3))
      reports.push({
        title: task.title,
        detail: 'Overdue · ' + task.due,
        section: 'Projects',
        id: 'task:' + task.id,
      })
    if (mine.length > 3)
      reports.push({
        title: 'View all ' + mine.length + ' overdue tasks',
        detail: 'Review assignments in Projects.',
        section: 'Projects',
      })
  }
  if (has(me, 'Inbox') && unread > 0)
    reports.push({
      title: unread + ' unread message' + (unread === 1 ? '' : 's'),
      detail: 'Open your inbox',
      section: 'Inbox',
    })
  if (has(me, 'Social')) {
    const review = data.posts.filter((p) => p.status === 'review' || p.status === 'failed')
    if (review.length)
      reports.push({
        title: review.length + ' social post' + (review.length === 1 ? ' needs' : 's need') + ' attention',
        detail: 'Check publication status before scheduling again.',
        section: 'Social',
      })
  }
  if (has(me, 'Payments')) {
    const recent = data.payments.filter(
      (p) => p.status === 'failed' && Date.parse(p.createdAt) > now - 7 * 86400000,
    )
    if (recent.length)
      reports.push({
        title: recent.length + ' failed or expired checkout' + (recent.length === 1 ? '' : 's'),
        detail: 'Review requests created in the last seven days.',
        section: 'Payments',
        id: recent[0].id,
      })
  }
  if (has(me, 'Settings') && data.proposal)
    reports.push({
      title: 'Setup proposal ready',
      detail: 'Choose Review setup on Overview to see the suggested workspace.',
      section: 'Overview',
    })
  return reports
}

export function deliveryAlerts(items: DeliverySummary[], now: number): Signal[] {
  const recent = items.filter((item) => item.updatedAt > now - 7 * 86400000)
  const alerts: Signal[] = []
  for (const status of ['uncertain', 'failed']) {
    const count = recent.filter((r) => r.status === status).length
    if (count)
      alerts.push({
        title:
          count +
          ' workflow ' +
          (count === 1 ? 'delivery' : 'deliveries') +
          (status === 'failed' ? ' failed' : count === 1 ? ' needs review' : ' need review'),
        detail:
          status === 'failed'
            ? 'Check the Delivery log for the reason.'
            : 'Check the provider before sending again.',
        section: 'Workflows',
        id: 'outbox',
      })
  }
  return alerts
}

export function setupAlerts(data: Workspace, health: HealthSnapshot): Signal[] {
  const { services, client, phone } = health
  const alerts: Signal[] = []
  if (client?.client && !client.online)
    alerts.push({
      title: 'Your CLI is offline',
      detail: 'Open AI studio → Connect AI to pair your desktop agent again.',
      section: 'Settings',
      id: 'ai',
    })
  if (phone?.saved?.enabled && !phone.prepared)
    alerts.push({
      title: 'Voice needs an API model and training',
      detail: 'Open Voice setup in Integrations to review your model and instructions.',
      section: 'Settings',
      id: 'integrations',
    })
  if (!services) return alerts
  const live = data.rules.filter((r) => r.enabled)
  const queued = data.posts.filter((p) => p.status === 'scheduled')
  if (live.length && !services.automationEnabled)
    alerts.push({
      title: 'Workflow sending is off',
      detail: 'Review active rules before enabling the host’s sending switch.',
      section: 'Workflows',
    })
  if (queued.length && !services.socialEnabled)
    alerts.push({
      title: 'Scheduled publishing is off',
      detail: 'Check your post schedule before enabling publishing on the host.',
      section: 'Social',
    })
  const needed = new Set([
    ...live.map((r) => r.provider),
    ...queued.map((p) => p.provider || ('composio' as const)),
  ])
  for (const provider of needed) {
    const chat = provider === 'slack' || provider === 'mattermost'
    if (chat ? services.workflowChat?.[provider] : services.configured[provider]) continue
    const label = provider === 'slack' ? 'Slack' : provider === 'mattermost' ? 'Mattermost' : names[provider]
    alerts.push({
      title: label + ' setup needed',
      detail: chat
        ? 'Ask your host to configure the team webhook.'
        : 'An active workflow or scheduled post uses this provider.',
      section: chat ? 'Workflows' : 'Settings',
      id: chat ? undefined : provider === 'gmail' && health.gmail?.client ? 'google' : provider,
    })
  }
  return alerts
}

export function providerState(provider: Provider, health: HealthSnapshot) {
  const { services, gmail } = health
  if (provider === 'google') {
    if (!gmail) return 'Unavailable'
    return gmail.client
      ? gmail.oauth
        ? 'Configured'
        : 'Authorize'
      : gmail.oauth
        ? 'Needs setup'
        : 'Not set up'
  }
  if (!services || (provider === 'gmail' && !gmail)) return 'Unavailable'
  if (provider === 'gmail' && gmail?.oauth && gmail.client) return 'OAuth in use'
  const configured = services.configured[provider]
  return configured === undefined ? 'Unavailable' : configured ? 'Configured' : 'Not set up'
}
