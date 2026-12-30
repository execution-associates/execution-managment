import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import tls from 'node:tls'

const checkoutId = 'cs_test_pilot_01'
const checkoutUrl = 'https://checkout.example.invalid/pilot'
const webhookSecret = 'synthetic-stripe-webhook-key'
const publicOrigin = 'https://crm.example.invalid'

function mockProviders(directory) {
  const log = (provider, data) =>
    appendFileSync(join(directory, 'pilot-provider-log'), JSON.stringify({ provider, data }) + '\n')
  const cloudflare = /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[^/]+\/email\/sending\/send$/
  const twilio = /^https:\/\/api\.twilio\.com\/2010-04-01\/Accounts\/[^/]+\/Messages\.json$/
  let resendAttempts = 0
  globalThis.fetch = async (address, options) => {
    const url = String(address)
    const profiles = {
      'https://graph.facebook.com/v24.0/me?fields=id,name,category': {
        id: '3456',
        name: 'Page',
        category: 'Retail',
      },
      'https://graph.instagram.com/v24.0/me?fields=user_id,username': { user_id: '2345', username: 'Pilot' },
      'https://api.linkedin.com/v2/userinfo': { sub: 'abc', name: 'Tester' },
      'https://api.x.com/2/users/me': { data: { id: '123', username: 'pilot' } },
    }
    if (Object.hasOwn(profiles, url)) return Response.json(profiles[url])
    if (url === 'https://robinreach.com/api/v1/social_profiles') {
      assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer synthetic-robin-key')
      return Response.json([
        { id: 'pilot-facebook', platform: 'facebook', name: 'Robin Page' },
        { id: 104, platform: 'tiktok', name: 'TikTok Robin' },
      ])
    }
    if (url === 'https://post.adaptlypost.com/post/api/v1/social-accounts') {
      assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer synthetic-adapt-key')
      return Response.json([
        { id: 'pilot-facebook', platform: 'FACEBOOK', displayName: 'Adapt Page', status: 'active' },
        { id: 'tt-adapt', platform: 'TIKTOK', displayName: 'TikTok Adapt', status: 'active' },
      ])
    }
    if (url.startsWith('https://api.zernio.com/v2/')) {
      const facebook = {
        id: 'pilot-facebook',
        platform: 'facebook',
        status: 'connected',
        displayName: 'Pilot Page',
      }
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer synthetic-zernio-key')
      switch (new URL(url).pathname) {
        case '/v2/accounts':
          assert.equal(options?.method, 'GET')
          return Response.json({
            data: [
              facebook,
              { id: 'tt-zernio', platform: 'tiktok', status: 'connected', displayName: 'TikTok Zernio' },
            ],
            pagination: { hasMore: false },
          })
        case '/v2/accounts/pilot-facebook':
          return Response.json(facebook)
        case '/v2/posts':
          assert.equal(options?.method, 'POST')
          assert.ok(new Headers(options?.headers).has('Idempotency-Key'))
          log('zernio', JSON.parse(options.body))
          return Response.json({ id: 'pilot-post', status: 'publishing' }, { status: 202 })
        case '/v2/jobs/job_post_pilot-post':
          return Response.json({ status: 'succeeded' })
        case '/v2/posts/pilot-post':
          return Response.json({
            id: 'pilot-post',
            platforms: [
              {
                platform: 'facebook',
                accountId: 'pilot-facebook',
                status: 'published',
                platformPostUrl: 'https://www.facebook.com/pilot/posts/1',
              },
            ],
          })
        default:
          throw new Error('Unexpected synthetic Zernio request')
      }
    }
    assert.equal(options?.method, 'POST')
    if (cloudflare.test(url)) {
      log('cloudflare', JSON.parse(options.body))
      return Response.json({ success: true, result: { message_id: 'pilot-cloudflare-id' } })
    }
    if (twilio.test(url)) {
      log('twilio', Object.fromEntries(options.body))
      return Response.json({ sid: 'SM_pilot', status: 'queued' })
    }
    switch (url) {
      case 'https://textlinksms.com/api/send-sms':
        log('textlink', JSON.parse(options.body))
        return Response.json({ ok: true })
      case 'https://api.resend.com/emails': {
        const data = JSON.parse(options.body)
        log('resend', { ...data, idempotencyKey: options.headers['Idempotency-Key'] })
        if (data.subject === 'Retry email' && resendAttempts++ === 0)
          return Response.json({}, { status: 429 })
        if (data.subject === 'Ambiguous email') return Response.json({}, { status: 503 })
        return Response.json({ id: 'pilot-resend-id' })
      }
      case 'https://oauth2.googleapis.com/token':
        log('google-token', {
          grant: options.body.get('grant_type'),
          hasVerifier: Boolean(options.body.get('code_verifier')),
        })
        return Response.json({
          access_token: 'synthetic-google-access',
          refresh_token: 'synthetic-google-refresh',
        })
      case 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send':
        log('gmail-oauth', Buffer.from(JSON.parse(options.body).raw, 'base64url').toString('utf8'))
        return Response.json({ id: 'pilot-gmail-api-id' })
      case 'https://api.stripe.com/v1/checkout/sessions':
        log('stripe', Object.fromEntries(options.body))
        return Response.json({ id: checkoutId, url: checkoutUrl })
      case 'https://backend.composio.dev/api/v3.1/tools/execute/LINKEDIN_CREATE_LINKED_IN_POST': {
        const data = JSON.parse(options.body)
        const { commentary } = data.arguments
        log('linkedin', data.arguments)
        if (commentary.startsWith('Blocked first version')) {
          for (let retry = 0; retry < 120; retry++) {
            if ((await readFile(join(directory, 'pilot-release'), 'utf8').catch(() => '')) === commentary)
              break
            await sleep(50)
          }
        }
        if (commentary === 'Synthetic definitive failure' || commentary === 'Blocked first version failure')
          return Response.json({}, { status: 400 })
        if (commentary === 'Synthetic unknown outcome') return Response.json({ successful: false })
        return Response.json({ successful: true, data: { x_restli_id: 'urn:li:share:123' } })
      }
      default:
        log('blocked', new URL(url).hostname)
        throw new Error('The pilot blocked an unexpected outbound request.')
    }
  }
  tls.connect = (options) => {
    assert.equal(options.host, 'smtp.gmail.com')
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        const line = chunk.toString()
        if (line.startsWith('EHLO ')) socket.push('250 SMTP pilot ready\r\n')
        else if (line.startsWith('AUTH PLAIN ')) socket.push('235 Accepted\r\n')
        else if (/^(MAIL FROM|RCPT TO):/.test(line)) socket.push('250 Accepted\r\n')
        else if (line === 'DATA\r\n') socket.push('354 Continue\r\n')
        else {
          assert.ok(line.endsWith('\r\n.\r\n'))
          log('gmail-smtp', line)
          socket.push('250 Accepted\r\n')
        }
        done()
      },
    })
    socket.push('220 SMTP pilot ready\r\n')
    return socket
  }
  syncBuiltinESMExports()

  // Advance the VM clock and invoke its normal minute-based scheduler only on demand.
  const now = Date.now.bind(Date)
  const interval = globalThis.setInterval
  Date.now = () => {
    try {
      return now() + JSON.parse(readFileSync(join(directory, 'pilot-clock'), 'utf8')).offset
    } catch (error) {
      if (error.code === 'ENOENT') return now()
      throw error
    }
  }
  globalThis.setInterval = (callback, delay, ...args) => {
    if (delay !== 60_000) return interval(callback, delay, ...args)
    let lastTick = ''
    return interval(async () => {
      let tick
      try {
        tick = readFileSync(join(directory, 'pilot-clock'), 'utf8')
      } catch (error) {
        if (error.code === 'ENOENT') return
        throw error
      }
      if (lastTick === tick) return
      lastTick = tick
      await callback(...args)
      const { number } = JSON.parse(tick)
      appendFileSync(join(directory, 'pilot-ticks'), number + '\n')
    }, 50)
  }
}

