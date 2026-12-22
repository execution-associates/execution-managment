import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { testDatabase } from './mail-fixture'
import { contactLists } from './contact-lists'
import { emptyFilters } from '../src/contact-filters'

it('filters the entire directory, keeps snapshots stable and upgrades existing lists intact', async () => {
  const db = new DatabaseSync(':memory:')
  const env = { DB: testDatabase(db) }
  const migration = (name) => readFileSync(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8')
  const lists = migration('0040_contact_lists')
  const request = async (body, member = 'owner') =>
    (
      await contactLists(
        new Request('https://crm.example.org/api/contact-lists', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        env,
        { member: { id: member, active: true, role: 'member', access: ['Contacts'] } },
      )
    ).json()
  const filters = {
    ...emptyFilters,
    list: 'list:west',
    rules: [{ field: 'phone', op: 'starts', value: '949' }],
  }
  const list = (id, offset = 0) =>
    request({ action: 'query', filters: { ...emptyFilters, list: id }, offset })
  try {
    db.exec(migration('0022_crm_records').split('CREATE TABLE crm_deals')[0])
    db.exec(lists)
    db.exec(
      "WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<50500) INSERT INTO crm_contacts(id,data,updated) SELECT 'p'||n,json_object('id','p'||n,'name','Person '||n,'company','','phone',CASE WHEN n%2=0 THEN '+1 (949) 555-0101' ELSE '2125550101' END,'tags',CASE WHEN n<=50000 THEN 'list:west, Prospect' ELSE 'list:western' END),'today' FROM ids",
    )
    const result = await request({ action: 'query', filters, offset: 24950 })
    expect(result.total).toBe(25000)
    expect(result.contacts).toHaveLength(50)
    expect(result.contacts.at(-1).id).toBe('p2')
    const smart = await request({ action: 'create', kind: 'smart', name: 'Dynamic', filters })
    const snapshot = await request({ action: 'create', kind: 'snapshot', name: 'Today', filters })
    db.exec(lists)
    db.exec("UPDATE crm_contacts SET data=json_set(data,'$.phone','') WHERE id='p2'")
    expect((await list(smart.id)).total).toBe(24999)
    expect((await list(snapshot.id)).total).toBe(25000)
    await expect(request({ action: 'delete', id: snapshot.id }, 'another')).rejects.toMatchObject({
      status: 403,
    })
    await request({ action: 'delete', id: snapshot.id })
    expect(db.prepare('SELECT count(*) n FROM crm_contacts').get().n).toBe(50500)
    expect(db.prepare('SELECT count(*) n FROM crm_contact_list_members').get().n).toBe(0)
  } finally {
    db.close()
  }
}, 30000)
