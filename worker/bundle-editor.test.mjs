import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { openDatabase, localFiles } from '../vm/storage.mjs'
import app from './runtime'
import { digest } from './http'
import { initializeWorkspace } from './platform'
import { applyEdits, pageEdits, parsePage, previewPage, rewriteCss } from './bundle-editor-html'
import { checkedEdits, noEdits } from '../src/bundle-editor-model'

const crm = 'https://crm.example.org'
const site = 'https://example.org'
const api = crm + '/api/website/bundle-editor'
const fixture = [
  '<!doctype html>\r\n<html lang="en"><head><title>Synthetic studio</title>',
  '<link rel="stylesheet" href="/css/site.css"><link rel="canonical" href="https://example.org/">',
  '<meta http-equiv="refresh" content="900;url=/elsewhere/"><script src="/app.js" defer></script></head>',
  '<body onload="boot()"><nav><a href="/about/?a=1&amp;b=2" onclick="track()">About &amp; more</a></nav><main>',
  '<!-- hero --><section id="hero" class="wide"><h1 style="color:red">Our <em>first</em> studio 😀</h1>',
  '<p>Plain words</p><img src="img/hero.png" srcset="img/hero.png 1x, /img/hero@2.png 2x" alt="Hero"></section>',
  '\r\n  <section id="story"><h2>Story</h2><p>Started small.</p></section>',
  '\r\n  <section id="visit"><h2>Visit</h2><form action="/site/submit" method="post"><label>Email <input name="email" value="a@example.org"></label>',
  '<select name="topic"><option>Tour</option></select><textarea name="note">Hi</textarea><button>Send it</button></form></section>',
  '<script src="/after.js"></script><section id="last"><h2>Last</h2></section><section id="end"><h2>End</h2></section>',
  '</main><iframe src="https://maps.example.net/embed" title="Map"></iframe><footer><p>© Synthetic</p></footer></body></html>\r\n',
].join('')
const textIds = (page) => Object.fromEntries([...page.texts].map(([id, t]) => [t.value, id]))
const styleOf = (page, tag, nth = 0) => [...page.styles].filter(([, target]) => target.tag === tag)[nth][0]

