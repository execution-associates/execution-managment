import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {checkPost,listAccounts,preparePost,submitPost} from './robinreach'

// All RobinReach traffic is mocked. These tests never reach the network.
const key='rr_test_key_0123456789'
const base='https://robinreach.com/api/v1'
const profiles=[
 {id:101,platform:'instagram',name:'Northwind Instagram'},
 {id:'102',platform:'linkedin',name:'Northwind LinkedIn'},
 {id:103,platform:'facebook',name:''},
 {id:104,platform:'tiktok',name:'Northwind TikTok'},
 {id:105,platform:'twitter',name:'Northwind X'},
 {id:'bad id',platform:'facebook',name:'Broken'},
]
let calls,routes
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}})
const post=(patch={})=>({id:'p1',text:'Hello',platform:'LinkedIn',scheduledAt:'2026-12-18T10:00:00.000Z',status:'scheduled',fileId:'',provider:'robinreach',accountId:'102',...patch})
const failure=async(promise)=>{try{await promise}catch(error){return error}throw new Error('expected a ProviderError')}
beforeEach(()=>{
 calls=[]
 routes={'GET /social_profiles':()=>json(profiles)}
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
  calls.push({url,init,body:init.body?JSON.parse(init.body):undefined})
  const route=routes[init.method+' '+String(url).slice(base.length)]
  if(!String(url).startsWith(base+'/')||!route)throw new Error('unexpected request '+url)
  return route(init)
 }))
})
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})

it('lists only supported, well-formed accounts over the fixed endpoint',async()=>{
 expect(await listAccounts(key)).toEqual([
  {provider:'robinreach',id:'101',platform:'Instagram',label:'Northwind Instagram'},
  {provider:'robinreach',id:'102',platform:'LinkedIn',label:'Northwind LinkedIn'},
  {provider:'robinreach',id:'103',platform:'Facebook',label:'103'},
  {provider:'robinreach',id:'104',platform:'TikTok',label:'Northwind TikTok'},
  {provider:'robinreach',id:'105',platform:'X',label:'Northwind X'},
 ])
 const {url,init}=calls[0]
 expect(url).toBe(base+'/social_profiles')
 expect(init.method).toBe('GET')
 expect(init.redirect).toBe('error')
 expect(init.signal).toBeInstanceOf(AbortSignal)
 expect(init.headers.Authorization).toBe('Bearer '+key)
 expect(url).not.toContain(key)
})

it('rejects a missing key and an invalid account list without leaking remote text',async()=>{
 expect((await failure(listAccounts(''))).status).toBe(503)
 expect(calls).toHaveLength(0)
 routes['GET /social_profiles']=()=>json({social_profiles:profiles})
 expect((await failure(listAccounts(key))).name).toBe('ProviderError')
 routes['GET /social_profiles']=()=>json({error:'secret remote detail '+key},401)
 const error=await failure(listAccounts(key))
 expect(error.status).toBe(401)
 expect(error.kind).toBe('permanent')
 expect(error.message).not.toMatch(/secret|rr_test/)
 routes['GET /social_profiles']=()=>json({error:'Rate limit exceeded.'},429)
 expect((await failure(listAccounts(key))).kind).toBe('retry')
})

it('verifies the account ID and platform before preparing a text post',async()=>{
 expect(await preparePost(key,post())).toEqual({content:'Hello',social_profile_ids:[102],status:'scheduled',timezone:'UTC'})
 expect(calls.map(({init,url})=>init.method+' '+url)).toEqual(['GET '+base+'/social_profiles'])
 for(const patch of [{accountId:'101'},{accountId:'999'},{accountId:''},{accountId:'../posts'},{platform:'Facebook'}])
  expect((await failure(preparePost(key,post(patch)))).status).toBe(400)
 routes['GET /social_profiles']=()=>json([...profiles,{id:102,platform:'linkedin',name:'Duplicate'}])
 expect((await failure(preparePost(key,post()))).status).toBe(400)
})

