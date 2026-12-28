import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDatabase} from '../vm/storage.mjs'
import {importSourceRoute,importSourceSetup} from './import-sources'

// All provider traffic is mocked. These tests never reach the network.
const ghl='https://services.leadconnectorhq.com'
const hub='https://api.hubapi.com'
const origin='https://office.example.org'
const ghlKey=crypto.randomUUID()
const hubKey=crypto.randomUUID()
const location='AbC123xyzLOCATION01'
let directory,env,calls,routes
const admin={member:{role:'admin'},state:{},sessionHash:'x'}
const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json',...headers}})
function post(body,{auth=admin,headers={},method='POST',path='/api/import/source',e=env}={}){
 return importSourceRoute(new Request(origin+path,{method,headers:{'Content-Type':'application/json',...headers},body:method==='GET'?undefined:JSON.stringify(body)}),e,auth)
}
const failure=async(promise)=>{try{await promise}catch(error){return error}throw new Error('expected a rejection')}
const stored=async()=>JSON.stringify(await env.DB.prepare('SELECT * FROM provider_credentials').all())

beforeEach(()=>{
 directory=mkdtempSync(join(tmpdir(),'em-import-'))
 env={DB:openDatabase(directory),CREDENTIALS_KEY:crypto.randomUUID()+crypto.randomUUID()}
 calls=[];routes={}
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
  const u=new URL(url)
  calls.push({url:String(url),path:u.pathname,query:u.searchParams,init,body:init.body?JSON.parse(init.body):undefined})
  const route=routes[init.method+' '+u.origin+u.pathname]
  if(!route)throw new Error('unexpected request '+init.method+' '+url)
  return route(init,u)
 }))
})
afterEach(()=>{vi.unstubAllGlobals();env.DB.close();rmSync(directory,{recursive:true,force:true})})

const twenty='https://api.twenty.com'
const twentyKey='twenty-fixture-key-only'
const personId='01922e62-e666-7bfd-80ce-757dce1022dd'
const dealId='01922e62-e666-7bfd-80ce-757dce1022ee'
const twentyAfter=btoa(JSON.stringify({id:personId}))
const twentyPage=(collection,rows,hasNextPage=false,endCursor=null)=>json({
 data:{[collection]:rows},pageInfo:{hasNextPage,endCursor},
 nextPageUrl:'https://unexpected.example/path',
})
const twentyRequest=(action,body={})=>post({source:'twenty',action,...body})

it('imports Twenty People and Opportunities using stable, entity-specific REST cursors',async()=>{
 const person={id:personId,name:{firstName:'Ada',lastName:'Lovelace'},emails:{primaryEmail:'ada@example.com'},
  phones:{primaryPhoneCallingCode:'+44',primaryPhoneNumber:'12345678'}}
 routes['GET '+twenty+'/rest/people']=(_,u)=>u.searchParams.has('starting_after')
  ?twentyPage('people',[])
  :twentyPage('people',[person],true,twentyAfter)
 routes['GET '+twenty+'/rest/opportunities']=()=>twentyPage('opportunities',[
  {id:dealId,name:'Pilot',pointOfContactId:personId,stage:'PROPOSAL',amount:{amountMicros:'125500000',currencyCode:'GBP'}},
 ])
 expect(await (await twentyRequest('connect',{key:twentyKey})).json()).toEqual({connected:true,twentyOrigin:twenty})
 expect(calls[0].query.get('limit')).toBe('1')
 expect(calls[0].init.headers.Authorization).toBe('Bearer '+twentyKey)
 expect(calls[0].init.redirect).toBe('error')
 expect(await stored()).not.toContain(twentyKey)
 const first=await (await twentyRequest('page')).json()
 expect(first.rows[0]).toMatchObject({externalId:personId,name:'Ada Lovelace',phone:'+4412345678',email:'ada@example.com'})
 expect(calls[1].query.get('order_by')).toBe('id[AscNullsLast]')
 expect(await (await twentyRequest('page',{cursor:first.next})).json()).toEqual({rows:[]})
 expect(calls[2].query.get('starting_after')).toBe(twentyAfter)
 expect((await twentyRequest('page',{entity:'deals',cursor:first.next})).status).toBe(400)
 expect(calls).toHaveLength(3)
 const deals=await (await twentyRequest('page',{entity:'deals'})).json()
 expect(deals.rows[0]).toMatchObject({
  externalId:dealId,contactExternalId:personId,stage:'Proposal',value:'125.500000',currencyCode:'GBP',
 })
 const {pipelines}=await (await twentyRequest('pipelines')).json()
 expect(pipelines[0].name).toBe(deals.rows[0].pipeline)
 expect(pipelines[0].stages).toContainEqual({id:'PROPOSAL',name:'Proposal'})
 routes['GET '+twenty+'/rest/people']=()=>twentyPage('people',[person],true,twentyAfter)
 expect((await twentyRequest('page',{cursor:first.next})).status).toBe(502)
})

