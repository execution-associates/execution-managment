import { it, expect, vi } from 'vitest'
import { exportRecords } from '../scripts/crm-export.mjs'
import { parseCsv } from '../src/import-csv'
const source = 'https://source.example/people'
const plan = {
  fields: { 'Contact ID': 'id', Email: 'attributes.email' },
  rows: 'data',
  paging: { type: 'cursor', param: 'after', next: 'page.cursor' },
}
it('maps a custom paged JSON feed to CSV without disclosing the secret', async () => {
  const out = []
  const send = vi.fn(async (url) =>
    Response.json(
      url === source
        ? { data: [{ id: 'a,1', attributes: { email: 'one@example.org' } }], page: { cursor: 'more' } }
        : { data: [{ id: '2' }] },
    ),
  )
  expect(await exportRecords(plan, source, 'private', (s) => out.push(s), send)).toBe(2)
  expect(parseCsv(out.join(''))).toEqual([
    ['Contact ID', 'Email'],
    ['a,1', 'one@example.org'],
    ['2', ''],
  ])
  expect(send).toHaveBeenLastCalledWith(
    source + '?after=more',
    expect.objectContaining({
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer private' },
    }),
  )
})
it('pins the endpoint, refuses unencrypted URLs, and stops on repeated pages', async () => {
  const send = vi.fn(async () =>
    Response.json({ data: [{ id: 'one' }], page: { cursor: 'https://other.example/' } }),
  )
  const run = (url, config = plan) => exportRecords(config, url, 'private', () => {}, send)
  await expect(run('http://source.example')).rejects.toThrow('HTTPS')
  await expect(run(source)).rejects.toThrow('cursor')
  expect(send).toHaveBeenCalledTimes(1)
  await expect(run(source, { ...plan, paging: { type: 'offset', param: 'skip' } })).rejects.toThrow(
    'repeated',
  )
})
