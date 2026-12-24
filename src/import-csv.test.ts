import { describe, expect, it } from 'vitest'
import {
  analyzeCsv,
  assignTarget,
  Batcher,
  buildGuidePrompt,
  buildRow,
  checkMapping,
  clearCheckpoint,
  CsvParser,
  defaultMapping,
  detectDelimiter,
  exportInstructions,
  fromApiRow,
  loadCheckpoint,
  normalizeHeaders,
  normalizeMoney,
  normalizeTags,
  parseCsv,
  pipelinesFromStages,
  saveCheckpoint,
  sourceIdentity,
  streamCsv,
  MAX_BATCH_BYTES,
  type Checkpoint,
} from './import-csv'

it('maps Twenty People and Opportunity CSV exports for linked imports', () => {
  expect(defaultMapping(['Person ID', 'Name First Name', 'Name Last Name', 'Emails Primary Email'], 'contacts', 'twenty'))
    .toEqual({ 'Person ID': 'externalId', 'Name First Name': 'firstName', 'Name Last Name': 'lastName', 'Emails Primary Email': 'email' })
  expect(defaultMapping(['Opportunity ID', 'Name', 'Point of Contact ID', 'Stage', 'Amount'], 'deals', 'twenty'))
    .toEqual({ 'Opportunity ID': 'externalId', Name: 'title', 'Point of Contact ID': 'contactExternalId', Stage: 'stage', Amount: 'value' })
  expect(exportInstructions('twenty')).toContain('People and Opportunities')
})

/** Feed text through the parser in pieces of `size` characters. */
function chunked(text: string, size: number) {
  const p = new CsvParser(detectDelimiter(text))
  const out: string[][] = []
  for (let i = 0; i < text.length; i += size) out.push(...p.push(text.slice(i, i + size)))
  return [...out, ...p.end()]
}

describe('CsvParser', () => {
  it('parses quotes, escaped quotes, embedded delimiters and newlines', () => {
    const text = 'name,notes\r\n"Doe, Jane","Said ""hi""\nthen left"\r\nBob,plain\n'
    expect(parseCsv(text)).toEqual([
      ['name', 'notes'],
      ['Doe, Jane', 'Said "hi"\nthen left'],
      ['Bob', 'plain'],
    ])
  })
  it('gives identical results for every chunk size', () => {
    const text = '﻿a,b,c\r\n"1,1","2""2","3\r\n3"\r\n4,,6\r\n"",x,"y"'
    const whole = parseCsv(text)
    expect(whole[0]).toEqual(['a', 'b', 'c'])
    expect(whole.at(-1)).toEqual(['', 'x', 'y'])
    for (const size of [1, 2, 3, 5, 7, 64]) expect(chunked(text, size)).toEqual(whole)
  })
  it('skips blank lines and handles a missing trailing newline', () => {
    expect(parseCsv('a,b\n\n1,2\n,\n3,4')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ])
  })
  it('detects semicolon, tab and pipe delimiters', () => {
    expect(detectDelimiter('a;b;"c,d"\n1;2;3')).toBe(';')
    expect(detectDelimiter('a\tb\tc')).toBe('\t')
    expect(detectDelimiter('a|b|c')).toBe('|')
    expect(detectDelimiter('"x;y",b,c')).toBe(',')
    expect(parseCsv('a;b\n1,5;2')).toEqual([
      ['a', 'b'],
      ['1,5', '2'],
    ])
  })
  it('makes headers unique', () => {
    expect(normalizeHeaders(['Email', ' email ', '', 'Phone'])).toEqual([
      'Email',
      'email (2)',
      'Column 3',
      'Phone',
    ])
  })
})

describe('streamCsv', () => {
  it('streams a large file with resume skipping', async () => {
    const lines = ['Contact Id,First Name,Last Name,Email,Notes']
    for (let i = 0; i < 52_000; i++)
      lines.push(`c${i},First${i},Last,u${i}@example.test,"line one\nline ""two"""`)
    const blob = new Blob([lines.join('\r\n')])
    let count = 0
    let last
    for await (const rec of streamCsv(blob)) {
      count++
      last = rec
    }
    expect(count).toBe(52_000)
    expect(last?.index).toBe(51_999)
    expect(last?.values.Notes).toBe('line one\nline "two"')
    const resumed = []
    for await (const rec of streamCsv(blob, { skip: 51_998 })) resumed.push(rec.values['Contact Id'])
    expect(resumed).toEqual(['c51998', 'c51999'])
  })
  it('analyzes headers, samples, totals and stage labels', async () => {
    const csv =
      'Opportunity Name,Pipeline,Stage,Lead Value,Contact ID\nA,Sales,New,10,c1\nB,Sales,Won,20,c2\nC,Renewals,New,5,c3\nD,Sales,New,1,c4\n'
    const a = await analyzeCsv(new Blob([csv]), {
      sampleSize: 2,
      mapping: (h) => defaultMapping(h, 'deals', 'highlevel'),
    })
    expect(a.total).toBe(4)
    expect(a.sample).toHaveLength(2)
    expect(a.stages).toEqual([
      { pipeline: 'Sales', stages: ['New', 'Won'] },
      { pipeline: 'Renewals', stages: ['New'] },
    ])
    expect(pipelinesFromStages(a.stages)[0]).toEqual({
      id: 'Sales',
      name: 'Sales',
      stages: [
        { id: 'New', name: 'New' },
        { id: 'Won', name: 'Won' },
      ],
    })
  })
})