it('restricts Twenty self-hosted reads to exact operator origins and keeps provider errors private',async()=>{
 const allowed='https://twenty.example.org'
 env.TWENTY_IMPORT_ALLOWED_ORIGINS=allowed+',https://127.0.0.1'
 for(const twentyOrigin of [allowed+'/rest',allowed+'?x=y',allowed+'.evil.example','http://twenty.example.org',
  'https://127.0.0.1','https://twenty.example.org@evil.example','https://unlisted.example.org']){
  expect((await twentyRequest('connect',{key:twentyKey,twentyOrigin})).status).toBe(400)
 }
 expect(calls).toHaveLength(0)
 routes['GET '+allowed+'/rest/people']=()=>twentyPage('people',[])
 expect((await twentyRequest('connect',{key:twentyKey,twentyOrigin:allowed+'/'})).status).toBe(200)
 routes['GET '+allowed+'/rest/people']=()=>json({message:'private '+twentyKey},403)
 const denied=await twentyRequest('page',{twentyOrigin:twenty})
 expect(calls.at(-1).url).toMatch(/^https:\/\/twenty\.example\.org\/rest\/people\?/)
 expect(denied.status).toBe(422)
 expect(await denied.text()).not.toContain(twentyKey)
 env.TWENTY_IMPORT_ALLOWED_ORIGINS=''
 expect((await twentyRequest('page')).status).toBe(400)
 expect(calls).toHaveLength(2)
})

const ghlContacts=[
 {id:'c1',firstName:'Ada',lastName:'Lovelace',contactName:'Ada Lovelace',companyName:'Analytical Engines',email:'ada@example.com',phone:'+15551230001',tags:['vip','lead'],source:'web',city:'London',postalCode:'N1',customFields:[{id:'f',value:'x'}],searchAfter:[1730700000000,'c1']},
 {firstName:'No id'},
 {id:'c2',firstName:'Bob',businessName:'Bob Co',email:'bob@example.com',tags:[],searchAfter:[1730700001000,'c2']},
]
const ghlPipelines={pipelines:[
 {id:'p2',name:'Renewals',position:1,stages:[{id:'s9',name:'Won',position:1}]},
 {id:'p1',name:'Sales',position:0,stages:[{id:'s2',name:'Proposal',position:1},{id:'s1',name:'New',position:0}]},
]}
const ghlSetup=()=>{
 routes['POST '+ghl+'/contacts/search']=()=>json({contacts:ghlContacts,total:3})
 routes['GET '+ghl+'/opportunities/pipelines']=()=>json(ghlPipelines)
}

it('rejects non-admins, cross-origin calls, other methods and malformed bodies before any provider call',async()=>{
 expect((await failure(post({action:'status',source:'hubspot'},{auth:{member:{role:'member'}}}))).status).toBe(403)
 expect((await failure(post({action:'status',source:'hubspot'},{headers:{Origin:'https://evil.example'}}))).status).toBe(403)
 expect((await failure(post({},{method:'GET'}))).status).toBe(405)
 expect((await failure(post({action:'status',source:'hubspot'},{path:'/api/import/other'}))).status).toBe(404)
 expect((await failure(post({action:'status',source:'unsupported'}))).status).toBe(400)
 expect((await failure(post({action:'delete',source:'hubspot'}))).status).toBe(400)
 expect((await failure(importSourceRoute(new Request(origin+'/api/import/source',{method:'POST',body:'x'}),env,admin))).status).toBe(415)
 expect(calls).toHaveLength(0)
})