async function runPilot() {
  const { navigateTo, startPilot } = await import('./pilot-lib.mjs')
  const { url, page, admin, stop, dataDir } = await startPilot({
    NODE_OPTIONS: '--import=' + import.meta.url,
    EXECUTION_PILOT_PROVIDER_MOCK: '1',
    AUTOMATION_SEND_ENABLED: 'true',
    INBOX_SEND_DOMAIN: 'example.invalid',
    SOCIAL_PUBLISH_ENABLED: 'true',
    AUTOMATION_PUBLIC_URL: publicOrigin,
    AUTOMATION_UNSUBSCRIBE_SECRET: 'synthetic-unsubscribe-signing-key',
  })
  try {
    const uiErrors = []
    page.on('pageerror', (error) => uiErrors.push(error.message))
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
    )
    const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
    const dialog = page.getByRole('dialog')
    const field = (name, scope = dialog) =>
      scope
        .locator('label.field')
        .filter({ has: page.getByText(name, { exact: true }) })
        .locator('input, textarea, select')
        .or(scope.getByLabel(name, { exact: true }))
        .first()
    const click = (name, scope = page) => button(name, scope).click()
    const fill = (name, value, scope = dialog) => field(name, scope).fill(value)
    const api = async (path, options = {}) => {
      const { method = 'GET', data, headers, status = 200, maxRedirects } = options
      const response = await page.request.fetch(`${url}/api/${path}`, { method, data, headers, maxRedirects })
      assert.equal(response.status(), status, method + ' ' + path + ' ' + (await response.text()))
      return response
    }
    const json = async (path, options) => (await api(path, options)).json()
    const post = (path, data, status = 200) => json(path, { method: 'POST', data, status })
    const snapshot = () => json('workspace')
    const outbox = async () => (await json('outbox')).items
    const update = async (edit) => {
      const current = await snapshot()
      edit(current.workspace)
      return json('workspace', { method: 'PUT', data: current })
    }
    const loadLog = async (name) => {
      try {
        return (await readFile(join(dataDir, name), 'utf8')).trim().split('\n').filter(Boolean)
      } catch (error) {
        if (error.code === 'ENOENT') return []
        throw error
      }
    }
    const logs = async (provider) =>
      (await loadLog('pilot-provider-log'))
        .map(JSON.parse)
        .filter((entry) => !provider || entry.provider === provider)
    let tickNumber = 0
    let offset = 0
    const tick = async (advance = 0) => {
      offset += advance
      tickNumber++
      const next = join(dataDir, 'pilot-clock-next')
      await writeFile(next, JSON.stringify({ offset, number: tickNumber }))
      await rename(next, join(dataDir, 'pilot-clock'))
      for (let attempt = 0; attempt < 120; attempt++) {
        if ((await loadLog('pilot-ticks')).includes(String(tickNumber))) return
        await sleep(50)
      }
      throw new Error('Scheduled job did not complete at tick ' + tickNumber)
    }
    const result = async (name) => (await outbox()).find((row) => row.ruleName === name)
    const go = (name) => navigateTo(page, name)
    const showSettings = async () => {
      await go('Settings')
      await click('Integrations')
    }
    const fillCredential = async (name, values, keepOpen = false) => {
      const panel = page.getByRole('dialog', { name, exact: true })
      if (name === 'Twilio') {
        await panel.getByText(url + '/api/twilio/inbound', { exact: true }).waitFor()
        await button('Copy URL', panel).waitFor()
        assert.equal(await panel.locator('input[name="TWILIO_AUTH_TOKEN"]').count(), 0)
      }
      for (const [key, value] of Object.entries(values))
        await panel.locator(`input[name="${key}"]`).fill(value)
      await click('Save credentials', panel)
      if (!keepOpen) await panel.waitFor({ state: 'hidden' })
    }
    const saveCredential = async (name, values, keepOpen = false) => {
      await page
        .locator('.provider')
        .filter({ has: page.getByText(name, { exact: true }) })
        .click()
      await fillCredential(name, values, keepOpen)
    }
    const createContact = async ({ name, email, phone = '', consent = true }) => {
      await go('Contacts')
      await click('New contact')
      await fill('Full name', name)
      await fill('Email', email)
      if (phone) await fill('Phone', phone)
      if (consent) await field('Email consent recorded').check()
      if (consent && phone) await field('SMS consent recorded').check()
      await click('Create contact', dialog)
      await dialog.waitFor({ state: 'hidden' })
    }
    const editRule = async ({ name, trigger, channel, provider, stage, subject, body, delay, preview }) => {
      await go('Workflows')
      await click('New workflow')
      await fill('Name', name)
      await field('Trigger').selectOption(trigger)
      await field('Channel').selectOption(channel)
      await field('Provider').selectOption(provider)
      if (stage) await field('Pipeline stage').selectOption(stage)
      if (delay) await fill('Delay in minutes', String(delay))
      await click('Use starter message', dialog)
      if (subject) await fill('Subject', subject)
      await fill('Message', body)
      if (preview) await preview()
      await field('Enable workflow').check()
      await click('Create workflow', dialog)
      await dialog.waitFor({ state: 'hidden' })
    }
    const optOut = async (channel, recipient) => {
      await go('Workflows')
      await click('Record opt-out')
      await field('Channel').selectOption(channel)
      await fill(channel === 'email' ? 'Email address' : 'Phone number', recipient)
      await click('Record opt-out', dialog)
      await dialog.waitFor({ state: 'hidden' })
    }

    await admin()
    await page.getByText('Guide me through setup', { exact: true }).click()
    await fill('Company', 'Synthetic Integration Pilot', page)
    await fill('Your name', 'Pilot Admin', page)
    await fill('Your work email', 'admin@example.invalid', page)
    await page.locator('.entry-form textarea').fill('Inquiry, Proposal, Won')
    await click('Create workspace')
    await page.locator('.welcome').waitFor()
    assert.equal((await json('integrations')).automationEnabled, true)
    await go('Workflows')
    await click('Provider settings')
    await page.locator('.provider').first().waitFor()
    await saveCredential('Cloudflare Email', {
      EMAIL_FROM: 'crm@example.invalid',
      CLOUDFLARE_ACCOUNT_ID: 'pilot-account',
      CLOUDFLARE_EMAIL_API_TOKEN: 'synthetic-cloudflare-token',
    })
    await saveCredential('Resend', {
      RESEND_API_KEY: 'synthetic-resend-key',
      RESEND_FROM: 'crm@example.invalid',
    })
    await saveCredential('Twilio', {
      TWILIO_ACCOUNT_SID: 'ACpilot',
      TWILIO_API_KEY_SID: 'SKpilot',
      TWILIO_API_KEY_SECRET: 'synthetic-twilio-secret',
      TWILIO_FROM: '+14155550100',
    })
    await saveCredential('TextLink', { TEXTLINK_API_KEY: 'synthetic-textlink-key' })
    await saveCredential('Gmail app password', {
      GMAIL_USER: 'gmail-user@example.invalid',
      GMAIL_APP_PASSWORD: 'synthetic-gmail-smtp-password',
    })
    await go('Payments')
    await button('Connect Stripe').waitFor()
    await click('Request payment')
    await fill('Amount (USD)', '12.34')
    await click('Connect Stripe', dialog)
    await fillCredential('Stripe Checkout', {
      STRIPE_SECRET_KEY: 'sk_test_synthetic',
      STRIPE_WEBHOOK_SECRET: webhookSecret,
    })
    assert.equal(await field('Amount (USD)').inputValue(), '12.34')
    await click('Cancel', dialog)
    await click('Manage Stripe')
    await button('Remove saved keys', dialog).waitFor()
    await click('Close', dialog)
    await go('Social calendar')
    await page.getByText('No publishing connection', { exact: true }).waitFor()
    const viewport = page.viewportSize()
    await page.setViewportSize({ width: 375, height: 812 })
    await click('Connect accounts')
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await dialog.getByText(/all publish to .*Google Business Profile/).waitFor()
    for (const name of ['AdaptlyPost', 'RobinReach', 'Zernio', 'Composio']) {
      const link = dialog.getByRole('link', { name: name + ' pricing' })
      assert.match(await link.getAttribute('href'), /^https:\/\/[^/]+\/pricing/)
    }
    await dialog.getByText('Compare supported post formats').click()
    await dialog.getByText(/All three support TikTok video/).waitFor()
    await page.route(
      '**/api/assistant',
      (route) =>
        route.fulfill({
          json: {
            editable: true,
            pair: false,
            connections: {
              openrouter: { configured: true, model: 'synthetic', saved: true },
              cheaperinference: { configured: false, model: '', saved: false },
            },
          },
        }),
      { times: 1 },
    )
    await click('Help me decide', dialog)
    await button('Manage connection', dialog).waitFor()
    assert.equal(await dialog.locator('.studio-tools select').first().inputValue(), 'openrouter')
    const comparison = await page.getByLabel('Message AI studio').inputValue()
    assert.match(comparison, /X and Google Business Profile/)
    assert.match(comparison, /Wait for my answers/)
    await click('Close', dialog)
    await click('Connect accounts')
    await click('Zernio', dialog)
    await dialog.locator('input[name="ZERNIO_API_KEY"]').waitFor()
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await click('Close', dialog)
    await page.setViewportSize(viewport)
    await button('New post').first().click()
    await fill('Post text', 'Keep this draft')
    await click('Connect accounts', dialog)
    await click('Zernio', dialog)
    await fillCredential('Zernio', { ZERNIO_API_KEY: 'synthetic-zernio-key' })
    assert.equal(await page.locator('dialog[open] textarea[name="text"]').inputValue(), 'Keep this draft')
    await field('Platform').selectOption('Facebook')
    await field('Publishing account')
      .locator('option[value="zernio:pilot-facebook"]')
      .waitFor({ state: 'attached' })
    await field('Publishing account').selectOption('zernio:pilot-facebook')
    await field('Status').selectOption('scheduled')
    await click('Cancel', dialog)
    await button('Manage accounts').waitFor()
    await page.getByText('2 publishing accounts available', { exact: true }).waitFor()
    console.log('Passed in-place Stripe and Zernio setup, mobile layout and draft retention.')
    await showSettings()
    await saveCredential('AdaptlyPost', { ADAPTLYPOST_API_KEY: 'synthetic-adapt-key' })
    await saveCredential('RobinReach', { ROBINREACH_API_KEY: 'synthetic-robin-key' })
    for (const [name, field] of [
      ['Facebook Pages', 'FACEBOOK_PAGE_TOKEN'],
      ['Instagram Direct API', 'INSTAGRAM_USER_TOKEN'],
      ['LinkedIn Direct API', 'LINKEDIN_MEMBER_TOKEN'],
      ['X Direct API', 'X_USER_TOKEN'],
    ])
      await saveCredential(name, { [field]: 'synthetic-direct-token' })
    await saveCredential('Composio', {
      COMPOSIO_API_KEY: 'synthetic-composio-key',
      COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID: 'ca_pilot',
      COMPOSIO_LINKEDIN_AUTHOR_URN: 'urn:li:person:123',
    })
    await saveCredential(
      'Gmail OAuth',
      { GOOGLE_CLIENT_ID: 'pilot-google-client', GOOGLE_CLIENT_SECRET: 'synthetic-google-secret' },
      true,
    )
    await button('Authorize Gmail', dialog).waitFor()
    const oauth = new URL((await post('providers/google/connect', {})).url)
    assert.equal(oauth.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.send')
    assert.equal(oauth.searchParams.get('redirect_uri'), url + '/api/providers/google/callback')
    assert.equal(oauth.searchParams.get('code_challenge_method'), 'S256')
    assert.ok(oauth.searchParams.get('code_challenge'))
    const callback = 'providers/google/callback?code=synthetic&state=' + oauth.searchParams.get('state')
    await api('providers/google/callback?code=synthetic&state=wrong', { status: 400 })
    const authorized = await api(callback, { status: 303, maxRedirects: 0 })
    assert.equal(authorized.headers().location, url + '/?gmail=connected#Settings')
    await api(callback, { status: 403 })
    const stored = await json('providers/status')
    assert.equal(stored.oauth, true)
    assert.equal(stored.stored.length, 27)
    assert.ok(stored.stored.includes('ZERNIO_API_KEY'))
    assert.doesNotMatch(JSON.stringify(stored), /synthetic-/)
    assert.ok(Object.values((await json('integrations')).configured).every(Boolean))
    await click('Close', dialog)
    console.log(
      'Passed all fifteen provider setup panels, OAuth PKCE, rejected state and replay, and secret-free status.',
    )

    await createContact({ name: 'Avery Pilot', email: 'AVERY@example.invalid', phone: '+1 (415) 555-0101' })
    await go('Pipeline')
    await click('New deal')
    await fill('Deal name', 'Pilot Design')
    await fill('Value (USD)', '225.67')
    await field('Contact').selectOption({ label: 'Avery Pilot' })
    await click('Create deal', dialog)
    await dialog.waitFor({ state: 'hidden' })
    const {
      contacts: [avery],
      deals: [deal],
      stages,
    } = (await snapshot()).workspace
    const won = stages.find((stage) => stage.name === 'Won').id
    const welcome = {
      name: 'Cloudflare welcome',
      trigger: 'contact.created',
      channel: 'email',
      provider: 'cloudflare',
      subject: 'Hello {{contact.firstName}}',
      body: 'Welcome {{contact.name}}.',
    }
    await editRule({
      ...welcome,
      delay: 2,
      preview: async () => {
        await field('Message').focus()
        await field('Insert field in body').selectOption('contact.email')
        assert.match(await field('Message').inputValue(), /{{contact.email}}$/)
        await fill('Message', 'Welcome {{contact.name}}. {{unknown}}')
        await click('Preview message', dialog)
        await click('Run dry preview', dialog)
        await dialog.getByText('Unknown template fields: unknown.', { exact: true }).waitFor()
        await fill('Message', welcome.body)
        await click('Run dry preview', dialog)
        await dialog.getByText('Welcome Avery Pilot.', { exact: true }).waitFor()
        await dialog
          .getByText('The recipient and message pass the preview checks.', { exact: true })
          .waitFor()
        assert.equal((await outbox()).length, 0)
        assert.equal((await logs('cloudflare')).length, 0)
      },
    })
    await editRule({
      name: 'Twilio welcome',
      trigger: 'contact.created',
      channel: 'sms',
      provider: 'twilio',
      body: 'Hello {{contact.firstName}}',
    })
    await editRule({
      name: 'TextLink welcome',
      trigger: 'contact.created',
      channel: 'sms',
      provider: 'textlink',
      body: 'Welcome to the pilot, {{contact.firstName}}.',
    })
    await editRule({
      name: 'Gmail project delivery',
      trigger: 'project.created',
      channel: 'email',
      provider: 'gmail',
      subject: 'Project {{project.name}}',
      body: 'Hi {{contact.firstName}}, {{project.name}} is ready.',
    })
    await editRule({
      name: 'Stage reminder',
      trigger: 'deal.stage_changed',
      channel: 'email',
      provider: 'resend',
      stage: won,
      subject: 'Retry email',
      body: '{{deal.title}} moved to {{deal.stage}}.',
    })
    await editRule({
      name: 'Payment receipt',
      trigger: 'payment.received',
      channel: 'email',
      provider: 'resend',
      subject: 'Payment for {{deal.title}}',
      body: 'Received ${{payment.amount}} from {{contact.firstName}}.',
    })
    await editRule({
      name: 'Ambiguous delivery',
      trigger: 'deal.stage_changed',
      channel: 'email',
      provider: 'resend',
      stage: won,
      subject: 'Ambiguous email',
      body: 'Ambiguous provider result for {{deal.title}}.',
    })
    await click('Edit Cloudflare welcome')
    await fill('Message', 'Welcome aboard, {{contact.firstName}}.')
    await click('Save workflow', dialog)
    await dialog.waitFor({ state: 'hidden' })
    await click('Pause Cloudflare welcome')
    await click('Enable Cloudflare welcome')
    await button('Pause Cloudflare welcome').waitFor()

    await createContact({ name: 'Block Pilot', email: 'blocked@example.invalid', phone: '+14155550102' })
    await optOut('email', 'BLOCKED@EXAMPLE.INVALID')
    await optOut('sms', '+1 (415) 555-0102')
    await click('Edit Cloudflare welcome')
    await click('Preview message', dialog)
    await field('Preview contact').selectOption({ label: 'Block Pilot' })
    await click('Run dry preview', dialog)
    await dialog.getByText('This recipient has opted out of this channel.', { exact: true }).waitFor()
    await click('Cancel', dialog)
    await createContact({
      name: 'Consent Pilot',
      email: 'consent@example.invalid',
      phone: '+14155550103',
      consent: false,
    })
    await createContact({
      name: 'Delivery Pilot',
      email: 'delivery@example.invalid',
      phone: '+1 (415) 555-0104',
    })
    await tick()
    assert.equal((await logs('cloudflare')).length, 0, 'Delayed email should stay queued')
    assert.equal((await logs('twilio')).length, 1)
    assert.equal((await logs('textlink')).length, 1)
    assert.equal((await logs('twilio'))[0].data.To, '+14155550104')
    assert.match((await logs('textlink'))[0].data.text, /Welcome to the pilot, Delivery\./)
    await tick(120_000)
    const [emailDelivery] = await logs('cloudflare')
    assert.equal(emailDelivery.data.to, 'delivery@example.invalid')
    assert.match(emailDelivery.data.text, /^Welcome aboard, Delivery\./)
    const unsubscribe = new URL(emailDelivery.data.headers['List-Unsubscribe'].slice(1, -1))
    assert.equal(unsubscribe.origin, publicOrigin)
    const token = unsubscribe.searchParams.get('token')
    assert.match(await (await api('unsubscribe?token=' + token)).text(), /Confirm to stop/)
    const contactId = (await snapshot()).workspace.contacts.find(
      (contact) => contact.name === 'Delivery Pilot',
    ).id
    const draft = { ...welcome, body: 'Testing unsubscribe.' }
    assert.equal((await post('automation/preview', { contactId, rule: draft })).eligible, true)
    await api('unsubscribe?token=' + token + 'a', { method: 'POST', status: 400 })
    assert.match(
      await (await api('unsubscribe?token=' + token, { method: 'POST' })).text(),
      /opt-out has been recorded/,
    )
    assert.equal((await post('automation/preview', { contactId, rule: draft })).optedOut, true)
    const deliveries = await outbox()
    assert.equal(deliveries.filter((item) => item.status === 'accepted').length, 3)
    assert.equal(deliveries.filter((item) => item.status === 'skipped').length, 6)
    assert.ok(deliveries.every((item) => !Object.hasOwn(item, 'body')))
    await go('Workflows')
    await click('Delivery log')
    await page.getByRole('table').waitFor()
    await field('Filter delivery status', page).selectOption('accepted')
    assert.equal(await page.locator('tbody tr').count(), 3)
    await click('Refresh delivery log')
    await field('Filter delivery status', page).selectOption('failed')
    await page.getByText('No deliveries match this status.', { exact: true }).waitFor()
    await click('Rules')
    await click('Delete Cloudflare welcome')
    await click('Delete workflow', dialog)
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(
      (await snapshot()).workspace.rules.some((rule) => rule.name === welcome.name),
      false,
    )
    assert.equal((await outbox()).filter((item) => item.ruleName === welcome.name).length, 3)
    console.log(
      'Passed workflow CRUD, dry previews, outbox filtering, delayed sends, consent and both opt-out channels.',
    )

    await go('Pipeline')
    await page.getByText('Pilot Design', { exact: true }).click()
    await field('Pipeline stage').selectOption(won)
    await click('Save deal', dialog)
    await dialog.waitFor({ state: 'hidden' })
    await tick()
    const retry = await result('Stage reminder')
    assert.equal(retry.status, 'queued')
    assert.equal(retry.attempts, 1)
    assert.equal((await result('Ambiguous delivery')).status, 'uncertain')
    await tick(60_000)
    assert.equal((await result('Stage reminder')).status, 'accepted')
    assert.equal((await result('Stage reminder')).attempts, 2)
    const resend = await logs('resend')
    assert.equal(resend.filter((entry) => entry.data.subject === 'Ambiguous email').length, 1)
    const attempts = resend.filter((entry) => entry.data.subject === 'Retry email')
    assert.equal(attempts.length, 2)
    assert.equal(attempts[0].data.idempotencyKey, attempts[1].data.idempotencyKey)
    assert.match(attempts[1].data.text, /Pilot Design moved to Won\./)

    const createProject = async (name) => {
      await go('Projects')
      await button('New project').first().click()
      await fill('Project name', name)
      await dialog.locator('select[name="dealId"]').selectOption({ label: 'Pilot Design' })
      await click('Save', dialog)
      await dialog.waitFor({ state: 'hidden' })
    }
    await createProject('OAuth pilot project')
    await tick()
    assert.equal((await result('Gmail project delivery')).status, 'accepted')
    assert.match((await logs('gmail-oauth'))[0].data, /^To: avery@example.invalid/m)
    const google = await logs('google-token')
    assert.deepEqual(
      google.map(({ data }) => data),
      [
        { grant: 'authorization_code', hasVerifier: true },
        { grant: 'refresh_token', hasVerifier: false },
      ],
    )
    await showSettings()
    await page.locator('.provider').filter({ hasText: 'Gmail OAuth' }).click()
    await click('Remove saved keys', dialog)
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await json('providers/status')).oauth, false)
    assert.equal((await json('integrations')).configured.gmail, true)
    await createProject('SMTP pilot project')
    await tick()
    const [smtp] = await logs('gmail-smtp')
    assert.match(smtp.data, /^From: gmail-user@example.invalid\r\nTo: avery@example.invalid/)
    assert.equal(
      (await outbox()).filter(
        (item) => item.ruleName === 'Gmail project delivery' && item.status === 'accepted',
      ).length,
      2,
    )
    console.log(
      'Passed deal-stage and project triggers, idempotent provider retry, uncertain status, Gmail OAuth and SMTP.',
    )

    await go('Payments')
    await click('Request payment')
    await fill('Amount (USD)', '25.67')
    await click('Create checkout link', dialog)
    await dialog.getByText(checkoutUrl, { exact: true }).waitFor()
    await click('Close', dialog)
    const checkout = (await logs('stripe'))[0].data
    assert.equal(checkout['line_items[0][price_data][unit_amount]'], '2567')
    assert.equal(checkout['metadata[deal_id]'], deal.id)
    assert.equal(checkout['metadata[contact_id]'], avery.id)
    assert.equal(checkout.customer_email, 'avery@example.invalid')
    assert.equal(checkout.success_url, url + '/?checkout=success')
    assert.equal((await post('checkout', { dealId: deal.id, amount: 25.67 })).id, checkoutId)
    assert.equal((await logs('stripe')).length, 1)
    await post('checkout', { dealId: deal.id, amount: 25.678 }, 400)
    const stripe = async (changes = {}, status = 200, validSignature = true) => {
      const data = JSON.stringify({
        id: 'evt_pilot',
        type: 'checkout.session.completed',
        livemode: false,
        data: {
          object: {
            id: checkoutId,
            payment_status: 'paid',
            mode: 'payment',
            currency: 'usd',
            amount_total: 2567,
            metadata: { source: 'execution-management-crm', deal_id: deal.id, contact_id: avery.id },
            ...changes,
          },
        },
      })
      const timestamp = Math.floor((Date.now() + offset) / 1000)
      const mac = createHmac('sha256', webhookSecret).update(`${timestamp}.${data}`).digest('hex')
      await api('stripe/webhook', {
        method: 'POST',
        data,
        status,
        headers: { 'Stripe-Signature': `t=${timestamp},v1=${validSignature ? mac : 'invalid'}` },
      })
    }
    await stripe({}, 400, false)
    await stripe({ amount_total: 2568 }, 409)
    await stripe({ payment_status: 'unpaid' })
    assert.equal((await snapshot()).workspace.payments[0].status, 'pending')
    await stripe()
    await stripe()
    await tick()
    assert.equal((await snapshot()).workspace.payments[0].status, 'paid')
    assert.equal((await outbox()).filter((item) => item.ruleName === 'Payment receipt').length, 1)
    assert.equal((await result('Payment receipt')).status, 'accepted')
    assert.match(
      (await logs('resend')).find((entry) => entry.data.subject.startsWith('Payment for')).data.text,
      /Received \$25\.67 from Avery\./,
    )
    console.log(
      'Passed creating and reusing checkout links, webhook verification, conflicting amount rejection and a single receipt.',
    )

    await page.reload()

    const localInput = (time) => {
      const date = new Date(time)
      return new Date(time - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    }
    await go('Social calendar')
    await page.getByText('11 publishing accounts available', { exact: true }).waitFor()
    await button('New post').first().click()
    await field('Platform').selectOption('TikTok')
    const options = await field('Publishing account').locator('option').allTextContents()
    for (const name of ['AdaptlyPost', 'RobinReach', 'Zernio'])
      assert.ok(options.some((t) => t.includes(name)))
    await field('Publishing account').selectOption('adaptlypost:tt-adapt')
    await fill('Public media URL', 'https://cdn.example.org/pilot.mp4')
    await dialog.getByText('Commercial disclosure', { exact: false }).first().waitFor()
    await field('Publishing account').selectOption('robinreach:104')
    await dialog
      .getByText(/non-commercial video/)
      .first()
      .waitFor()
    assert.equal(await dialog.getByText('Commercial disclosure', { exact: false }).count(), 0)
    await click('Cancel', dialog)
    await button('New post').first().click()
    await fill('Post text', 'Synthetic scheduled post')
    await field('Publishing account').selectOption('composio')
    await dialog.locator('select:has(option[value="scheduled"])').selectOption('scheduled')
    const publishTime = Date.now() + 10 * 60_000
    await dialog.locator('input[name="scheduledAt"]').fill(localInput(publishTime))
    await click('Schedule post', dialog)
    await dialog.waitFor({ state: 'hidden' }).catch(async (error) => {
      throw new Error(await dialog.innerText(), { cause: error })
    })
    await tick()
    assert.equal((await logs('linkedin')).length, 0)
    const scheduledPosts = [
      { text: 'Synthetic definitive failure', status: 'failed' },
      { text: 'Synthetic unknown outcome', status: 'review' },
    ]
    await update((workspace) => {
      for (const { text } of scheduledPosts)
        workspace.posts.push({
          id: crypto.randomUUID(),
          text,
          // Keep the fixtures on the day selected by the composer, including across midnight.
          scheduledAt: new Date(publishTime).toISOString(),
          status: 'scheduled',
          platform: 'LinkedIn',
          fileId: '',
        })
    })
    await tick(10 * 60_000)
    const { posts } = (await snapshot()).workspace
    for (const { text, status } of scheduledPosts)
      assert.equal(posts.find((item) => item.text === text).status, status)
    const published = posts.find((item) => item.text === 'Synthetic scheduled post')
    assert.equal(published.status, 'published')
    assert.equal(published.url, 'https://www.linkedin.com/feed/update/urn:li:share:123/')
    await tick()
    assert.equal((await logs('linkedin')).length, 3)

    await click('Refresh publishing')
    await page.getByText('11 publishing accounts available', { exact: true }).waitFor()
    await page.locator('.work-agenda-item').filter({ hasText: 'Synthetic unknown outcome' }).first().click()
    assert.ok(await dialog.getByRole('button', { name: 'Return to drafts' }).isDisabled())
    await dialog.getByLabel('I checked the original publishing result').check()
    await click('Return to drafts', dialog)
    await dialog.waitFor({ state: 'hidden' })
    const restored = (await snapshot()).workspace.posts.find((p) => p.text === 'Synthetic unknown outcome')
    assert.equal(restored.status, 'draft')
    assert.equal(restored.scheduledAt, '')
    assert.notEqual(restored.id, posts.find((p) => p.text === restored.text).id)
    assert.equal(restored.error, undefined)
    await button('New post').first().click()
    await fill('Post text', 'Synthetic Facebook post')
    await field('Platform').selectOption('Facebook')
    for (const provider of ['adaptlypost', 'robinreach', 'zernio']) {
      await field('Publishing account').selectOption(provider + ':pilot-facebook')
      assert.equal(await field('Publishing account').inputValue(), provider + ':pilot-facebook')
    }
    await field('Status').selectOption('scheduled')
    await dialog.locator('input[name="scheduledAt"]').fill(localInput(Date.now() + 20 * 60_000))
    await click('Schedule post', dialog)
    await dialog.waitFor({ state: 'hidden' })
    await tick(20 * 60_000)
    const findFacebookPost = async () =>
      (await snapshot()).workspace.posts.find((post) => post.text === 'Synthetic Facebook post')
    assert.equal((await findFacebookPost()).status, 'publishing')
    await tick(60_000)
    assert.equal((await findFacebookPost()).status, 'published')
    assert.equal((await findFacebookPost()).url, 'https://www.facebook.com/pilot/posts/1')
    assert.equal((await logs('zernio')).length, 1)

    const editWhilePublishing = async (version) => {
      const id = crypto.randomUUID()
      const initial = 'Blocked first version ' + version
      const updated = 'Edited second version ' + version
      await update((workspace) =>
        workspace.posts.push({
          id,
          text: initial,
          scheduledAt: new Date().toISOString(),
          status: 'scheduled',
          platform: 'LinkedIn',
          fileId: '',
        }),
      )
      const running = tick()
      try {
        for (let retry = 0; retry < 120; retry++) {
          if ((await logs('linkedin')).some(({ data }) => data.commentary === initial)) break
          await sleep(50)
        }
        assert.ok((await logs('linkedin')).some(({ data }) => data.commentary === initial))
        await update((workspace) => {
          workspace.posts.find((item) => item.id === id).text = updated
        })
      } finally {
        await writeFile(join(dataDir, 'pilot-release'), initial)
        await running
      }
      return id
    }
    const findPost = async (id) => (await snapshot()).workspace.posts.find((post) => post.id === id)
    const failedVersion = await editWhilePublishing('failure')
    assert.equal(
      (await findPost(failedVersion)).status,
      'scheduled',
      'A rejected older version must leave the edited schedule intact',
    )
    await tick()
    assert.equal((await findPost(failedVersion)).status, 'published')
    const publishedVersion = await editWhilePublishing('success')
    assert.equal(
      (await findPost(publishedVersion)).status,
      'review',
      'The edited version needs review if earlier text was published',
    )
    assert.match((await findPost(publishedVersion)).error, /earlier version/)
    await tick()
    assert.equal(
      (await logs('linkedin')).some(({ data }) => data.commentary === 'Edited second version success'),
      false,
    )
    await go('Inbox')
    await click('Inbox & sent')
    await click('Texts')
    await page.locator('.work-inbox-row').filter({hasText:'Text message'}).first().click()
    await page.getByRole('heading', { name: 'Text message' }).waitFor()
    assert.equal((await json('mail?folder=messages&channel=sms')).messages.length, 2)
    await page.getByText('To +14155550104', { exact: true }).first().waitFor()
    await click('All messages')
    await click('Compose')
    await fill('To', 'customer@example.invalid')
    await fill('Subject', 'Personal follow-up')
    await fill('Message', 'This was sent from the team inbox.')
    await click('Send email', dialog)
    await dialog.waitFor({ state: 'hidden' })
    await page.getByText('Personal follow-up', { exact: true }).first().waitFor()
    const sent = await json('mail?folder=sent')
    assert.equal(sent.messages.length, 1)
    assert.equal(sent.messages[0].from, 'admin@example.invalid')
    assert.equal(sent.messages[0].to, 'customer@example.invalid')
    assert.equal((await logs('cloudflare')).at(-1).data.from, 'admin@example.invalid')
    await click('Compose')
    await field('Send with').selectOption('gmail')
    await fill('To', 'contact@example.invalid')
    await fill('Subject', 'Direct Gmail pilot')
    await fill('Message', 'Synthetic test from Gmail.')
    await click('Send email', dialog)
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await json('mail?folder=sent')).messages[0].provider, 'gmail')
    console.log('Passed manual Gmail, personal inbox composition, sender selection and Sent storage.')
    assert.deepEqual(await logs('blocked'), [])
    assert.deepEqual(uiErrors, [])
    console.log(
      'Passed LinkedIn and Zernio scheduling, publication outcomes, and concurrent editing during publication.',
    )
  } finally {
    await stop()
  }
}

if (process.env.EXECUTION_PILOT_PROVIDER_MOCK === '1') mockProviders(process.env.DATA_DIR)
else await runPilot()