describe('editing the source', () => {
  it('changes only the chosen text, style and order', () => {
    const page = parsePage(fixture)
    const ids = textIds(page)
    expect(applyEdits(page, noEdits())).toBe(fixture)
    const [group, blocks] = [...page.groups][0]
    const result = applyEdits(page, {
      copy: { [ids['Plain words']]: '<script>alert(1)</script> & "more"', [ids['studio 😀']]: 'house' },
      styles: {
        [styleOf(page, 'h1')]: { fontSize: 52, color: '#2255ff' },
        [styleOf(page, 'p')]: { width: 60, background: '#ffeecc', align: 'center' },
      },
      order: { [group]: [blocks[1].id, blocks[0].id, blocks[2].id] },
    })
    const [hero, story, visit] = ['hero', 'story', 'visit'].map((id) => result.indexOf('id="' + id))
    expect(story < hero && hero < visit).toBe(true)
    expect(result).toContain(
      '<p style="width:60%!important;max-width:100%!important;box-sizing:border-box!important;background-color:#ffeecc!important;text-align:center!important">',
    )
    expect(result).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;more&quot;</p>')
    expect(result).toContain('<h1 style="color:red;font-size:52px!important;color:#2255ff!important;')
    expect(result).toContain('Our <em>first</em> house</h1>')
    for (const kept of [
      '<a href="/about/?a=1&amp;b=2" onclick="track()">About &amp; more</a>',
      '<form action="/site/submit" method="post">',
      '<script src="/after.js"></script>',
      '<iframe src="https://maps.example.net/embed" title="Map"></iframe>',
      '<img src="img/hero.png" srcset="img/hero.png 1x, /img/hero@2.png 2x" alt="Hero">',
    ])
      expect(result).toContain(kept)
    expect(result.endsWith('</html>\r\n')).toBe(true)
  })
  it('keeps code, form values and the document head outside the editor', () => {
    const page = parsePage(fixture)
    const values = [...page.texts.values()].map((t) => t.value)
    expect(values).toEqual(expect.arrayContaining(['Send it', 'Email', 'Story', '© Synthetic']))
    for (const text of ['Tour', 'Hi', 'Synthetic studio']) expect(values).not.toContain(text)
    for (const [, { tag }] of page.styles) expect(tag).not.toMatch(/^(input|select|script|iframe|body|html)$/)
    // The script fixes the sections on each side of it in place.
    expect([...page.groups.values()].map((list) => list.length)).toEqual([3, 2])
  })
  it('moves nested sections with their own edits', () => {
    const page = parsePage(
      '<main><section><h2>A</h2><section>A1</section><!-- x --><section>A2</section></section><section>B</section></main>',
    )
    const ids = textIds(page)
    const order = Object.fromEntries(
      [...page.groups].map(([id, list]) => [id, list.map((b) => b.id).reverse()]),
    )
    expect(applyEdits(page, { copy: { [ids.A1]: 'One' }, styles: {}, order })).toBe(
      '<main><section>B</section><section><h2>A</h2><section>A2</section><!-- x --><section>One</section></section></main>',
    )
  })
  it.each([
    ['an open style comment', '<p style="color:red;/* note">Text</p>'],
    ['an open style string', `<p style="font-family:'x">Text</p>`],
  ])('leaves an element with %s unstyled', (_name, html) => {
    expect(parsePage(html).styles.size).toBe(0)
  })
  it('refuses to move sections with unclosed or misnested markup', () => {
    expect(parsePage('<main><section><b>A</section><section>B</section></main>').groups.size).toBe(0)
    expect(parsePage('<main><section>A<section>B</section></main>').groups.size).toBe(0)
    expect(parsePage('<main><section>A</section></p><section>B</section></main>').groups.size).toBe(0)
  })
  it('rejects anything outside the edit vocabulary', () => {
    const page = parsePage(fixture)
    const p = styleOf(page, 'p')
    const [group, blocks] = [...page.groups][0]
    const text = [...page.texts.keys()][0]
    for (const bad of [
      null,
      [],
      { ...noEdits(), html: '<b>x</b>' },
      { ...noEdits(), copy: { t99999: 'missing' } },
      { ...noEdits(), copy: { __proto__x: 'x' } },
      { ...noEdits(), copy: { [text]: { html: 'x' } } },
      { ...noEdits(), copy: { [text]: 'bad\0' } },
      { ...noEdits(), copy: { [text]: '\ud800' } },
      { ...noEdits(), copy: { [text]: 'x'.repeat(10001) } },
      { ...noEdits(), styles: { [p]: { color: 'red;position:fixed' } } },
      { ...noEdits(), styles: { [p]: { color: 'url(https://evil.example)' } } },
      { ...noEdits(), styles: { [p]: { position: 'fixed' } } },
      { ...noEdits(), styles: { [p]: { width: 101 } } },
      { ...noEdits(), styles: { [p]: { fontSize: '20px' } } },
      { ...noEdits(), styles: { [p]: { inline: true } } },
      { ...noEdits(), styles: { 'e1"onload': { width: 50 } } },
      { ...noEdits(), styles: { e1: { width: 50 } } },
      { ...noEdits(), order: { [group]: [blocks[0].id] } },
      { ...noEdits(), order: { [group]: [blocks[0].id, blocks[0].id, blocks[1].id] } },
      { ...noEdits(), order: { [group]: [blocks[0].id, blocks[1].id, p] } },
    ])
      expect(() => pageEdits(page, bad), JSON.stringify(bad)).toThrow(TypeError)
    expect(checkedEdits(noEdits())).toEqual(noEdits())
  })
  it('builds a preview without scripts, handlers, destinations or outside content', () => {
    const map = (value, base) => {
      const url = URL.parse(value, base)
      return url?.origin === site ? '/files' + url.pathname : null
    }
    const html = previewPage(
      parsePage(
        fixture.replace(
          '</nav>',
          '</nav><noscript>off</noscript><svg><a href="/x"><use href="#i"/></a></svg><details><summary>Q</summary>A</details><a href="javascript:alert(1)" data-cf-el="e1" target="_top">j</a><img src="https://tracker.example.net/p.png">',
        ),
      ),
      site + '/index.html',
      map,
    )
    expect(html).not.toMatch(
      /<script|<noscript|<iframe|onload|onclick|javascript:|refresh|maps\.example|tracker|site\/submit|canonical|_top/i,
    )
    expect(html).toContain('http-equiv="Content-Security-Policy" content="default-src \'none\'')
    expect(html).toContain('href="/files/css/site.css"')
    expect(html).toContain('srcset="/files/img/hero.png 1x, /files/img/hero@2.png 2x"')
    expect(html).toContain('<use href="#i">')
    expect(html).toContain('<details open=""')
    expect(html).toMatch(
      /<h1 style="color:red" data-cf-el="e\d+"><cf-text data-cf-text="t\d+">Our<\/cf-text> <em/,
    )
    expect(html).toMatch(/<p data-cf-el="e\d+" data-cf-text="t\d+">Plain words/)
  })
  it('maps stylesheet references without touching comments or strings', () => {
    const map = (value, base) => (value.startsWith('data:') ? null : new URL(value, base).pathname)
    expect(
      rewriteCss(
        `@import "a.css";/* url(x.png) */.a{background:url( '../i/b c.png' ),url(data:image/png;base64,AA);content:"url(z)"}`,
        site + '/css/site.css',
        map,
      ),
    ).toBe(
      `@import url("/css/a.css");/* url(x.png) */.a{background:url("/i/b%20c.png"),url(data:image/png;base64,AA);content:"url(z)"}`,
    )
  })
})