it('connects GoHighLevel after one read-only check and stores the key encrypted',async()=>{
 ghlSetup()
 const response=await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 expect(await response.json()).toEqual({connected:true,locationId:location})
 expect(calls).toHaveLength(1)
 const {url,init,body}=calls[0]
 expect(url).toBe(ghl+'/contacts/search')
 expect(init.redirect).toBe('error')
 expect(init.signal).toBeInstanceOf(AbortSignal)
 expect(init.headers.Authorization).toBe('Bearer '+ghlKey)
 expect(init.headers.Version).toBeTruthy()
 expect(body).toEqual({locationId:location,pageLimit:1})
 expect(url).not.toContain(ghlKey)
 expect(await stored()).not.toContain(ghlKey)
 expect(await stored()).toContain('IMPORT_SOURCE_HIGHLEVEL')
 const status=await (await post({action:'status',source:'highlevel'})).json()
 expect(status).toEqual({connected:true,locationId:location})
 expect(calls).toHaveLength(1)
 expect(await (await post({action:'status',source:'hubspot'})).json()).toEqual({connected:false})
 expect(await (await post({action:'disconnect',source:'highlevel'})).json()).toEqual({connected:false})
 expect(await (await post({action:'status',source:'highlevel'})).json()).toEqual({connected:false})
 expect(await stored()).not.toContain('IMPORT_SOURCE')
})

it('validates connect input and does not store a key the provider rejected',async()=>{
 ghlSetup()
 for(const body of [
  {key:'short',locationId:location},{key:ghlKey+' x',locationId:location},{key:ghlKey},{key:ghlKey,locationId:'../x'},{key:ghlKey,locationId:''},{locationId:location},
 ])expect((await post({action:'connect',source:'highlevel',...body})).status).toBe(400)
 expect(calls).toHaveLength(0)
 routes['POST '+ghl+'/contacts/search']=()=>json({message:'token '+ghlKey+' invalid'},401)
 const response=await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 expect(response.status).toBe(422)
 const text=await response.text()
 expect(text).not.toContain(ghlKey)
 expect(text).toContain('contacts.readonly')
 expect(await stored()).not.toContain('IMPORT_SOURCE')
 expect(await (await post({action:'status',source:'highlevel'})).json()).toEqual({connected:false})
 env.CREDENTIALS_KEY=''
 expect((await failure(post({action:'connect',source:'hubspot',key:hubKey}))).status).toBe(503)
 expect(calls).toHaveLength(1)
})

it('pages GoHighLevel contacts with canonical keys, extras and a resumable cursor',async()=>{
 ghlSetup()
 await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 calls.length=0
 const first=await (await post({action:'page',source:'highlevel',entity:'contacts'})).json()
 expect(first.rows).toEqual([
  {externalId:'c1',name:'Ada Lovelace',company:'Analytical Engines',phone:'+15551230001',email:'ada@example.com',notes:'',tags:'vip, lead',
   firstName:'Ada',lastName:'Lovelace',source:'web',city:'London',postalCode:'N1'},
  {externalId:'c2',name:'Bob',company:'Bob Co',phone:'',email:'bob@example.com',notes:'',tags:'',firstName:'Bob'},
 ])
 expect(typeof first.next).toBe('string')
 expect(JSON.stringify(first)).not.toContain(ghlKey)
 expect(calls[0].body).toEqual({locationId:location,pageLimit:100})
 expect(calls[0].init.method).toBe('POST')
 // The cursor resumes from the last contact's searchAfter value.
 routes['POST '+ghl+'/contacts/search']=()=>json({contacts:[],total:3})
 const second=await (await post({action:'page',source:'highlevel',cursor:first.next})).json()
 expect(calls.at(-1).body).toEqual({locationId:location,pageLimit:100,searchAfter:[1730700001000,'c2']})
 expect(second).toEqual({rows:[]})
 // A page without searchAfter markers ends the import rather than looping.
 routes['POST '+ghl+'/contacts/search']=()=>json({contacts:[{id:'c9'}]})
 expect((await (await post({action:'page',source:'highlevel'})).json()).next).toBeUndefined()
})

