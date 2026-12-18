import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { beforeAll, afterAll, expect, it } from 'vitest'

// Use real workerd SQL statements and transactionSync. This test Worker is bundled
// in memory and reachable only via Miniflare's dispatchFetch.
let worker
const main = `
import {demoDB,demoFiles} from './hosted-demo/storage.mjs'
import {HttpError} from './worker/http.ts'
export class StorageCheck {
 constructor(ctx){
   this.db=demoDB(ctx.storage)
   this.files=demoFiles(ctx.storage)
   ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS example(id INTEGER PRIMARY KEY, name TEXT UNIQUE)')
 }
 async fetch(request) {
   try{
     const {action,key,size,range}=await request.json()
     const {db,files}=this
     if(action==='db'){
       const insert=db.prepare('INSERT INTO example(name) VALUES (?)')
       const one=await insert.bind('first').run()
       const two=await db.prepare('INSERT INTO example(name) VALUES (?) RETURNING id').bind('second').first('id')
       const changes=await db.prepare('UPDATE example SET name=? WHERE id=?').bind('updated',1).run()
       const missing=await db.prepare('SELECT name FROM example WHERE id=999').first()
       const skipped=await db.prepare('UPDATE example SET name=? WHERE id=?').bind('skipped',999).run()
       const batch=await db.batch([insert.bind('third'),db.prepare('SELECT id,name FROM example ORDER BY id')])
       let failed=false
       try {await db.batch([insert.bind('fourth'),insert.bind('third')])}catch{failed=true}
       const all=await db.prepare('SELECT name FROM example ORDER BY id').all()
       return Response.json({one,two,changes,missing,skipped,batch,failed,all})
     }
     if(action==='put')return Response.json(await files.put(key,new Blob([new Uint8Array(size)])))
     if(action==='bytes')return Response.json(await files.put(key,new Uint8Array([0,10,20,30,40,50]).subarray(1,5)))
     if(action==='buffer')return Response.json(await files.put(key,new Uint8Array([99,88]).buffer))
     if(action==='stream')return Response.json(await files.put(key,new Blob([new Uint8Array(size)]).stream()))
     if(action==='delete'){await files.delete(key);return Response.json(true)}
     const file=await files.get(key,{range})
     if(!file)return Response.json(null)
     const array=await new Response(file.body).arrayBuffer()
     return Response.json({httpEtag:file.httpEtag,size:file.size,length:array.byteLength,bytes:[...new Uint8Array(array).slice(0,8)]})
   }catch(e){return Response.json({code:e instanceof HttpError?e.status:500,error:e.message})}
 }
}
export default {fetch(request,env){const ns=env.DEMO;return ns.get(ns.idFromName(new URL(request.url).pathname)).fetch(request)}}
`
beforeAll(async () => {
  const result = await build({
    stdin: { contents: main, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: 'esm',
  })
  worker = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'demo-storage-test',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: result.outputFiles[0].text } },
          },
          exports: { StorageCheck: { type: 'durable-object', storage: 'sqlite' } },
          env: { DEMO: { type: 'durable-object', worker: 'demo-storage-test', exportName: 'StorageCheck' } },
        },
      },
    ],
  })
}, 20000)
afterAll(async () => {
  await worker?.dispose()
})
async function call(tenant, action, key = '', extra = {}) {
  const response = await worker.dispatchFetch('https://test.example/' + tenant, {
    method: 'POST',
    body: JSON.stringify({ action, key, ...extra }),
  })
  return response.json()
}
it('counts affected records separately from index writes and rolls back failed batches', async () => {
  const result = await call('db', 'db')
  expect(result).toMatchObject({
    one: { success: true, results: [], meta: { changes: 1, last_row_id: 1 } },
    two: 2,
    changes: { meta: { changes: 1 } },
    skipped: { meta: { changes: 0 } },
    missing: null,
    failed: true,
    all: { results: [{ name: 'updated' }, { name: 'second' }, { name: 'third' }] },
  })
  expect(result.batch[1].results).toEqual([
    { id: 1, name: 'updated' },
    { id: 2, name: 'second' },
    { id: 3, name: 'third' },
  ])
})
it('returns exact ranges, distinct entity tags, isolated tenants and idempotent deletes', async () => {
  const first = await call('a', 'bytes', 'workspace/1')
  expect(first).toMatchObject({ size: 4 })
  expect(await call('b', 'get', 'workspace/1')).toBeNull()
  expect(await call('a', 'get', 'workspace/1', { range: { offset: 1, length: 2 } })).toEqual({
    httpEtag: first.httpEtag,
    size: 4,
    length: 2,
    bytes: [20, 30],
  })
  const second = await call('a', 'buffer', 'workspace/1')
  expect(second.httpEtag).not.toBe(first.httpEtag)
  expect(await call('a', 'get', 'workspace/1')).toMatchObject({ bytes: [99, 88] })
  await call('a', 'delete', 'workspace/1')
  await call('a', 'delete', 'workspace/1')
  expect(await call('a', 'get', 'workspace/1')).toBeNull()
})
it('limits individual and combined blob sizes while preserving the previous data on failure', async () => {
  const cap = 1024 * 1024
  expect(await call('c', 'put', 'large', { size: cap + 1 })).toMatchObject({ code: 413 })
  expect(await call('c', 'stream', 'large', { size: cap + 1 })).toMatchObject({ code: 413 })
  for (let i = 0; i < 8; i++)
    expect(await call('c', 'put', String(i), { size: cap })).toMatchObject({ size: cap })
  expect(await call('c', 'get', '0')).toMatchObject({ size: cap, length: cap })
  expect(await call('c', 'put', '9', { size: 1 })).toMatchObject({ code: 413 })
  expect(await call('c', 'get', '9')).toBeNull()
  expect(await call('c', 'buffer', '0')).toMatchObject({ size: 2 })
  expect(await call('c', 'stream', '9', { size: cap - 2 })).toMatchObject({ size: cap - 2 })
  expect(await call('c', 'bytes', '0')).toMatchObject({ code: 413 })
  expect(await call('c', 'get', '0')).toMatchObject({ bytes: [99, 88] })
  await call('c', 'delete', '1')
  expect(await call('c', 'put', '10', { size: cap })).toMatchObject({ size: cap })
}, 20000)
