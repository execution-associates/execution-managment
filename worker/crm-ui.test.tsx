import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import ContactSelect from '../src/ContactSelect'
import {
  buildTimeline,
  contactMatches,
  contactsUrl,
  dealsUrl,
  fieldsFromRows,
  finishContact,
  localDetail,
  mergeById,
  normalizeTags,
  stageIsPartial,
  stageTotals,
  tagList,
  type CrmContact,
} from '../src/crm-data'
import { sample } from '../src/demo'
import type { Deal, Stage } from '../src/model'

const contact = (over: Partial<CrmContact> = {}): CrmContact => ({
  id: 'c1',
  name: 'Dana Park',
  company: 'Northwind Museum',
  email: 'dana@example.org',
  phone: '+1 202 555 0137',
  notes: '',
  smsConsent: false,
  emailConsent: true,
  ...over,
})
const deal = (over: Partial<Deal> = {}): Deal => ({
  id: 'd1',
  title: 'Harbor website',
  contactId: 'c1',
  stageId: 's1',
  value: 1000,
  ownerId: 'm1',
  updatedAt: '2026-12-01T10:00:00Z',
  notes: '',
  ...over,
})
const stage: Stage = { id: 's1', name: 'Quoted', pipelineId: 'p1', color: '#000', outcome: 'open' }

describe('paged requests', () => {
  it('encodes search text and paging for contacts and deals', () => {
    expect(contactsUrl('a&b c', 100)).toBe('contacts?q=a%26b%20c&offset=100&limit=50')
    expect(dealsUrl('s 1', '', 0, 20)).toBe('deals?stageId=s%201&q=&offset=0&limit=20')
  })
  it('merges by id keeping the first copy', () => {
    const merged = mergeById([contact({ name: 'New' })], [contact({ name: 'Old' }), contact({ id: 'c2' })])
    expect(merged.map((c) => c.name)).toEqual(['New', 'Dana Park'])
  })
})

describe('contact fields', () => {
  it('normalizes tags and ignores blanks and case duplicates', () => {
    expect(tagList(' VIP, newsletter;vip ,, ')).toEqual(['VIP', 'newsletter'])
    expect(normalizeTags('a,  b ,a')).toBe('a, b')
  })
  it('drops blank custom field names and keeps the last duplicate', () => {
    expect(
      fieldsFromRows([
        { key: ' Birthday ', value: 'May 4' },
        { key: '', value: 'x' },
        { key: 'Birthday', value: 'May 5' },
      ]),
    ).toEqual({ Birthday: 'May 5' })
  })
  it('does not add fields a contact never had, but clears ones it did', () => {
    const plain = finishContact(contact(), [], contact())
    expect('tags' in plain).toBe(false)
    expect('customFields' in plain).toBe(false)
    const had = contact({ tags: 'vip', customFields: { a: '1' } })
    const cleared = finishContact({ ...had, tags: ' ' }, [], had)
    expect(cleared.tags).toBe('')
    expect(cleared.customFields).toEqual({})
    expect(finishContact({ ...had, tags: 'x,y' }, [{ key: 'a', value: '2' }], had)).toMatchObject({
      tags: 'x, y',
      customFields: { a: '2' },
    })
  })
  it('searches name, company, email, tags and formatted phone numbers', () => {
    const c = contact({ tags: 'vip' })
    for (const q of ['dana', 'northwind', 'EXAMPLE.org', 'vip', '(202) 555-0137', '555 0137'])
      expect(contactMatches(c, q)).toBe(true)
    expect(contactMatches(c, 'remy')).toBe(false)
    expect(contactMatches(c, '99')).toBe(false)
  })
})

describe('pipeline totals', () => {
  it('prefers server totals and detects stages the snapshot only partly carries', () => {
    const local = [deal(), deal({ id: 'd2', value: 500 })]
    expect(stageTotals('s1', local)).toEqual({ count: 2, value: 1500 })
    expect(stageTotals('s1', local, { s1: { count: 40, value: 99000 } })).toEqual({ count: 40, value: 99000 })
    expect(stageIsPartial(stage, local, { s1: { count: 40, value: 1 } })).toBe(true)
    expect(stageIsPartial(stage, local, { s1: { count: 2, value: 1 } })).toBe(false)
    expect(stageIsPartial(stage, local)).toBe(false)
  })
})

