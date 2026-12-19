import { describe, expect, it } from 'vitest'
import { sample } from '../src/demo'
import { type Section } from '../src/model'
import { workspaceSearch } from '../src/workspace-search'
import { canAccess, scopeWorkspace } from './access'

function fixture() {
  const data = sample().workspace
  data.contacts[0].phone = '+1 202 555 0137'
  data.files.push({
    id: 'f1',
    name: 'Invoice.xlsx',
    type: 'application/octet-stream',
    size: 100,
    ownerId: 'administrator',
    shared: false,
    createdAt: '2026-12-01T00:00:00Z',
  })
  const pages = [{ label: 'Payments', section: 'Payments' as const }]
  const search = (term: string, can: (section: Section) => boolean = () => true) =>
    workspaceSearch(data, term, can, pages)
  return { data, search }
}

describe('workspace search', () => {
  it('offers the operations shortcut only to admins who enabled it independently', () => {
    const { data } = fixture()
    const search = (admin: boolean, reports: boolean, operations: boolean) =>
      workspaceSearch(data, 'operations center', () => admin, [], reports, operations)
    expect(search(true, true, false)).toEqual([])
    expect(search(false, true, true)).toEqual([])
    expect(search(true, false, true)).toMatchObject([{ overlay: 'operations' }])
    expect(search(true, true, true)).toMatchObject([{ overlay: 'operations' }])
  })
  it('normalizes email and telephone searches and never treats the Deal badge as a title', () => {
    const { search } = fixture()
    for (const term of [' MAYA@EXAMPLE.COM ', '2025550137', '(202) 555-0137', 'northline studio']) {
      expect(search(term)).toMatchObject([{ section: 'Contacts', id: 'c0' }])
    }
    expect(search('deal').filter((item) => 'section' in item)).toEqual([])
    expect(search('new deal')).toMatchObject([{ overlay: 'deal' }])
    expect(search('csv')).toMatchObject([{ overlay: 'import' }])
    expect(search('csv', (s) => s !== 'Settings')).toEqual([])
    expect(search('Brand workshop')).toMatchObject([{ section: 'Pipeline', id: 'd0' }])
  })

  it('returns real page and shortcut matches and lets the view paginate all results', () => {
    const { data, search } = fixture()
    for (const term of ['docx', 'codex', 'ai studio', 'website', 'payments'])
      expect(search(term)).toHaveLength(1)
    expect(search('xlsx')).toMatchObject([{ id: 'xlsx' }, { id: 'f1' }])
    data.contacts.push(...data.contacts.map((c) => ({ ...c, id: 'next-' + c.id })))
    expect(search('@example.com')).toHaveLength(22)
    expect(search('not present')).toEqual([])
  })

  it('targets a project, task, event, payment or file by ID without exposing private file contents', () => {
    const { search } = fixture()
    expect(search('Lightwell partnership')).toMatchObject([{ section: 'Projects', id: 'pr2' }])
    expect(search('sponsor deck')).toMatchObject([{ section: 'Projects', id: 'task:t2' }])
    expect(search('Team standup')).toMatchObject([{ section: 'Calendar', id: 'e0' }])
    expect(search('Invoice.xlsx')).toMatchObject([{ section: 'Files', id: 'f1' }])
    expect(search('pay1')).toMatchObject([{ section: 'Payments', id: 'pay1' }])
  })

  it('searches the scoped snapshot, hides restricted shortcuts and does not leak deal titles via payments', () => {
    const { data, search } = fixture()
    const me = data.members[1]
    me.access = ['Files', 'Projects']
    const scoped = scopeWorkspace(data, me)
    for (const term of ['codex', 'site', 'maya', 'team standup', 'invoice', 'sponsor deck', 'pay1']) {
      expect(workspaceSearch(scoped, term, (section) => canAccess(me, section), [])).toEqual([])
    }
    expect(search('Product launch', (section) => section === 'Payments')).toEqual([])
    expect(search('pay1', (section) => section === 'Payments')).toMatchObject([{ label: 'Payment' }])
  })
})