describe('mapping', () => {
  it('suggests contact defaults for a GoHighLevel export', () => {
    const headers = [
      'Contact Id',
      'First Name',
      'Last Name',
      'Business Name',
      'Phone',
      'Email',
      'Tags',
      'Created',
      'Last Activity',
      'Favorite Color',
      'DND',
    ]
    const m = defaultMapping(headers, 'contacts', 'highlevel')
    expect(m).toMatchObject({
      'Contact Id': 'externalId',
      'First Name': 'firstName',
      'Last Name': 'lastName',
      'Business Name': 'company',
      Phone: 'phone',
      Email: 'email',
      Tags: 'tags',
      Created: 'skip',
      'Last Activity': 'skip',
      'Favorite Color': 'custom',
      DND: 'skip',
    })
  })
  it('suggests deal defaults for HubSpot and Salesforce exports', () => {
    expect(
      defaultMapping(
        ['Record ID', 'Deal Name', 'Pipeline', 'Deal Stage', 'Amount', 'Create Date'],
        'deals',
        'hubspot',
      ),
    ).toEqual({
      'Record ID': 'externalId',
      'Deal Name': 'title',
      Pipeline: 'pipeline',
      'Deal Stage': 'stage',
      Amount: 'value',
      'Create Date': 'skip',
    })
    const sf = defaultMapping(
      ['Opportunity ID', 'Opportunity Name', 'Contact ID', 'Stage', 'Amount', 'Account Name'],
      'deals',
      'salesforce',
    )
    expect(sf['Contact ID']).toBe('contactExternalId')
    expect(sf['Opportunity ID']).toBe('externalId')
    expect(sf['Account Name']).toBe('skip')
  })
  it('does not let opt-out columns take the email slot', () => {
    const m = defaultMapping(['Email Opt Out', 'Email'], 'contacts', 'salesforce')
    expect(m).toEqual({ 'Email Opt Out': 'skip', Email: 'email' })
  })
  it('moves single-use targets when reassigned', () => {
    const m = assignTarget({ A: 'email', B: 'custom' }, 'B', 'email')
    expect(m).toEqual({ A: 'skip', B: 'email' })
    expect(assignTarget({ A: 'tags' }, 'B', 'tags')).toEqual({ A: 'tags', B: 'tags' })
  })
  it('reports blocking problems and warnings', () => {
    expect(checkMapping({ A: 'custom' }, 'contacts').ok).toBe(false)
    const deals = checkMapping({ A: 'title' }, 'deals')
    expect(deals.ok).toBe(true)
    expect(deals.warnings.length).toBe(2)
  })
})

describe('rows', () => {
  it('builds contact rows with names, tags, custom fields and notes', () => {
    const mapping = defaultMapping(
      ['Contact Id', 'First Name', 'Last Name', 'Email', 'Tags', 'Shoe Size', 'Phone'],
      'contacts',
      'highlevel',
    )
    const row = buildRow(
      {
        'Contact Id': ' c1 ',
        'First Name': 'Ada',
        'Last Name': 'Lovelace',
        Email: 'ADA@Example.test',
        Tags: 'vip; Lead,vip',
        'Shoe Size': '7',
        Phone: '',
      },
      mapping,
      'contacts',
    )
    expect(row).toEqual({
      externalId: 'c1',
      name: 'Ada Lovelace',
      email: 'ada@example.test',
      tags: 'vip, Lead',
      customFields: { 'Shoe Size': '7' },
    })
    expect(buildRow({ 'Contact Id': '', 'First Name': ' ' }, mapping, 'contacts')).toBeUndefined()
  })
  it('ignores contact-only targets on deals', () => {
    expect(buildRow({ A: 'Deal', B: 'x' }, { A: 'title', B: 'custom' }, 'deals')).toEqual({ title: 'Deal' })
  })
  it('normalizes money and tags', () => {
    expect(normalizeMoney('$1,234.50')).toBe('1234.5')
    expect(normalizeMoney('1.234,50 €')).toBe('1234.5')
    expect(normalizeMoney('(200)')).toBe('-200')
    expect(normalizeMoney('1,000,000')).toBe('1000000')
    expect(normalizeMoney('n/a')).toBe('')
    expect(normalizeTags('["a","b","A"]')).toBe('a, b')
  })
  it('converts API rows and keeps extra contact fields when asked', () => {
    expect(
      fromApiRow(
        {
          externalId: 'h1',
          name: 'Ann',
          company: '',
          source: 'Web',
          tags: 'x;y',
          firstName: 'Ann',
          ownerId: 'u1',
          dateAdded: '2024',
        },
        'contacts',
        true,
      ),
    ).toEqual({
      externalId: 'h1',
      name: 'Ann',
      tags: 'x, y',
      customFields: { source: 'Web' },
    })
    expect(fromApiRow({ externalId: 'd1', title: 'T', value: '$5', other: 'z' }, 'deals', true)).toEqual({
      externalId: 'd1',
      title: 'T',
      value: '5',
    })
  })
})