it('rejects tampered or mismatched cursors without calling the provider',async()=>{
 ghlSetup()
 await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 const first=await (await post({action:'page',source:'highlevel'})).json()
 calls.length=0
 for(const cursor of ['%%%','e30','not-a-cursor',btoa(JSON.stringify({e:'c',a:[{}]})),'x'.repeat(601)])
  expect((await post({action:'page',source:'highlevel',cursor})).status).toBe(400)
 // A contacts cursor cannot be used for deals.
 expect((await post({action:'page',source:'highlevel',entity:'deals',cursor:first.next})).status).toBe(400)
 expect((await failure(post({action:'page',source:'highlevel',entity:'notes'}))).status).toBe(400)
 expect((await post({action:'page',source:'highlevel',locationId:'otherLocation99'})).status).toBe(400)
 expect(calls).toHaveLength(0)
})

it('pages GoHighLevel deals with pipeline and stage names and follows only the markers of nextPageUrl',async()=>{
 ghlSetup()
 await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 routes['GET '+ghl+'/opportunities/search']=(init,u)=>u.searchParams.get('startAfterId')
  ?json({opportunities:[],meta:{total:2,nextPageUrl:''}})
  :json({opportunities:[
    {id:'o1',name:'Big deal',monetaryValue:2500.5,pipelineId:'p1',pipelineStageId:'s2',status:'open',contactId:'c1',assignedTo:'u1'},
    {id:'o2',name:'No contact',monetaryValue:0,pipelineId:'gone',pipelineStageId:'s?',status:'won',contact:{id:'c2'}},
    {name:'no id'},
   ],meta:{total:2,nextPageUrl:'https://evil.example/steal',startAfterId:'o2',startAfter:1730800000000}})
 calls.length=0
 const first=await (await post({action:'page',source:'highlevel',entity:'deals'})).json()
 expect(first.rows).toEqual([
  {externalId:'o1',contactExternalId:'c1',title:'Big deal',pipeline:'Sales',stage:'Proposal',value:'2500.5',notes:'',pipelineId:'p1',stageId:'s2',status:'open',ownerId:'u1'},
  {externalId:'o2',contactExternalId:'c2',title:'No contact',pipeline:'gone',stage:'s?',value:'0',notes:'',pipelineId:'gone',stageId:'s?',status:'won'},
 ])
 const search=calls[0]
 expect(search.init.method).toBe('GET')
 expect(search.url.startsWith(ghl+'/opportunities/search?')).toBe(true)
 expect(search.query.get('locationId')).toBe(location)
 expect(search.query.get('limit')).toBe('100')
 expect(calls.some(({url})=>url.includes('evil.example'))).toBe(false)
 const second=await (await post({action:'page',source:'highlevel',entity:'deals',cursor:first.next})).json()
 expect(second).toEqual({rows:[]})
 const resumed=calls.at(-1)
 expect(resumed.query.get('startAfterId')).toBe('o2')
 expect(resumed.query.get('startAfter')).toBe('1730800000000')
 // Names are a convenience: a pipelines failure falls back to IDs, a rate limit does not.
 routes['GET '+ghl+'/opportunities/search']=()=>json({opportunities:[{id:'o1',pipelineId:'p1',pipelineStageId:'s2'}],meta:{}})
 routes['GET '+ghl+'/opportunities/pipelines']=()=>json({},403)
 const fallback=await (await post({action:'page',source:'highlevel',entity:'deals'})).json()
 expect(fallback.rows[0].pipeline).toBe('p1')
 routes['GET '+ghl+'/opportunities/pipelines']=()=>json({},429,{'x-ratelimit-interval-milliseconds':'10000'})
 expect((await post({action:'page',source:'highlevel',entity:'deals'})).status).toBe(429)
})