describe('drafts and publishing', () => {
  let root, DB, env, cookies, puts
  const call = async (query = '', { who = 'admin', body, headers = {}, method, origin = crm } = {}) => {
    const response = await app.fetch(
      new Request(origin + '/api/website/bundle-editor' + query, {
        method: method ?? (body ? 'POST' : 'GET'),
        headers: {
          ...(who && { Cookie: 'execution_session=' + cookies[who] }),
          ...(body && { 'Content-Type': 'application/json', Origin: crm }),
          ...headers,
        },
        body: body && JSON.stringify(body),
      }),
      env,
      {},
    )
    const type = response.headers.get('content-type') ?? ''
    return {
      status: response.status,
      headers: response.headers,
      data: type.includes('json') ? await response.json() : await response.text(),
    }
  }
  const visit = async (path, init) => app.fetch(new Request(site + path, init), env, {})
  async function release(files, active = true) {
    const id = crypto.randomUUID()
    await DB.prepare('INSERT INTO site_releases VALUES(?,?,?,?,1)').bind(id, 'now', files.length, '[]').run()
    for (const [path, content] of files) {
      const object = crypto.randomUUID()
      await env.FILES.put('website/releases/' + id + '/' + object, new TextEncoder().encode(content))
      await DB.prepare('INSERT INTO site_assets VALUES(?,?,?,?)')
        .bind(id, path, object, new TextEncoder().encode(content).length)
        .run()
    }
    if (active) await DB.prepare('UPDATE site_channels SET active=? WHERE id=1').bind(id).run()
    return id
  }
  const files = [
    ['/about/index.html', '<main><p>About page</p></main>'],
    ['/index.html', fixture],
    ['/legal.HTM', '<p>Legal</p>'],
    ['/css/site.css', '.hero{background:url(../img/hero.png)}'],
    ['/img/hero.png', 'synthetic image'],
    ['/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['/app.js', 'boot()'],
  ]
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'bundle-editor-'))
    DB = openDatabase(root)
    const FILES = localFiles(root)
    puts = 0
    env = {
      PUBLIC_URL: crm,
      WEBSITE_ORIGIN: site,
      WEBSITE_BUNDLES: 'true',
      ADMIN_EMAIL: 'admin@example.org',
      DB,
      FILES: { ...FILES, put: (...args) => (puts++, FILES.put(...args)) },
    }
    const { workspace } = await initializeWorkspace(env)
    workspace.members.push({
      ...workspace.members[0],
      id: 'staff',
      email: 'staff@example.org',
      role: 'member',
    })
    await DB.prepare('UPDATE workspace_state SET document=? WHERE id=1').bind(JSON.stringify(workspace)).run()
    cookies = {}
    for (const [name, member] of [
      ['admin', workspace.members[0]],
      ['staff', workspace.members[1]],
    ]) {
      cookies[name] = name.padEnd(43, 'x')
      await DB.prepare(
        'INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,?,?)',
      )
        .bind(await digest(cookies[name]), member.id, member.email, 'now', '2999-01-01')
        .run()
    }
  })
  afterEach(() => {
    DB.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('limits every read and write to signed-in administrators on the CRM origin', async () => {
    const id = await release(files)
    const body = { action: 'save', path: '/index.html', release: id, revision: 0, edits: noEdits() }
    for (const query of ['', '?path=/index.html', `?release=${id}&file=/css/site.css`]) {
      expect((await call(query, { who: null })).status).toBe(401)
      expect((await call(query, { who: 'staff' })).status).toBe(403)
      expect((await call(query, { origin: site })).status).toBe(404)
    }
    expect((await call('', { who: null, body })).status).toBe(401)
    expect((await call('', { who: 'staff', body })).status).toBe(403)
    expect((await call('', { body, headers: { Origin: 'https://evil.example' } })).status).toBe(403)
    expect((await call('', { body, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
    expect((await call('', { body, headers: { 'Content-Type': 'text/plain' } })).status).toBe(415)
    expect((await call('', { method: 'DELETE' })).status).toBe(405)
    expect(await DB.prepare('SELECT count(*) AS n FROM bundle_edits').first('n')).toBe(0)
  })
  it('lists nested pages and stays empty without a live release', async () => {
    expect((await call()).data).toEqual({ pages: [] })
    await release(files)
    expect((await call()).data.pages).toEqual([
      { path: '/index.html', url: site + '/', edited: false, draft: false },
      { path: '/about/index.html', url: site + '/about/', edited: false, draft: false },
      { path: '/legal.HTM', url: site + '/legal.HTM', edited: false, draft: false },
    ])
    env.WEBSITE_BUNDLES = undefined
    expect((await call()).data).toEqual({ pages: [] })
    expect((await call('?path=/index.html')).status).toBe(404)
  })
  it('serves only passive preview files from the live release', async () => {
    const id = await release(files)
    const old = await release(files, false)
    const css = await call(`?release=${id}&file=/css/site.css`)
    expect(css.data).toBe(
      `.hero{background:url("/api/website/bundle-editor?release=${id}&file=%2Fimg%2Fhero.png")}`,
    )
    const image = await call(`?release=${id}&file=/img/hero.png`, { headers: { Range: 'bytes=0-8' } })
    expect([image.status, image.data]).toEqual([206, 'synthetic'])
    const svg = await call(`?release=${id}&file=/logo.svg`)
    expect(svg.headers.get('content-security-policy')).toContain('sandbox')
    for (const file of ['/app.js', '/index.html', '/missing.png', '/legal.HTM'])
      expect((await call(`?release=${id}&file=${file}`)).status).toBe(404)
    expect((await call(`?release=${old}&file=/css/site.css`)).status).toBe(404)
  })
  it('keeps drafts private, publishes on request and restores the original', async () => {
    const id = await release(files)
    const uploaded = puts
    const first = (await call('?path=/index.html')).data
    expect(first).toMatchObject({ release: id, revision: 0, edited: false, draft: false, url: site + '/' })
    const ids = textIds(parsePage(fixture))
    const send = (action, revision, edits) =>
      call('', { body: { action, path: '/index.html', release: id, revision, edits } })
    const edits = { ...noEdits(), copy: { [ids['Plain words']]: 'New <words>' } }
    expect((await send('publish', 0)).status).toBe(409)
    expect((await send('save', 0, { ...edits, script: 'x' })).status).toBe(400)
    const saved = await send('save', 0, edits)
    expect(saved.data).toMatchObject({ revision: 1, draft: true, edited: false, edits })
    const before = await visit('/')
    expect(await before.text()).toBe(fixture)
    expect((await send('save', 0, edits)).status).toBe(409)

    expect((await send('publish', 1)).data).toMatchObject({ revision: 2, draft: false, edited: true })
    const live = await visit('/', { headers: { 'If-None-Match': before.headers.get('etag') } })
    expect(live.status).toBe(200)
    const html = await live.text()
    expect(html).toBe(fixture.replace('Plain words', 'New &lt;words&gt;'))
    expect(live.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect(Number(live.headers.get('content-length'))).toBe(Buffer.byteLength(html))
    const etag = live.headers.get('etag')
    expect((await visit('/', { headers: { 'If-None-Match': etag } })).status).toBe(304)
    const part = await visit('/', { headers: { Range: 'bytes=0-14' } })
    expect([part.status, await part.text()]).toEqual([206, '<!doctype html>'])
    expect((await visit('/', { method: 'HEAD' })).headers.get('etag')).toBe(etag)
    expect((await call()).data.pages[0]).toMatchObject({ edited: true, draft: false })

    // A later draft does not alter the live copy and can be dropped.
    expect((await send('save', 2, noEdits())).data).toMatchObject({ draft: true, edited: true })
    expect(await (await visit('/')).text()).toBe(html)
    expect((await send('discard', 3)).data).toMatchObject({ revision: 4, draft: false, edits })
    expect((await send('reset', 4)).data).toMatchObject({ revision: 5, edited: false, edits: noEdits() })
    expect(await (await visit('/')).text()).toBe(fixture)
    expect(puts).toBe(uploaded)
  })
  it('ties edits to one release and rejects writes after another goes live', async () => {
    const id = await release(files)
    const ids = textIds(parsePage(fixture))
    const send = (action, release, revision, edits) =>
      call('', { body: { action, path: '/index.html', release, revision, edits } })
    await send('save', id, 0, { ...noEdits(), copy: { [ids.Story]: 'Our past' } })
    await send('publish', id, 1)
    const next = await release([['/index.html', '<h1>Second release</h1>']])
    expect(await (await visit('/')).text()).toBe('<h1>Second release</h1>')
    expect((await send('save', id, 2, noEdits())).status).toBe(409)
    expect((await call('?path=/index.html')).data).toMatchObject({
      release: next,
      revision: 0,
      edited: false,
    })
    await DB.prepare('UPDATE site_channels SET active=? WHERE id=1').bind(id).run()
    expect(await (await visit('/')).text()).toContain('Our past')
  })
  it('repeats the release, revision and session checks inside the write', async () => {
    const id = await release(files)
    const other = await release(files, false)
    const body = { action: 'save', path: '/index.html', release: id, revision: 0, edits: noEdits() }
    const get = env.FILES.get
    const during = (sql) => {
      env.FILES.get = async (...args) => {
        await DB.prepare(sql).run()
        return get(...args)
      }
    }
    during(`UPDATE site_channels SET active='${other}'`)
    expect((await call('', { body })).status).toBe(409)
    during("UPDATE member_sessions SET revoked_at='now'")
    expect((await call('', { body: { ...body, release: other } })).status).toBe(409)
    expect(await DB.prepare('SELECT count(*) AS n FROM bundle_edits').first('n')).toBe(0)
  })
  it('declines oversized and non-UTF-8 pages and explains script-drawn ones', async () => {
    const id = await release([
      ['/index.html', '<div id="root"></div>'],
      ['/big.html', '<p>' + 'x'.repeat(1_000_001) + '</p>'],
    ])
    expect((await call('?path=/index.html')).data.notices[0]).toMatch(/No editable text/)
    expect((await call('?path=/big.html')).status).toBe(413)
    const { object_id } = await DB.prepare(
      "SELECT object_id FROM site_assets WHERE path='/index.html'",
    ).first()
    await env.FILES.put('website/releases/' + id + '/' + object_id, new Uint8Array([0xff, 0xfe, 0x3c]))
    expect((await call('?path=/index.html')).status).toBe(422)
  })
})

it('parses, saves and publishes inside the Workers runtime with D1 and R2', async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `import { bundleEditorRoute } from './worker/bundle-editor'
        import { serveRelease } from './worker/site-releases'
        export default { async fetch(request, env) {
          if (new URL(request.url).origin === env.WEBSITE_ORIGIN) return serveRelease(request, env)
          const auth = { member: { id: 'owner', role: 'admin' }, sessionHash: 'hash' }
          try { return await bundleEditorRoute(request, env, auth) }
          catch (error) { return Response.json({ error: error.message }, { status: error.status ?? 500 }) }
        } }`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    external: ['cloudflare:*', 'node:*'],
  })
  const mf = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'bundle-editor-test',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: outputFiles[0].text } },
          },
          env: {
            DB: { type: 'd1', id: 'bundle-editor-test' },
            FILES: { type: 'r2', name: 'bundle-editor-test' },
            WEBSITE_BUNDLES: { type: 'text', value: 'true' },
            WEBSITE_ORIGIN: { type: 'text', value: site },
          },
        },
      },
    ],
  })
  try {
    const db = await mf.getD1Database('DB')
    for (const name of ['0038_site_releases', '0059_bundle_edits'])
      for (const sql of readFileSync('migrations/' + name + '.sql', 'utf8').split(';'))
        if (sql.trim()) await db.prepare(sql).run()
    await db.batch(
      [
        'CREATE TABLE member_sessions(token_hash TEXT,expires_at TEXT,revoked_at TEXT)',
        "INSERT INTO member_sessions VALUES('hash','2999-01-01',NULL)",
        "INSERT INTO site_releases VALUES('one','now',1,'[]',1)",
        `INSERT INTO site_assets VALUES('one','/index.html','object',${Buffer.byteLength(fixture)})`,
        "UPDATE site_channels SET active='one'",
      ].map((sql) => db.prepare(sql)),
    )
    await (await mf.getR2Bucket('FILES')).put('website/releases/one/object', fixture)
    const post = async (body) => {
      const response = await mf.dispatchFetch(api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: '/index.html', release: 'one', ...body }),
      })
      return { status: response.status, data: await response.json() }
    }
    const opened = await (await mf.dispatchFetch(api + '?path=/index.html')).json()
    expect(opened).toMatchObject({ revision: 0, release: 'one' })
    const copy = { [textIds(parsePage(fixture)).Story]: 'Notre passé & 😀' }
    expect(await post({ action: 'save', revision: 0, edits: { ...noEdits(), copy } })).toMatchObject({
      data: { revision: 1 },
    })
    expect((await post({ action: 'save', revision: 0, edits: noEdits() })).status).toBe(409)
    expect(await post({ action: 'publish', revision: 1 })).toMatchObject({
      data: { revision: 2, edited: true },
    })
    expect(await (await mf.dispatchFetch(site + '/')).text()).toBe(
      fixture.replace('>Story<', '>Notre passé &amp; 😀<'),
    )
    expect((await (await mf.dispatchFetch(api)).json()).pages).toEqual([
      { path: '/index.html', url: site + '/', edited: true, draft: false },
    ])
  } finally {
    await mf.dispose()
  }
}, 30000)