it('rejects unconfirmed TikTok posts and unsupported networks',async()=>{
 for(const patch of [{platform:'TikTok',accountId:'104'},{platform:'Unsupported',accountId:'105'}])
  expect((await failure(preparePost(key,post(patch)))).status).toBe(400)
 expect(calls).toHaveLength(0)
})

it('imports one public media URL and maps Instagram post types',async()=>{
 routes['POST /attachments']=(init)=>{
  const video=JSON.parse(init.body).file_url.endsWith('.mp4')
  return json({id:7,url:'https://media.robinreach.com/a/file',media_type:video?'video':'image'},201)
 }
 const image=post({platform:'Instagram',accountId:'101',mediaUrl:'https://cdn.acme.com/a.jpg'})
 expect(await preparePost(key,image)).toEqual({
  content:'Hello',social_profile_ids:[101],status:'scheduled',timezone:'UTC',
  media_urls:['https://media.robinreach.com/a/file'],platform_options:{instagram:{post_type:'post'}},
 })
 expect(calls.at(-1).body).toEqual({file_url:'https://cdn.acme.com/a.jpg'})
 const reel=await preparePost(key,{...image,mediaUrl:'https://cdn.acme.com/a.mp4'})
 expect(reel.platform_options).toEqual({instagram:{post_type:'reels'}})
 expect((await failure(preparePost(key,{...image,mediaUrl:''}))).status).toBe(400)
 const before=calls.length
 for(const mediaUrl of ['http://cdn.acme.com/a.jpg','https://cdn.acme.com/a.pdf','https://localhost/a.jpg','https://cdn.acme.com/a.jpg?x=1'])
  expect((await failure(preparePost(key,{...image,mediaUrl}))).status).toBe(400)
 expect(calls.slice(before).every(({init})=>init.method==='GET')).toBe(true)
 for(const attachment of [{url:'https://media.robinreach.com/a',media_type:'pdf'},{url:'http://media.robinreach.com/a',media_type:'image'},{media_type:'image'}]){
  routes['POST /attachments']=()=>json(attachment,201)
  expect((await failure(preparePost(key,image))).status).toBe(400)
 }
 routes['POST /attachments']=()=>json({error:'Media limit reached'},403)
 expect((await failure(preparePost(key,image))).kind).toBe('permanent')
})

it('submits one scheduled post and returns the remote post ID',async()=>{
 vi.useFakeTimers({toFake:['Date']})
 vi.setSystemTime(new Date('2026-12-18T10:00:00.000Z'))
 routes['POST /posts']=()=>json({status:true,post_id:18342,post_status:'scheduled',message:'ok'},201)
 const prepared=await preparePost(key,post())
 expect(await submitPost(key,prepared,'req-1')).toBe('18342')
 const {url,init,body}=calls.at(-1)
 expect(url).toBe(base+'/posts')
 expect(init.redirect).toBe('error')
 expect(body).toEqual({...prepared,publish_time:'2026-12-18T10:02:00.000Z'})
 expect(calls.filter(({init})=>init.method==='POST')).toHaveLength(1)
})

it('fails closed on every unclear submit result',async()=>{
 const prepared={content:'Hello',social_profile_ids:[102],status:'scheduled',timezone:'UTC'}
 const unclear=[
  ()=>{throw new TypeError('network down')},
  ()=>json({status:false,errors:['boom']},500),
  ()=>json({},409),
  ()=>new Response('<html>gateway</html>',{status:201}),
  ()=>json({status:true,post_status:'scheduled'},201),
  ()=>json({status:false,post_id:5},201),
  ()=>json({status:true,post_id:'5'},201),
  ()=>new Response('x'.repeat(600*1024),{status:201}),
 ]
 for(const route of unclear){
  routes['POST /posts']=route
  const error=await failure(submitPost(key,prepared,'req-1'))
  expect(error.name).toBe('ProviderError')
  expect(error.kind).toBe('uncertain')
 }
 routes['POST /posts']=()=>json({status:false,errors:['Content too long: private detail']},422)
 const rejected=await failure(submitPost(key,prepared,'req-1'))
 expect(rejected.kind).toBe('permanent')
 expect(rejected.message).not.toContain('private detail')
 const before=calls.length
 for(const bad of [null,{},{...prepared,social_profile_ids:[1,2]},{...prepared,status:'draft'}])
  expect((await failure(submitPost(key,bad,'req-1'))).status).toBe(400)
 expect(calls).toHaveLength(before)
})