it('lists GoHighLevel pipelines in order and reports a missing deals scope accurately',async()=>{
 ghlSetup()
 await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 expect(await (await post({action:'pipelines',source:'highlevel'})).json()).toEqual({pipelines:[
  {id:'p1',name:'Sales',stages:[{id:'s1',name:'New'},{id:'s2',name:'Proposal'}]},
  {id:'p2',name:'Renewals',stages:[{id:'s9',name:'Won'}]},
 ]})
 routes['GET '+ghl+'/opportunities/pipelines']=()=>json({message:'Scope missing: private detail'},403)
 const denied=await post({action:'pipelines',source:'highlevel'})
 expect(denied.status).toBe(422)
 const body=await denied.json()
 expect(body.error).toContain('opportunities.readonly')
 expect(body.error).not.toContain('private detail')
})

const hubContacts={results:[
 {id:'101',properties:{firstname:'Grace',lastname:'Hopper',email:'grace@example.com',phone:'',mobilephone:'+15550001',company:'Navy',jobtitle:'Admiral',zip:'22202',hs_lead_status:'NEW',createdate:'2026-01-01T00:00:00Z'},createdAt:'x',updatedAt:'y'},
 {id:'102',properties:{email:'only@example.com'}},
 {properties:{email:'noid@example.com'}},
],paging:{next:{after:'103',link:'https://evil.example/next'}}}

it('connects HubSpot with one read and pages contacts with a resumable cursor',async()=>{
 routes['GET '+hub+'/crm/v3/objects/contacts']=(init,u)=>u.searchParams.get('after')==='103'?json({results:[]}):u.searchParams.get('limit')==='1'?json({results:[]}):json(hubContacts)
 expect(await (await post({action:'connect',source:'hubspot',key:hubKey,locationId:location})).json()).toEqual({connected:true})
 expect(calls[0].query.get('limit')).toBe('1')
 expect(calls[0].init.headers.Authorization).toBe('Bearer '+hubKey)
 expect(calls[0].init.headers.Version).toBeUndefined()
 expect(await stored()).not.toContain(hubKey)
 expect(await (await post({action:'status',source:'hubspot'})).json()).toEqual({connected:true})
 calls.length=0
 const first=await (await post({action:'page',source:'hubspot',entity:'contacts'})).json()
 expect(first).toEqual({next:'103',rows:[
  {externalId:'101',name:'Grace Hopper',company:'Navy',phone:'+15550001',email:'grace@example.com',notes:'',tags:'',firstName:'Grace',lastName:'Hopper',jobTitle:'Admiral',postalCode:'22202',leadStatus:'NEW',createdAt:'2026-01-01T00:00:00Z',updatedAt:'y'},
  {externalId:'102',name:'only@example.com',company:'',phone:'',email:'only@example.com',notes:'',tags:''},
 ]})
 expect(calls[0].query.get('limit')).toBe('100')
 expect(calls[0].query.get('after')).toBeNull()
 expect(calls[0].query.get('properties').split(',')).toEqual(expect.arrayContaining(['firstname','email','phone','company']))
 expect(await (await post({action:'page',source:'hubspot',cursor:first.next})).json()).toEqual({rows:[]})
 expect(calls.at(-1).query.get('after')).toBe('103')
 expect((await post({action:'page',source:'hubspot',cursor:'../../x?y'})).status).toBe(400)
 expect(calls.every(({url})=>!url.includes('evil.example'))).toBe(true)
})

