import { describe, it, expect } from 'vitest'
import { emptyWorkspace, type Member, type Rule, type SocialPost } from '../src/model'
import { applyLayoutPatch, pageInstructions } from '../src/page-context'
import {
  deliveryAlerts,
  layoutOptions,
  providerState,
  readLayout,
  setupAlerts,
  workspaceAlerts,
  type ServiceStatus,
} from '../src/dashboard'

const admin: Member = {
  id: 'admin',
  name: 'A',
  email: 'a@company.example',
  role: 'admin',
  active: true,
  access: [],
  quotaGB: 1,
}
const member: Member = { ...admin, id: 'member', role: 'member', access: ['Projects', 'Team', 'Settings'] }
const time = Date.parse('2026-11-03T16:00:00Z')
const services: ServiceStatus = {
  configured: {
    facebook: false,
    instagram: false,
    linkedin: false,
    x: false,
    cloudflare: true,
    resend: false,
    twilio: false,
    textlink: false,
    gmail: true,
    stripe: false,
    robinreach: false,
    zernio: false,
    composio: false,
    adaptlypost: false,
  },
  socialEnabled: false,
  automationEnabled: false,
  unsubscribeEnabled: false,
  workflowChat: { slack: true, mattermost: false },
}
describe('Dashboard preferences', () => {
  it('keeps the familiar four totals and respects metric order', () => {
    expect(readLayout(admin, false).metrics).toEqual(['pipeline', 'payments', 'projects', 'tasks'])
    expect(
      readLayout(admin, true, {
        metrics: ['contacts', 'contacts', 'tasks', 'unknown', 'payments', 'projects', 'social'],
        panels: [],
        checklist: false,
      }),
    ).toEqual({ metrics: ['contacts', 'tasks', 'payments', 'projects'], panels: [], checklist: false })
  })
  it('restores visible content for corrupt, empty and outdated preferences', () => {
    for (const raw of [
      { metrics: [], panels: [] },
      null,
      { metrics: 42, panels: 'x' },
      { metrics: ['x'], panels: ['y'] },
    ]) {
      expect(readLayout(member, true, raw)).toEqual({
        metrics: ['projects', 'tasks'],
        panels: ['todo'],
        checklist: false,
      })
    }
    expect(readLayout(member, false, { metrics: [], panels: ['todo'] }).metrics).toEqual([])
  })
  it('drops any saved choices outside current grants', () => {
    expect(
      readLayout(member, true, {
        metrics: ['contacts', 'tasks'],
        panels: ['inbox', 'sales'],
        checklist: true,
      }),
    ).toEqual({ metrics: ['tasks'], panels: [], checklist: false })
    expect(layoutOptions({ ...admin, active: false })).toEqual({ metrics: [], panels: [] })
  })
  it('accepts ordered personal changes only within current dashboard grants', () => {
    const current = readLayout(member, false)
    const appearance = { accent: 'default', theme: 'system', menu: 'auto' }
    expect(applyLayoutPatch(member, current, { metrics: ['tasks', 'projects'] }).metrics).toEqual([
      'tasks',
      'projects',
    ])
    expect(() => applyLayoutPatch(member, current, { panels: ['sales'] })).toThrow()
    expect(() => applyLayoutPatch(member, current, { metrics: ['tasks', 'tasks'] })).toThrow()
    expect(() => applyLayoutPatch(member, current, { metrics: [], panels: [] })).toThrow()
    expect(() => pageInstructions({ appearance, layout: current }, member, 'Projects')).toThrow()
    const context = pageInstructions({ appearance, layout: current }, member, 'Overview')
    expect(context).toContain('"My task list"')
    expect(context).not.toContain('"Sales pipeline"')
  })
})

describe('Actionable workspace alerts', () => {
  it('lists only own overdue open tasks, oldest first and permission-visible', () => {
    const data = emptyWorkspace()
    const t = {
      id: 't1',
      title: 'My task',
      due: '2026-11-02',
      done: false,
      projectId: 'p',
      assigneeId: member.id,
      milestone: false,
    }
    data.tasks = [
      t,
      { ...t, id: 't2', title: 'Oldest', due: '2026-10-30' },
      { ...t, done: true },
      { ...t, due: '' },
      { ...t, due: '2026-11-03' },
      { ...t, assigneeId: admin.id },
    ]
    data.posts = [{ status: 'review' } as SocialPost]
    expect(workspaceAlerts(data, member, 5, '2026-11-03', time).map((r) => r.id)).toEqual([
      'task:t2',
      'task:t1',
    ])
    expect(
      workspaceAlerts(data, { ...member, access: ['Inbox', 'Social'] }, 1, '2026-11-03', time).map(
        (r) => r.section,
      ),
    ).toEqual(['Inbox', 'Social'])
  })
  it('summarizes only recent failed and uncertain deliveries', () => {
    const delivery = { status: 'uncertain', updatedAt: time, provider: 'twilio' as const }
    const alerts = deliveryAlerts(
      [
        delivery,
        { ...delivery, status: 'failed' },
        { ...delivery, status: 'sent' },
        { ...delivery, updatedAt: time - 8 * 86400000 },
      ],
      time,
    )
    expect(alerts.map((a) => a.title)).toEqual([
      '1 workflow delivery needs review',
      '1 workflow delivery failed',
    ])
    expect(alerts.every((a) => a.id === 'outbox' && a.section === 'Workflows')).toBe(true)
  })
  it('points to missing settings for active and scheduled work only', () => {
    const data = emptyWorkspace()
    data.posts = [
      { status: 'scheduled', provider: 'zernio' } as SocialPost,
      { status: 'draft', provider: 'adaptlypost' } as SocialPost,
    ]
    data.rules = [
      { enabled: true, provider: 'slack' },
      { enabled: true, provider: 'resend' },
      { enabled: false, provider: 'twilio' },
      { enabled: true, provider: 'resend' },
    ] as Rule[]
    expect(setupAlerts(data, { services }).map((a) => a.title)).toEqual([
      'Workflow sending is off',
      'Scheduled publishing is off',
      'Resend setup needed',
      'Zernio setup needed',
    ])
    expect(setupAlerts(data, {})).toEqual([])
  })
  it('distinguishes setup flags, unavailable reads, and pending authorization', () => {
    expect(providerState('cloudflare', { services })).toBe('Configured')
    expect(providerState('cloudflare', {})).toBe('Unavailable')
    expect(providerState('resend', { services })).toBe('Not set up')
    expect(providerState('google', { services, gmail: { client: true, oauth: false } })).toBe('Authorize')
    expect(providerState('gmail', { services, gmail: { client: true, oauth: true } })).toBe('OAuth in use')
  })
})