it('reports publishing, published and review states for the submitted profile only',async()=>{
 const remote=(status,profile={})=>({id:42,content:'Hello',status,social_profiles:[{id:102,name:'Northwind LinkedIn',platform:'linkedin',...profile}]})
 const check=async(body,patch={})=>{routes['GET /posts/42']=()=>json(body);return checkPost(key,'42',post(patch))}
 expect(await check(remote('scheduled',{status:'pending'}))).toEqual({status:'publishing',url:null,error:null})
 expect((await check(remote('processing'))).status).toBe('publishing')
 expect(await check(remote('published',{status:'published',remote_post_url:'https://www.linkedin.com/feed/update/urn:li:share:1'})))
  .toEqual({status:'published',url:'https://www.linkedin.com/feed/update/urn:li:share:1',error:null})
 expect(await check(remote('published',{status:'published',remote_post_url:'https://evil.example/linkedin.com'})))
  .toEqual({status:'published',url:null,error:null})
 expect((await check(remote('published',{status:'pending'}))).status).toBe('publishing')
 for(const body of [
  remote('failed',{status:'failed',failure_reason:'token expired: private detail'}),
  remote('incomplete',{status:'published'}),
  remote('draft'),remote('pending_approval'),remote('rejected'),remote('deleted'),remote('mystery'),
  remote('published',{id:999,status:'published'}),
  remote('published',{platform:'facebook',status:'published'}),
  {...remote('published'),id:43},
  {...remote('published'),social_profiles:[]},
  {id:42,status:'published',social_profiles:[{id:102,platform:'linkedin',status:'published'},{id:101,platform:'instagram',status:'published'}]},
 ]){
  const result=await check(body)
  expect(result.status).toBe('review')
  expect(result.url).toBeNull()
  expect(result.error).not.toContain('private detail')
 }
 const before=calls.length
 for(const [id,patch] of [['../brands',{}],['0',{}],['42',{platform:'Unsupported'}]])
  expect((await failure(checkPost(key,id,post(patch)))).name).toBe('ProviderError')
 expect(calls).toHaveLength(before)
})

it('publishes RobinReach TikTok videos only after accepting defaults and explicit visibility',async()=>{
 routes['POST /attachments']=()=>json({url:'https://media.robinreach.com/a/file',media_type:'video'},201)
 const p=post({platform:'TikTok',accountId:'104',mediaUrl:'https://cdn.acme.com/clip.mp4',mediaApproved:true,tiktok:{privacyLevel:'SELF_ONLY',contentPreviewConfirmed:true,expressConsentGiven:true,allowComment:false,allowDuet:false,allowStitch:false,commercialContentType:'none',videoMadeWithAi:true,acceptProviderDefaults:true}})
 for(const patch of [{privacyLevel:''},{allowComment:true},{commercialContentType:'brand_organic'},{acceptProviderDefaults:false},{contentPreviewConfirmed:false},{expressConsentGiven:false}])await failure(preparePost(key,{...p,tiktok:{...p.tiktok,...patch}}))
 expect(calls).toHaveLength(0)
 expect(await preparePost(key,p)).toMatchObject({social_profile_ids:[104],status:'scheduled',platform_options:{tiktok:{content:'Hello',privacy:'SELF_ONLY',add_music:false,is_aigc:true}}})
})