describe('Batcher', () => {
  it('splits at 200 rows', () => {
    const b = new Batcher<{ n: number }>()
    const batches = []
    for (let i = 0; i < 450; i++) {
      const full = b.add({ n: i }, i)
      if (full) batches.push(full)
    }
    batches.push(b.take())
    expect(batches.map((x) => x.rows.length)).toEqual([200, 200, 50])
    expect(batches[1].sources[0]).toBe(200)
  })
  it('splits by request size', () => {
    const b = new Batcher<{ notes: string }>()
    const big = { notes: 'x'.repeat(9_000) }
    const sizes = []
    for (let i = 0; i < 120; i++) {
      const full = b.add(big, i)
      if (full) sizes.push(full.rows.length)
    }
    expect(sizes[0]).toBeLessThan(60)
    expect(sizes[0] * 9_000).toBeLessThan(MAX_BATCH_BYTES)
  })
  it('reserves room for the pipelines payload', () => {
    const b = new Batcher<{ notes: string }>()
    b.reserve(MAX_BATCH_BYTES - 25_000)
    let first
    for (let i = 0; i < 10 && !first; i++) first = b.add({ notes: 'y'.repeat(9_000) }, i)
    expect(first?.rows.length).toBe(2)
  })
})

describe('privacy and identity', () => {
  it('builds a guide prompt from labels and goals only', () => {
    const prompt = buildGuidePrompt({
      system: 'other',
      customName: 'Pipedrive',
      method: 'csv',
      entities: ['contacts', 'deals'],
      columns: { contacts: ['Name', 'Email'], deals: ['Title', 'Stage'] },
      stages: [{ pipeline: 'Sales', stages: ['New', 'Won'] }],
      workflows: 'Welcome email when a lead arrives',
      goals: 'Simpler pipeline',
    })
    expect(prompt).toContain('from Pipedrive')
    expect(prompt).toContain('Contact CSV column names: Name | Email')
    expect(prompt).toContain('Sales: New > Won')
    expect(prompt).toContain('Welcome email when a lead arrives')
    expect(prompt).toContain('does not trigger automations')
    expect(prompt).not.toMatch(/@example/)
  })
  it('derives stable source identities', () => {
    expect(sourceIdentity('highlevel')).toBe('highlevel')
    expect(sourceIdentity('other', '  Zoho CRM! ')).toBe('other:zoho-crm')
    expect(sourceIdentity('other', 'x'.repeat(200))).toHaveLength(80)
  })
  it('stores and restores a checkpoint', () => {
    const mem = new Map<string, string>()
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    }
    const c: Checkpoint = {
      v: 1,
      system: 'hubspot',
      source: 'hubspot',
      method: 'api',
      entities: ['contacts'],
      pipelinesApproved: false,
      keepExtras: true,
      progress: {
        contacts: {
          runId: 'r',
          batch: 3,
          offset: 0,
          cursor: 'abc',
          done: false,
          imported: 1,
          skipped: 0,
          invalid: 0,
        },
      },
      updatedAt: '',
    }
    saveCheckpoint(c, store)
    saveCheckpoint(
      { ...c, method: 'csv', source: 'contact-csv', csvOptions: { list: 'Members', tags: 'new' } },
      store,
    )
    expect(loadCheckpoint(store, true)?.csvOptions?.list).toBe('Members')
    clearCheckpoint(store, true)
    expect(loadCheckpoint(store, true)).toBeUndefined()
    expect(loadCheckpoint(store)?.progress.contacts?.cursor).toBe('abc')
    expect([...mem.values()][0]).not.toMatch(/key/i)
  })
})