it('pages HubSpot deals with associations and lists pipelines in display order',async()=>{
 routes['GET '+hub+'/crm/v3/objects/contacts']=()=>json({results:[]})
 await post({action:'connect',source:'hubspot',key:hubKey})
 routes['GET '+hub+'/crm/v3/pipelines/deals']=()=>json({results:[
  {id:'b',label:'Later',displayOrder:2,stages:[{id:'z',label:'Z',displayOrder:0}]},
  {id:'default',label:'Sales Pipeline',displayOrder:1,stages:[{id:'closed',label:'Closed won',displayOrder:2},{id:'appt',label:'Appointment',displayOrder:0}]},
 ]})
 routes['GET '+hub+'/crm/v3/objects/deals']=()=>json({results:[
  {id:'900',properties:{dealname:'Renewal',amount:'1200.00',pipeline:'default',dealstage:'appt',closedate:'2026-12-31',description:'Call back in Q1',hubspot_owner_id:'7'},
   associations:{contacts:{results:[{id:'101',type:'deal_to_contact'},{id:'102',type:'deal_to_contact'}]}}},
  {id:'901',properties:{dealname:'Orphan',pipeline:'old',dealstage:'x'}},
 ],paging:{next:{after:'902'}}})
 calls.length=0
 const page=await (await post({action:'page',source:'hubspot',entity:'deals'})).json()
 expect(page.next).toBe('902')
 expect(page.rows).toEqual([
  {externalId:'900',contactExternalId:'101',title:'Renewal',pipeline:'Sales Pipeline',stage:'Appointment',value:'1200.00',notes:'Call back in Q1',pipelineId:'default',stageId:'appt',contactExternalIds:'101, 102',closeDate:'2026-12-31',ownerId:'7'},
  {externalId:'901',contactExternalId:'',title:'Orphan',pipeline:'old',stage:'x',value:'',notes:'',pipelineId:'old',stageId:'x'},
 ])
 expect(calls[0].query.get('associations')).toBe('contacts')
 expect(calls[0].query.get('limit')).toBe('100')
 expect(await (await post({action:'pipelines',source:'hubspot'})).json()).toEqual({pipelines:[
  {id:'default',name:'Sales Pipeline',stages:[{id:'appt',name:'Appointment'},{id:'closed',name:'Closed won'}]},
  {id:'b',name:'Later',stages:[{id:'z',name:'Z'}]},
 ]})
 routes['GET '+hub+'/crm/v3/objects/deals']=()=>json({category:'MISSING_SCOPES',message:'secret detail'},403)
 const denied=await post({action:'page',source:'hubspot',entity:'deals'})
 expect(denied.status).toBe(422)
 const body=await denied.json()
 expect(body.error).toContain('crm.objects.deals.read')
 expect(body.error).not.toContain('secret detail')
})

it('turns rate limits into useful, resumable errors',async()=>{
 ghlSetup()
 await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 const cursor=(await (await post({action:'page',source:'highlevel'})).json()).next
 // GoHighLevel burst limit: no Retry-After is sent, so the interval header is used.
 routes['POST '+ghl+'/contacts/search']=()=>json({statusCode:429,message:'Too Many Requests'},429,{'x-ratelimit-interval-milliseconds':'10000','x-ratelimit-remaining':'0','x-ratelimit-daily-remaining':'1000'})
 let response=await post({action:'page',source:'highlevel',cursor})
 let body=await response.json()
 expect(response.status).toBe(429)
 expect(response.headers.get('Retry-After')).toBe('10')
 expect(body).toEqual({error:expect.stringContaining('10 seconds'),retryAfter:10,cursor})
 // GoHighLevel daily limit: reset time comes from X-RateLimit-Daily-Reset in milliseconds.
 routes['POST '+ghl+'/contacts/search']=()=>json({},429,{'x-ratelimit-daily-remaining':'0','x-ratelimit-daily-reset':String(3*3600*1000)})
 response=await post({action:'page',source:'highlevel',cursor})
 body=await response.json()
 expect(body.retryAfter).toBe(10800)
 expect(body.error).toMatch(/daily/i)
 expect(body.error).toContain('3 hours')
 expect(body.cursor).toBe(cursor)

 routes['GET '+hub+'/crm/v3/objects/contacts']=()=>json({results:[]})
 await post({action:'connect',source:'hubspot',key:hubKey})
 routes['GET '+hub+'/crm/v3/objects/contacts']=()=>json({status:'error',message:'You have reached your secondly limit.',policyName:'TEN_SECONDLY_ROLLING'},429,{'Retry-After':'7'})
 response=await post({action:'page',source:'hubspot',cursor:'55'})
 body=await response.json()
 expect(response.status).toBe(429)
 expect(body).toEqual({error:expect.stringContaining('7 seconds'),retryAfter:7,cursor:'55'})
 routes['GET '+hub+'/crm/v3/objects/contacts']=()=>json({status:'error',message:'You have reached your daily limit.',policyName:'DAILY'},429)
 response=await post({action:'page',source:'hubspot',cursor:'55'})
 body=await response.json()
 expect(body.retryAfter).toBeUndefined()
 expect(response.headers.get('Retry-After')).toBeNull()
 expect(body.error).toMatch(/daily/i)
 expect(body.cursor).toBe('55')
})