describe('contact timeline', () => {
  it('combines deals, payments, messages and server events newest first without duplicates', () => {
    const items = buildTimeline(
      {
        deals: [deal()],
        payments: [
          { id: 'p1', dealId: 'd1', amount: 250, status: 'paid', url: '', createdAt: '2026-12-03T10:00:00Z' },
        ],
        messages: [
          {
            id: 'm1',
            memberId: 'a',
            channel: 'sms',
            from: '+12025550137',
            to: 'me',
            subject: '',
            body: 'Can we move to Friday?',
            createdAt: '2026-12-04T09:00:00Z',
            read: true,
            fileIds: [],
          },
        ],
        activity: [
          { at: '2026-12-05T12:00:00Z', kind: 'booking', text: 'Booked a studio tour' },
          { at: '2026-12-05T12:00:00Z', kind: 'booking', text: 'Booked a studio tour' },
          { at: '2026-12-02T08:00:00Z', kind: 'call.answered', text: 'Call answered (4 min)' },
        ],
      },
      [stage],
    )
    expect(items.map((i) => i.kind)).toEqual(['booking', 'sms', 'payment', 'call', 'deal'])
    expect(items[2]).toMatchObject({ title: 'Payment paid', detail: 'Harbor website', amount: 250 })
    expect(items[4]).toMatchObject({ detail: 'Quoted', dealId: 'd1' })
    expect(items[1].title).toBe('Received: Can we move to Friday?')
  })
  it('derives the same detail from a local sample workspace', () => {
    const data = sample().workspace
    const c = data.contacts.find((x) => data.deals.some((d) => d.contactId === x.id))!
    const detail = localDetail(data, c)
    expect(detail.deals.length).toBeGreaterThan(0)
    expect(buildTimeline(detail, data.stages).length).toBeGreaterThanOrEqual(detail.deals.length)
  })
})

describe('ContactSelect', () => {
  const data = { contacts: [contact(), contact({ id: 'c2', name: 'Remy Torres', company: '' })] }
  it('renders the empty choice, local contacts and keeps an unloaded linked contact selected', () => {
    const html = renderToStaticMarkup(
      <ContactSelect
        data={data}
        demo
        value=""
        onChange={() => undefined}
        label="Contact"
        empty="Unassigned"
      />,
    )
    expect(html).toContain('<option value="" selected="">Unassigned</option>')
    expect(html).toContain('>Dana Park</option>')
    const duplicate = renderToStaticMarkup(
      <ContactSelect
        data={{ contacts: [contact(), contact({ id: 'c3', email: 'another@example.com' })] }}
        demo
        value=""
        onChange={() => undefined}
      />,
    )
    expect(duplicate).toContain('Dana Park · another@example.com')
    expect(html).toContain('Remy Torres')
    expect(html).not.toContain('type="search"')
    const linked = renderToStaticMarkup(
      <ContactSelect
        data={data}
        demo={false}
        value="old"
        contact={contact({ id: 'old', name: 'Old Friend' })}
        onChange={() => undefined}
      />,
    )
    expect(linked).toContain('Old Friend')
    expect(linked).not.toContain('Linked contact')
    const unknown = renderToStaticMarkup(
      <ContactSelect data={data} demo value="gone" onChange={() => undefined} />,
    )
    expect(unknown).toContain('Linked contact')
  })
  it('offers a search box once the snapshot is large enough to be partial', () => {
    const many = {
      contacts: Array.from({ length: 30 }, (_, i) => contact({ id: 'x' + i, name: 'Person ' + i })),
    }
    const html = renderToStaticMarkup(
      <ContactSelect data={many} demo={false} value="" onChange={() => undefined} />,
    )
    expect(html).toContain('aria-label="Find contact"')
  })
})
