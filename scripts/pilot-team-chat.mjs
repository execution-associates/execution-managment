// Two people chat in real browsers: live delivery, threads, pasted screenshots, retries, offline and access.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const { page: admin, browser, url, env, admin: signIn, stop } = await startPilot({ MCP_TOKEN: '' })
const shots = process.env.CRM_PILOT_SCREENSHOTS
if (shots) mkdirSync('test-results', { recursive: true })
const shoot = (page, name) =>
  shots ? page.screenshot({ path: 'test-results/chat-' + name + '.png' }) : undefined
const button = (page, name) => page.getByRole('button', { name, exact: true })
const problems = []
const watch = (page) => page.on('pageerror', (e) => problems.push(e.message))
const call = (page, path, body, method = body ? 'POST' : 'GET') =>
  page.evaluate(
    async ([path, body, method]) => {
      const response = await fetch('/api/' + path, {
        method,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      })
      return { status: response.status, data: await response.json().catch(() => null) }
    },
    [path, body, method],
  )
const row = (page, text) => page.locator('.tc-main .tc-message').filter({ hasText: text })
const main = (page) => page.locator('.tc-main .tc-composer textarea')
const threadBox = (page) => page.locator('.tc-thread .tc-composer textarea')
const say = async (page, text, box = main(page)) => {
  await box.fill(text)
  await box.press('Enter')
}
// A real clipboard event, the way browsers deliver a screenshot.
const paste = (box, name = 'image.png') =>
  box.evaluate(
    (el, [data, name]) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([bytes], name, { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    },
    [png.toString('base64'), name],
  )
const tool = async (page, message, name) => {
  await message.hover()
  await message.getByRole('button', { name, exact: true }).click()
}
try {
  watch(admin)
  await signIn()
  await admin.getByText('Start blank', { exact: true }).click()
  await admin.locator('.topbar').waitFor()

  // Chat is off until an administrator turns it on.
  assert.equal(await admin.locator('nav').getByRole('button', { name: 'Chat', exact: true }).count(), 0)
  assert.equal((await call(admin, 'chat/sync')).status, 403)
  const { data: snapshot } = await call(admin, 'workspace')
  const teammate = { role: 'member', access: ['Overview', 'Files'], quotaGB: 1, active: true }
  snapshot.workspace.members[0].name = 'Ada Admin'
  snapshot.workspace.contacts.push({
    id: 'rae',
    name: 'Rae Harbor',
    company: 'Harbor Light',
    email: '',
    phone: '',
    smsConsent: false,
    emailConsent: false,
    notes: '',
  })
  snapshot.workspace.projects.push({
    id: 'launch',
    name: 'Website launch',
    dealId: '',
    ownerId: 'sam',
    due: '',
    description: '',
  })
  snapshot.workspace.members.push(
    {
      ...teammate,
      access: ['Overview', 'Files', 'Contacts', 'Projects'],
      id: 'sam',
      name: 'Sam Rivers',
      email: 'sam@example.com',
    },
    { ...teammate, id: 'kim', name: 'Kim Stone', email: 'kim@example.com' },
  )
  assert.equal(
    (await call(admin, 'workspace', { revision: snapshot.revision, workspace: snapshot.workspace }, 'PUT'))
      .status,
    200,
  )
  const join = async (memberId, viewport = { width: 1280, height: 860 }) => {
    const { data } = await call(admin, 'invites', { memberId, manual: true })
    assert.ok(data.token, 'Expected a private invitation: ' + JSON.stringify(data))
    const context = await browser.newContext({ viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    watch(page)
    await page.goto(url)
    const login = await call(page, 'login', { token: data.token, passphrase: 'correct horse battery staple' })
    assert.equal(login.status, 200)
    await page.goto(url + '/#Overview')
    await page.reload()
    await page.locator('.topbar').waitFor()
    return page
  }
  await admin.reload()
  await admin.locator('.topbar').waitFor()
  await button(admin, 'Create').click()
  await admin.getByRole('button', { name: /Module marketplace/ }).click()
  await admin.locator('.launch-card').getByText('Chat', { exact: true }).click()
  await button(admin, 'Turn on Chat').click()
  await admin.getByRole('heading', { name: 'general' }).first().waitFor()

  const sam = await join('sam')
  await navigateTo(sam, 'Chat')
  await sam.getByRole('heading', { name: 'general' }).first().waitFor()
  // Drive the live connection, not the fallback timer.
  const live = sam.waitForEvent('websocket')
  await sam.reload()
  const socket = await live
  await sam.getByRole('heading', { name: 'general' }).first().waitFor()
  assert.match(socket.url(), /\/api\/chat\/live$/)

  await sam.waitForTimeout(700)
  let started = Date.now()
  await say(admin, 'Good morning team, **launch** is today')
  await row(sam, 'Good morning team').waitFor()
  const delay = Date.now() - started
  assert.ok(delay < 2500, 'Live delivery took ' + delay + ' ms')
  assert.equal(await row(sam, 'Good morning team').locator('strong').innerText(), 'launch')

  // Mentions complete from the keyboard and reach an unread badge on another page.
  await navigateTo(sam, 'Overview')
  await main(admin).fill('Can you check this @Sa')
  await admin.getByRole('option', { name: /Sam Rivers/ }).waitFor()
  await main(admin).press('Enter')
  await main(admin).pressSequentially('please')
  await main(admin).press('Enter')
  await row(admin, 'Can you check this @Sam Rivers please').waitFor()
  await sam.locator('nav').getByRole('button', { name: 'Chat 1', exact: true }).waitFor()
  await navigateTo(sam, 'Chat')
  await row(sam, 'Can you check this').waitFor()
  await sam.locator('nav').getByRole('button', { name: 'Chat', exact: true }).waitFor()

  // A thread stays out of the channel, follows both people and keeps its own unread count.
  await tool(sam, row(sam, 'Good morning team'), 'Reply in thread')
  await threadBox(sam).waitFor()
  await say(sam, 'Checklist is ready', threadBox(sam))
  await sam.locator('.tc-thread .tc-message').filter({ hasText: 'Checklist is ready' }).waitFor()
  await row(admin, 'Good morning team')
    .getByRole('button', { name: /1 reply/ })
    .waitFor()
  assert.equal(await row(admin, 'Checklist is ready').count(), 0)
  await admin
    .locator('.tc-side')
    .getByRole('button', { name: /^Threads 1/ })
    .click()
  await admin.getByRole('button', { name: /Good morning team/ }).click()
  await admin.locator('.tc-thread .tc-message').filter({ hasText: 'Checklist is ready' }).waitFor()
  await admin.locator('.tc-side').getByRole('button', { name: 'Threads', exact: true }).waitFor()

  // Paste a screenshot into the thread, with no text.
  await paste(threadBox(admin))
  await admin
    .locator('.tc-thread .tc-uploads')
    .getByText(/^Screenshot .*\.png$/)
    .waitFor()
  await admin.locator('.tc-thread .tc-uploads progress').waitFor({ state: 'detached' })
  await admin.locator('.tc-thread').getByLabel('Also send to channel').check()
  await admin.locator('.tc-thread').getByRole('button', { name: 'Send message' }).click()
  const pasted = sam.locator('.tc-thread .tc-image img')
  await pasted.waitFor()
  await sam.waitForFunction(() => document.querySelector('.tc-thread .tc-image img')?.naturalWidth === 1)
  await sam.locator('.tc-main .tc-message').filter({ hasText: 'Replied in a thread' }).waitFor()
  await shoot(sam, 'thread')
  await sam.getByRole('button', { name: 'Close thread' }).click()

  // Paste into the channel, attach a document, and recover from a failed upload.
  await sam.route('**/api/chat/conversations/*/files', (route) => route.abort(), { times: 1 })
  await paste(main(sam))
  await sam.getByText('Connection lost.').waitFor()
  assert.equal(await button(sam, 'Send message').isDisabled(), true)
  await sam.getByRole('button', { name: /^Retry Screenshot/ }).click()
  await sam.locator('.tc-main input[type=file]').setInputFiles({
    name: 'Plan & budget.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('budget'),
  })
  await sam.locator('.tc-uploads progress').first().waitFor({ state: 'detached' })
  await sam.waitForFunction(() => !document.querySelector('.tc-uploads progress'))
  await say(sam, 'Here are the files')
  await admin
    .locator('.tc-side')
    .getByRole('button', { name: /general/ })
    .click()
  await row(admin, 'Here are the files').locator('.tc-image img').waitFor()
  await row(admin, 'Here are the files').getByText('Plan & budget.txt').waitFor()
  const download = admin.waitForEvent('download')
  await row(admin, 'Here are the files').getByRole('link', { name: 'Download Plan & budget.txt' }).click()
  assert.equal((await download).suggestedFilename(), 'Plan & budget.txt')
  await row(admin, 'Here are the files')
    .getByRole('button', { name: 'Save Plan & budget.txt to Files' })
    .click()
  await admin.getByText('Saved to your Files').waitFor()

  // A send that loses its reply is retried without posting twice.
  let dropped = false
  await sam.route('**/api/chat/conversations/*/messages', async (route) => {
    if (route.request().method() !== 'POST' || dropped) return route.continue()
    dropped = true
    await route.fetch()
    await route.abort()
  })
  await say(sam, 'Sent exactly once')
  await row(admin, 'Sent exactly once').waitFor()
  await sam.waitForFunction(
    () =>
      [...document.querySelectorAll('.tc-main .tc-message')].filter((e) =>
        e.textContent.includes('Sent exactly once'),
      ).length === 1,
  )
  const again = sam.getByRole('button', { name: 'Try again' })
  if (await again.isVisible()) await again.click()
  await again.waitFor({ state: 'detached' })
  await sam.waitForTimeout(400)
  assert.equal(await row(admin, 'Sent exactly once').count(), 1)
  assert.equal(await row(sam, 'Sent exactly once').count(), 1)
  await sam.unroute('**/api/chat/conversations/*/messages')

  // Reactions, edits and deletion arrive live.
  await tool(admin, row(admin, 'Sent exactly once'), 'Add reaction')
  await row(admin, 'Sent exactly once').getByRole('button', { name: '🎉', exact: true }).click()
  await row(sam, 'Sent exactly once').getByRole('button', { name: '🎉 Ada Admin' }).waitFor()
  await tool(sam, row(sam, 'Sent exactly once'), 'More actions')
  await button(sam, 'Edit').click()
  await sam.getByLabel('Edit message').fill('Edited in place')
  await sam.getByLabel('Edit message').press('Enter')
  await row(admin, 'Edited in place').getByText('(edited)').waitFor()
  await tool(sam, row(sam, 'Edited in place'), 'More actions')
  await button(sam, 'Delete').click()
  await button(sam, 'Delete message').click()
  await row(admin, 'Message deleted').waitFor()

  // Missed messages arrive after a lost connection.
  await sam.context().setOffline(true)
  await say(admin, 'Sent while Sam was offline')
  await row(admin, 'Sent while Sam was offline').waitFor()
  await main(sam).fill('Draft survives')
  await sam.context().setOffline(false)
  await row(sam, 'Sent while Sam was offline').waitFor({ timeout: 12000 })
  await sam.reload()
  await main(sam).waitFor()
  assert.equal(await main(sam).inputValue(), 'Draft survives')
  await main(sam).fill('')

  // A private channel is invisible to an administrator who is not in it.
  await button(sam, 'Browse or create channels').click()
  await button(sam, 'Create a channel').click()
  await sam.getByLabel('Name', { exact: true }).fill('Deal Room')
  await sam.getByLabel(/^Private\./).check()
  await button(sam, 'Create channel').click()
  await sam.getByRole('heading', { name: 'deal-room' }).first().waitFor()
  await say(sam, 'confidential number 4417')
  await row(sam, 'confidential number').waitFor()
  const link = await sam.evaluate(() => location.hash)
  await admin.locator('.tc-side').getByRole('button', { name: 'Search messages' }).click()
  await admin.getByLabel('Search messages', { exact: true }).last().fill('4417')
  await admin.getByText('No messages found.').waitFor()
  assert.equal(await admin.locator('.tc-side').getByText('deal-room').count(), 0)
  await admin.goto(url + '/' + link)
  await admin.getByText('This conversation is unavailable.').waitFor()

  // Direct messages, search and links to a message.
  const kim = await join('kim', { width: 390, height: 844 })
  await navigateTo(kim, 'Chat')
  await kim.locator('.tc-side').waitFor()
  await sam.locator('.tc-side').getByRole('button', { name: 'New direct message' }).click()
  await sam.getByLabel('Kim Stone', { exact: true }).check()
  await button(sam, 'Start conversation').click()
  await sam.getByRole('heading', { name: 'Kim Stone' }).first().waitFor()
  await say(sam, 'Lunch at noon?')
  await kim
    .locator('.tc-side')
    .getByRole('button', { name: /Sam Rivers.*1/ })
    .waitFor()
  await shoot(kim, 'phone-list')
  await kim
    .locator('.tc-side')
    .getByRole('button', { name: /Sam Rivers/ })
    .click()
  await row(kim, 'Lunch at noon?').waitFor()
  await say(kim, 'Yes')
  await button(kim, 'Send message')
    .click({ timeout: 1000 })
    .catch(() => {})
  await row(sam, 'Yes').waitFor()
  assert.ok(
    await kim.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'The phone layout must not scroll sideways',
  )
  await shoot(kim, 'phone')
  await tool(sam, row(sam, 'Lunch at noon?'), 'Reply in thread')
  await say(sam, 'Tacos', threadBox(sam))
  await row(kim, 'Lunch at noon?')
    .getByRole('button', { name: /1 reply/ })
    .click()
  await kim.locator('.tc-thread').getByText('Tacos').waitFor()
  assert.equal(await kim.locator('.tc-main').isVisible(), false)
  await shoot(kim, 'phone-thread')
  await sam.keyboard.press('Control+k')
  await sam.getByLabel('Search workspace', { exact: true }).last().fill('confidential')
  await sam.getByRole('button', { name: /confidential number 4417/ }).click()
  await row(sam, 'confidential number').waitFor()

  // Record links show details only to people who may open the record.
  await sam
    .locator('.tc-side')
    .getByRole('button', { name: /general/ })
    .click()
  await main(sam).press('/')
  await sam.getByLabel('Find a record').fill('rae')
  await sam.getByRole('button', { name: /Rae Harbor/ }).click()
  await say(sam, 'Call them today')
  await row(sam, 'Call them today')
    .getByRole('button', { name: /Rae Harbor/ })
    .waitFor()
  await button(kim, 'Close thread').click()
  await button(kim, 'Back to conversations').click()
  await kim
    .locator('.tc-side')
    .getByRole('button', { name: /general/ })
    .click()
  await row(kim, 'Call them today').getByText('You don’t have access').waitFor()
  await kim.waitForFunction(() => {
    const el = document.querySelector('.tc-main .tc-scroll')
    return el.scrollHeight - el.scrollTop - el.clientHeight < 3
  })
  assert.equal(await kim.getByText('Rae Harbor').count(), 0)

  // A private file asks its owner before anyone else can open it.
  const upload = await sam.evaluate(async () => {
    const form = new FormData()
    form.append('file', new File(['numbers'], 'Forecast.txt', { type: 'text/plain' }))
    return (await fetch('/api/files', { method: 'POST', body: form })).status
  })
  assert.equal(upload, 201)
  await button(sam, 'Link a record').click()
  await sam.getByLabel('Find a record').fill('forecast')
  await sam.getByRole('button', { name: /Forecast\.txt/ }).click()
  await button(sam, 'Share with people here now').click()
  await sam.getByLabel('Linked records').getByText('Forecast.txt').waitFor()
  await say(sam, 'Numbers attached')
  await row(kim, 'Numbers attached')
    .getByRole('button', { name: /Forecast\.txt/ })
    .waitFor()

  // A message becomes a task, with a link back in its thread.
  await tool(sam, row(sam, 'Call them today'), 'More actions')
  await button(sam, 'Create task').click()
  await sam.getByLabel('Task', { exact: true }).waitFor()
  await sam.locator('dialog').getByRole('button', { name: 'Create task' }).click()
  await row(sam, 'Call them today')
    .getByRole('button', { name: /1 reply/ })
    .click()
  await sam
    .locator('.tc-thread')
    .getByRole('button', { name: /Call them today.*Website launch/ })
    .waitFor()
  await button(sam, 'Close thread').click()
  await shoot(sam, 'records')

  // A project carries its own discussion, listed in Chat for people who take part.
  await navigateTo(sam, 'Projects')
  await sam.getByRole('button', { name: 'Discussion', exact: true }).click()
  await say(sam, 'Is the copy final? @Ada Admin', sam.locator('dialog .tc-composer textarea'))
  await sam.locator('dialog .tc-message').getByText('Is the copy final?').waitFor()
  await shoot(sam, 'discussion')
  await admin.goto(url + '/#Chat')
  await admin.reload()
  await admin
    .locator('.tc-side')
    .getByRole('button', { name: /Website launch.*1/ })
    .click()
  await row(admin, 'Is the copy final?').waitFor()
  assert.equal((await call(kim, 'chat/records', { kind: 'project', id: 'launch' })).status, 404)

  // An alert service posts through a bot, live, and shows as one.
  await admin.goto(url + '/#Chat')
  await admin.reload()
  await button(admin, 'Manage bots').click()
  await admin.getByLabel('New bot name').fill('Watchtower')
  await button(admin, 'Add bot').click()
  await admin.getByRole('region', { name: 'Watchtower' }).waitFor()
  await button(admin, 'Close').click()
  await button(admin, 'Conversation details').click()
  await button(admin, 'Close').click()
  await sam.goto(url + '/#Chat')
  await sam.reload()
  await button(sam, 'Browse or create channels').click()
  await button(sam, 'Create a channel').click()
  await sam.getByLabel('Name', { exact: true }).fill('alerts')
  await sam.getByRole('checkbox', { name: 'Watchtower (bot)' }).check()
  await sam.getByRole('checkbox', { name: 'Ada Admin' }).check()
  await button(sam, 'Create channel').click()
  await sam.getByRole('heading', { name: 'alerts' }).first().waitFor()
  await admin.locator('.tc-side').getByRole('button', { name: 'alerts', exact: true }).waitFor()
  await button(admin, 'Manage bots').click()
  await button(admin, 'Create posting address').click()
  const address = await admin.locator('.tc-secret code').innerText()
  await shoot(admin, 'bots')
  const posted = await fetch(address, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Website is back up' }),
  })
  assert.equal(await posted.text(), 'ok')
  await row(sam, 'Website is back up').getByText('Bot', { exact: true }).waitFor()
  await button(admin, 'Create MCP key').click()
  await admin.locator('.tc-secret').getByText('MCP key').waitFor()
  const botKey = await admin.locator('.tc-secret code').innerText()
  const rpc = await fetch(url + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + botKey },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'chat_list', arguments: {} },
    }),
  })
  const [alerts] = JSON.parse((await rpc.json()).result.content[0].text)
  assert.equal(alerts.name, 'alerts')
  await fetch(url + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + botKey },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'chat_post',
        arguments: { conversationId: alerts.id, text: 'Checked by the bot @Sam Rivers' },
      },
    }),
  })
  await row(sam, 'Checked by the bot').getByText('@Sam Rivers').waitFor()

  // The person in charge writes its instructions, and it works with their files until that is switched off.
  const asBot = async (method, params = {}) => {
    const response = await fetch(url + '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + botKey },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method, params }),
    })
    return (await response.json()).result
  }
  await button(admin, 'Settings').last().click()
  await admin.getByLabel('Instructions', { exact: true }).fill('Report outages in plain words.')
  const saving = admin.waitForResponse(
    (r) => r.url().endsWith('/api/chat/bots') && r.request().method() === 'POST',
  )
  await button(admin, 'Save instructions').click()
  assert.equal((await saving).status(), 200)
  assert.match((await asBot('initialize')).instructions, /Report outages in plain words\./)
  const saved = await asBot('tools/call', {
    name: 'file_save',
    arguments: { name: 'outage.csv', content: 'site,minutes' },
  })
  assert.equal(JSON.parse(saved.content[0].text).name, 'outage.csv')
  await shoot(admin, 'bot-settings')
  const filesOff = admin.waitForResponse(
    (r) => r.url().endsWith('/api/chat/bots') && r.request().method() === 'POST',
  )
  await admin.locator('.tc-bot-access').getByLabel('Files').click()
  assert.equal((await filesOff).status(), 200)
  assert.ok(!(await asBot('tools/list')).tools.some((t) => t.name === 'file_save'))
  await button(admin, 'Turn off').click()
  await button(admin, 'Turn off Watchtower').click()
  await button(admin, 'Turn on').click()
  await button(admin, 'Create MCP key').waitFor()
  await button(admin, 'Close').click()

  // Suspending someone ends their access immediately.
  const { data: now } = await call(admin, 'workspace')
  now.workspace.members.find((m) => m.id === 'kim').active = false
  assert.equal(
    (await call(admin, 'workspace', { revision: now.revision, workspace: now.workspace }, 'PUT')).status,
    200,
  )
  assert.equal((await call(kim, 'chat/sync')).status, 401)

  await admin.goto(url + '/#Chat')
  await admin.reload()
  await row(admin, 'Good morning team').waitFor()
  await shoot(admin, 'desktop')
  if (shots) {
    await admin.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    await admin.waitForTimeout(400)
    await shoot(admin, 'dark')
  }
  assert.deepEqual(problems, [])
  console.log(
    'Team chat passed on ' +
      (env.RUNTIME ?? process.env.CRM_E2E_TARGET ?? 'vm') +
      '. Live delivery ' +
      delay +
      ' ms.',
  )
} catch (error) {
  if (shots) {
    let i = 0
    for (const context of browser.contexts())
      for (const p of context.pages())
        await p.screenshot({ path: 'test-results/chat-failure-' + i++ + '.png' }).catch(() => {})
  }
  console.error(problems)
  throw error
} finally {
  await stop()
}
