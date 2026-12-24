import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { beforeEach, afterEach, expect, it } from 'vitest'
import { testDatabase } from './mail-fixture'
import { teamViews } from './team-views'
import { defaultLayout } from '../src/record-views'
import { viewColumns } from '../src/view-columns'
import { detailLayout } from '../src/collections-ui/DetailLayout'

let db
const admin = {
  member: { id: 'owner', role: 'admin', active: true, access: [] },
  state: { revision: 1 },
  sessionHash: 'abc',
}
const colleague = {
  ...admin,
  member: { id: 'colleague', role: 'member', active: true, access: ['Contacts'] },
}
const layout = { ...defaultLayout(viewColumns.Contacts), name: 'By company', group: 'company' }
function call(auth, body, area = 'Contacts') {
  const req = new Request(
    'https://crm.example/api/team-views?area=' + area,
    body
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ area, ...body }),
        }
      : {},
  )
  return teamViews(req, { DB: testDatabase(db) }, auth).then((response) => response.json())
}
beforeEach(() => {
  db = new DatabaseSync(':memory:')
  for (const name of ['0001_core', '0053_team_views'])
    db.exec(readFileSync(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8'))
  db.exec(
    "INSERT INTO workspace_state VALUES(1,'{}',1,'x','now'); INSERT INTO member_sessions VALUES('abc','owner','a@example.test','now','2999-01-01',NULL)",
  )
})
afterEach(() => db.close())
it('drops obsolete and restricted field IDs and keeps new fields visible', () => {
  expect(
    detailLayout({ order: ['fee', 'old', 'fee', 'hidden'], hidden: ['fee', 'hidden'] }, ['due', 'fee']),
  ).toEqual({ order: ['fee', 'due'], hidden: ['fee'] })
})
it('shares just the layout with authorized teammates and removes it by ID', async () => {
  const { id } = await call(admin, {
    layout: { ...layout, records: ['private'], order: [...layout.order, 'private'] },
  })
  expect(await call(colleague)).toEqual({ views: [{ id, layout }] })
  expect(await call(admin, null, 'Pipeline')).toEqual({ views: [] })
  await expect(call(colleague, null, 'Projects')).rejects.toMatchObject({ status: 403 })
  await expect(call(colleague, { remove: id })).rejects.toMatchObject({ status: 403 })
  await call(admin, { remove: id })
  expect(await call(colleague)).toEqual({ views: [] })
})
it('rejects stale, revoked and unauthorized publishers', async () => {
  await expect(call(colleague, { layout })).rejects.toMatchObject({ status: 403 })
  await expect(call({ ...admin, state: { revision: 0 } }, { layout })).rejects.toMatchObject({ status: 409 })
  await call(admin, { layout })
  await expect(call(admin, { layout: { ...layout, name: 'BY COMPANY' } })).rejects.toMatchObject({
    status: 409,
  })
  db.exec("UPDATE member_sessions SET revoked_at='now'")
  await expect(call(admin, { layout: { ...layout, name: 'Stale' } })).rejects.toMatchObject({ status: 409 })
  expect((await call(colleague)).views).toHaveLength(1)
})