it('never returns provider text or credentials for any failure',async()=>{
 ghlSetup()
 await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 const leak='SECRET-PROVIDER-DETAIL '+ghlKey
 const failures=[
  ()=>json({message:leak},401),()=>json({message:leak},403),()=>json({message:leak},404),()=>json({message:leak},400),
  ()=>json({message:leak},500),()=>json({message:leak},503),()=>{throw new TypeError(leak)},
  ()=>new Response('<html>'+leak+'</html>',{status:200}),()=>json([leak]),()=>new Response('x'.repeat(2*1024*1024)),
  ()=>json({contacts:leak}),
 ]
 for(const route of failures){
  routes['POST '+ghl+'/contacts/search']=route
  const response=await post({action:'page',source:'highlevel',cursor:undefined})
  expect([422,502]).toContain(response.status)
  const text=await response.text()
  expect(text).not.toMatch(/SECRET-PROVIDER|pit-0000/)
  expect(JSON.parse(text).error).toEqual(expect.any(String))
 }
 routes['POST '+ghl+'/contacts/search']=()=>json({message:leak},500)
 const cursor=(await (await post({action:'page',source:'highlevel'}).catch(()=>null))?.json?.())?.next
 expect(cursor).toBeUndefined()
 const retry=await post({action:'page',source:'highlevel',cursor:'e30'})
 expect(retry.status).toBe(400)
 // A retryable failure hands back the caller's cursor so the import resumes.
 routes['POST '+ghl+'/contacts/search']=()=>json({contacts:[{id:'a',searchAfter:[1,'a']}]})
 const next=(await (await post({action:'page',source:'highlevel'})).json()).next
 routes['POST '+ghl+'/contacts/search']=()=>json({message:leak},503)
 expect(await (await post({action:'page',source:'highlevel',cursor:next})).json()).toEqual({error:expect.any(String),cursor:next})
})

it('requires a connection and never makes a write request',async()=>{
 expect((await post({action:'page',source:'hubspot'})).status).toBe(409)
 expect((await post({action:'pipelines',source:'highlevel'})).status).toBe(409)
 expect(calls).toHaveLength(0)
 ghlSetup()
 routes['GET '+hub+'/crm/v3/objects/contacts']=()=>json({results:[]})
 routes['GET '+hub+'/crm/v3/objects/deals']=()=>json({results:[]})
 routes['GET '+ghl+'/opportunities/search']=()=>json({opportunities:[],meta:{}})
 await post({action:'connect',source:'highlevel',key:ghlKey,locationId:location})
 await post({action:'connect',source:'hubspot',key:hubKey})
 for(const [source,entity] of [['highlevel','contacts'],['highlevel','deals'],['hubspot','contacts'],['hubspot','deals']])
  await post({action:'page',source,entity})
 await post({action:'pipelines',source:'highlevel'})
 // Only reads: GETs, plus GoHighLevel's POST /contacts/search, which is a search.
 for(const {init,path} of calls)
  expect(init.method==='GET'||(init.method==='POST'&&path==='/contacts/search')).toBe(true)
 for(const {url} of calls)expect(url.startsWith(ghl+'/')||url.startsWith(hub+'/')).toBe(true)
 // Each source keeps its own key, and disconnecting one leaves the other.
 await post({action:'disconnect',source:'hubspot'})
 expect(await (await post({action:'status',source:'highlevel'})).json()).toEqual({connected:true,locationId:location})
 expect(await (await post({action:'status',source:'hubspot'})).json()).toEqual({connected:false})
})

it('publishes key setup guidance for both providers',()=>{
 expect(importSourceSetup.highlevel.scopes).toEqual(['contacts.readonly','opportunities.readonly'])
 expect(importSourceSetup.hubspot.scopes).toContain('crm.objects.contacts.read')
 for(const source of Object.values(importSourceSetup)){
  expect(source.steps.length).toBeGreaterThan(3)
  expect(source.scopes.every((scope)=>!/write/.test(scope))).toBe(true)
 }
})
