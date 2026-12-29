// Headless Overview pilot with synthetic data and all requests intercepted.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const source = [
  "import {createRoot} from 'react-dom/client'",
  "import {Search,Sparkles,RefreshCw,Plus} from 'lucide-react'",
  "import './src/app.css'; import './src/shell.css'; import './src/studio.css'",
  "import {Navigation} from './src/Navigation'",
  "import {MenuSwitch,ThemeSwitch,useAppearance} from './src/Appearance'",
  "import {Avatar} from './src/ui'",
  "import {emptyWorkspace} from './src/model'",
  "import Overview from './src/Overview'",
  "import {NotificationCenter} from './src/DashboardTools'",
  "const me={id:'demo',name:'Test User',active:true,role:window.role,access:['Projects']}",
  "const data={...emptyWorkspace(),tasks:[{id:'1',title:'Follow up',due:'2020-01-03',assigneeId:'demo'}],stages:[{name:'Proposals',id:'p',outcome:'open',color:'teal'}],deals:[{id:'d',value:1,stageId:'p'}]}",
  "const props={me,data,go:(section,id)=>{window.where=[section,id]},demo:window.sample,unread:4,section:'Overview',contactCount:50120,dealTotals:{p:{count:1020,value:93015}}}",
  'function App(){',
  "const appearance=useAppearance('demo'); window.setMissingDetails=appearance.chooseMissingDetails",
  "return <div className='shell home' data-menu={appearance.position}><div className='surface'><header className='topbar'>",
  '<Navigation {...props} can={()=>true} position={appearance.position}/>',
  "<div className='top-actions'>{props.demo&&<button className='sample'>Sample workspace</button>}<button className='finder'><Search size={16}/><span>Search</span><kbd>Ctrl K</kbd></button>",
  "<button className='icon-btn studio-open'><Sparkles/><span>AI chat</span></button><NotificationCenter {...props}/>",
  "<MenuSwitch appearance={appearance}/><ThemeSwitch appearance={appearance}/>{!props.demo&&<button className='icon-btn'><RefreshCw/></button>}",
  "<button className='create btn primary'><Plus/>Create</button><button className='account'><Avatar name={me.name}/></button></div>",
  '</header><main><Overview {...props} theme={appearance.theme} openImport={()=>window.imported=true} voice={()=>window.voice=true}/></main>',
  '</div></div>}',
  'createRoot(document.body).render(<App/>)',
].join('\n')
const { outputFiles } = await build({
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: source },
  bundle: true,
  jsx: 'automatic',
  write: false,
  outdir: 'build',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['/*.webp', '/*.png'],
})
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(4500)
  const errors = [],
    calls = []
  let role = 'admin',
    sample = false,
    failed = false
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const req = route.request()
    const { origin, pathname } = new URL(req.url())
    if (origin !== 'https://crm.example') return route.abort()
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><body><script>window.role="' +
          role +
          '";window.sample=' +
          sample +
          '</script><script src="/index.js"></script>',
      })
    if (pathname === '/index.js' || pathname === '/style.css') {
      const css = pathname.endsWith('.css')
      return route.fulfill({
        contentType: css ? 'text/css' : 'application/javascript',
        body: outputFiles.find((f) => f.path.endsWith(css ? '.css' : '.js')).text,
      })
    }
    if (pathname.startsWith('/api/')) {
      calls.push(req.method() + ' ' + pathname)
      if (failed && pathname === '/api/voice')
        return route.fulfill({ status: 503, json: { error: 'unavailable' } })
      const responses = {
        '/api/calendar-links': { published: false, sources: [], events: [] },
        '/api/mail': { messages: [] },
        '/api/assistant/client': { client: 'codex', online: false },
        '/api/assistant': { connections: { sample: { configured: true } } },
        '/api/voice': { prepared: true, saved: { provider: 'vonage', account: 'SENSITIVE', enabled: true } },
        '/api/integrations': { configured: { resend: true }, automationEnabled: false },
        '/api/providers/status': { oauth: false, client: true, stored: ['SENSITIVE'] },
        '/api/outbox': { items: [{ status: 'failed', updatedAt: Date.now(), subject: 'SENSITIVE' }] },
      }
      if (responses[pathname]) return route.fulfill({ json: responses[pathname] })
    }
    return route.abort()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const dialog = page.locator('dialog[open]')
  const load = async () => {
    await page.goto('https://crm.example')
    await button('Customize dashboard').waitFor()
  }
  await load()
  assert.equal(await page.locator('.metrics strong').first().textContent(), '$93,015')
  assert.match(await page.locator('.metric').first().textContent(), /1020 open deals/)
  assert.equal(await page.locator('.metric').count(), 4)
  const details = page.locator('.missing-details')
  const bar = details.locator('summary')
  const body = details.locator('.missing-details-body')
  await bar.click()
  const originalBodyColor = await body.evaluate((node) => getComputedStyle(node).backgroundColor)
  const originalAccent = await page.locator('html').getAttribute('data-accent')
  await page.evaluate(() => window.setMissingDetails('deep-purple'))
  await page.waitForFunction(() => document.documentElement.dataset.missingDetails === 'deep-purple')
  assert.equal(await bar.evaluate((node) => getComputedStyle(node).backgroundColor), 'rgb(64, 32, 82)')
  assert.equal(await body.evaluate((node) => getComputedStyle(node).backgroundColor), originalBodyColor)
  assert.equal(await page.locator('html').getAttribute('data-accent'), originalAccent)
  await load()
  assert.equal(await bar.evaluate((node) => getComputedStyle(node).backgroundColor), 'rgb(64, 32, 82)')
  await page.evaluate(() => window.setMissingDetails('default'))
  await page.waitForFunction(() => document.documentElement.dataset.missingDetails === 'default')
  assert.notEqual(await bar.evaluate((node) => getComputedStyle(node).backgroundColor), 'rgb(64, 32, 82)')

  await page.getByRole('button', { name: /Import from CRM/ }).click()
  assert.equal(await page.evaluate(() => window.imported), true)
  await button('Dismiss checklist').click()
  await page.reload()
  await button('Customize dashboard').click()
  assert.equal(await button('Dismiss checklist').count(), 0)
  await dialog.getByLabel('Payments received', { exact: true }).uncheck()
  await dialog.getByLabel('Contacts', { exact: true }).check()
  await button('Move Contacts up').click()
  await dialog.getByLabel('Inbox', { exact: true }).uncheck()
  await dialog.getByLabel('Agenda', { exact: true }).uncheck()
  await button('Save layout').click()
  calls.length = 0
  await load()
  assert.equal(await page.locator('.metric strong').nth(2).textContent(), '50,120')
  assert.equal(await page.locator('.overview-message').count(), 0)
  assert.deepEqual(calls, [])
  await button('Notifications').click()
  await dialog.getByText('1 workflow delivery failed').waitFor()
  assert.ok(!(await dialog.innerText()).includes('SENSITIVE'))
  await dialog.getByText('1 workflow delivery failed').click()
  assert.deepEqual(await page.evaluate(() => window.where), ['Workflows', 'outbox'])
  await button('Integration health').click()
  await dialog.getByText('Authorize', { exact: true }).waitFor()
  assert.ok(!(await dialog.innerText()).includes('SENSITIVE'))
  failed = true
  await button('Refresh checks').click()
  await dialog.getByRole('button', { name: /Phone support.*Unavailable/ }).waitFor()
  await dialog.getByText('Resend', { exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.where), ['Settings', 'resend'])
  assert.ok(calls.every((call) => call.startsWith('GET ')))
  async function checkWidths() {
    for (const width of [1440, 1321, 1301, 1281, 1200, 1161, 1024, 1001, 780, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await page.waitForFunction(
        (small) => Boolean(document.querySelector('.mobile-menu')) === small,
        width <= 1000,
      )
      const span = await page.evaluate(() =>
        Math.max(
          document.documentElement.scrollWidth,
          document.querySelector('.top-actions').getBoundingClientRect().right,
        ),
      )
      if (span > width + 1)
        console.log(
          await page.evaluate(() =>
            Array.from(document.querySelectorAll('*'))
              .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
              .map((el) => el.tagName + '.' + el.className),
          ),
        )
      assert.ok(span <= width + 1, 'Overflow at ' + width + 'px, content ' + span)
    }
  }
  await checkWidths()
  await button('Switch to After Hours (dark)').click()
  await page.locator('.overview-queue').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Messages', exact: true }).count(), 0)
  await button('Customize dashboard').click()
  await button('Restore defaults').click()
  await button('Save layout').click()
  await button('Dismiss checklist').waitFor()
  await button('Notifications').click()
  await dialog.getByText('Follow up', { exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.where), ['Projects', 'task:1'])
  role = 'member'
  await load()
  calls.length = 0
  assert.equal(await button('Integration health').count(), 0)
  await button('Notifications').click()
  assert.ok(!(await dialog.innerText()).includes('unread'))
  assert.deepEqual(calls, [])
  role = 'admin'
  sample = true
  await load()
  await button('Switch to Pacific (light)').click()
  await checkWidths()
  await button('Integration health').click()
  await dialog.getByText(/Sample workspace/).waitFor()
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
  console.log(
    'Dashboard pilot passed. Layout, navigation, permissions, large totals, read-only checks and responsive widths verified.',
  )
} finally {
  await browser.close()
}
