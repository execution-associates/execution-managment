import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'

function ui(page) {
  const dialog = page.getByRole('dialog')
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: typeof name === 'string' })
  const press = (name, scope) => button(name, scope).click()
  const field = (name, scope = page) =>
    scope
      .getByLabel(name, { exact: true })
      .or(scope.getByRole('textbox', { name, exact: true }))
      .or(scope.getByRole('combobox', { name, exact: true }))
  const fill = (name, value, scope) => field(name, scope).fill(value)
  const choose = (name, label, scope) => field(name, scope).selectOption({ label })
  const visible = (value, scope = page) => scope.getByText(value, { exact: true }).waitFor()
  const submit = async (name) => {
    await press(name, dialog)
    await dialog.waitFor({ state: 'hidden' })
  }
  const navigate = async (name) => {
    await navigateTo(page, name)
    const heading =
      name === 'Overview' ? page.locator('.welcome h1') : page.getByRole('heading', { name, level: 1 })
    await heading.waitFor()
  }
  return { button, press, field, fill, choose, visible, submit, navigate, dialog }
}

async function snapshot(page) {
  const response = await page.request.get(new URL('/api/workspace', page.url()).href)
  assert.ok(response.ok(), 'Authenticated workspace read')
  return response.json()
}

async function blankSetup() {
  const { page, admin, stop } = await startPilot()
  const { press, fill, visible, submit, navigate, dialog } = ui(page)
  try {
    await admin()
    await visible('Start blank')
    await page.getByText('Start blank', { exact: true }).click()
    await press('Open setup')
    await visible('Guide me through setup')
    await press('Back to workspace')
    await navigate('Pipeline')
    await visible('Create a pipeline to organize your deals.')
    assert.deepEqual((await snapshot(page)).workspace.pipelines, [])
    await press('Create pipeline')
    await fill('Pipeline name', 'First pipeline', dialog)
    await submit('Save pipeline')
    await visible('First pipeline')
    await page.reload()
    await visible('First pipeline')
    assert.deepEqual(
      (await snapshot(page)).workspace.stages.map(({ name }) => name),
      ['Inquiry', 'Proposal', 'Won', 'Lost'],
    )
    console.log('Passed blank setup, first pipeline, and reload.')
  } finally {
    await stop()
  }
}

await blankSetup()

const { browser, page, admin, stop } = await startPilot()
const { button, press, field, fill, choose, visible, submit, navigate, dialog } = ui(page)
const applicationErrors = []
page.on('pageerror', (error) => applicationErrors.push(error.message))
page.on('response', (response) => {
  if (response.status() >= 400 && response.status() !== 401) {
    applicationErrors.push(response.status() + ' ' + new URL(response.url()).pathname)
  }
})

try {
  await admin()
  await page.getByText('Guide me through setup', { exact: true }).click()
  await fill('Company', 'Harbor Studio')
  await fill('Your name', 'Avery Morgan')
  await fill('Your work email', 'avery@example.org')
  await fill('What do you call your sales pipeline?', 'Studio clients')
  await fill('Stages, separated by commas', 'Inquiry, Inquiry')
  await press('Create workspace')
  await visible('Enter distinct stage names.')
  await fill('Stages, separated by commas', 'Discovery, Quoted, Won, Lost')
  await press('Create workspace')
  await page.locator('.welcome').waitFor()
  const initial = await snapshot(page)
  const adminId = initial.memberId
  assert.equal(initial.workspace.company, 'Harbor Studio')
  assert.equal(initial.workspace.members.find((member) => member.id === adminId).name, 'Avery Morgan')
  assert.deepEqual(
    initial.workspace.stages.map((stage) => stage.outcome),
    ['open', 'open', 'won', 'lost'],
  )

  await navigate('Contacts')
  await press('New contact')
  assert.ok(await button('Create contact', dialog).isDisabled())
  await fill('Full name', 'Dana Park', dialog)
  await fill('Company', 'Northwind Museum', dialog)
  await fill('Email', 'dana@example.org', dialog)
  await fill('Phone', '+1 202 555 0137', dialog)
  await fill('Notes', 'Met at a winter exhibit.', dialog)
  await field('Email consent recorded', dialog).check()
  await submit('Create contact')
  await press('New contact')
  await fill('Full name', 'Remy Torres', dialog)
  await fill('Company', 'Seaport Arts', dialog)
  await submit('Create contact')
  await fill('Search contacts', 'nOrThWiNd')
  const dana = page.getByRole('row').filter({ hasText: 'Dana Park' })
  await dana.waitFor()
  assert.equal(await page.getByRole('row').filter({ hasText: 'Remy Torres' }).count(), 0)
  await dana.click()
  assert.equal(await field('Email consent recorded', dialog).isChecked(), true)
  await field('SMS consent recorded', dialog).check()
  await fill('Notes', 'Requested a studio tour.', dialog)
  await submit('Save contact')
  await fill('Search contacts', 'does-not-exist')
  await visible('No contacts match your search.')
  console.log('Passed guided setup, contact creation, editing, consent, and filtering.')

  await navigate('Pipeline')
  await press('Edit stages')
  await fill('Pipeline name', 'Client services', dialog)
  await dialog.getByLabel('Stage name', { exact: true }).nth(1).fill('Proposal sent')
  await dialog.getByLabel('Stage color', { exact: true }).nth(1).fill('#327b72')
  await press('Add stage', dialog)
  await dialog.getByLabel('Stage name', { exact: true }).last().fill('Archived')
  await dialog.getByLabel('Stage outcome', { exact: true }).last().selectOption('lost')
  await dialog.getByRole('button', { name: 'Move up' }).last().click()
  await dialog.getByRole('button', { name: 'Remove stage' }).last().click()
  await submit('Save pipeline')

  const lane = (name) => page.locator('.lane').filter({ has: page.getByText(name, { exact: true }) })
  const dealCard = (name) => page.locator('button.deal').filter({ hasText: name })
  const createDeal = async ({ name, amount, contact, stage }) => {
    await press(stage ? 'New deal in ' + stage : 'New deal')
    await fill('Deal name', name, dialog)
    await fill('Value (USD)', amount, dialog)
    if (contact) await choose('Contact', contact, dialog)
    await submit('Create deal')
    await dealCard(name).waitFor()
  }

  await createDeal({ name: 'Harbor website', amount: '1250.50', contact: 'Dana Park' })
  await createDeal({ name: 'Museum print run', amount: '2000', contact: 'Remy Torres', stage: 'Won' })
  await createDeal({ name: 'Old exhibition', amount: '750', stage: 'Archived' })
  await createDeal({ name: 'Community donation', amount: '0', stage: 'Discovery' })
  await dealCard('Community donation').click()
  assert.equal(await field('Value (USD)', dialog).inputValue(), '0')
  await submit('Cancel')
  await dealCard('Harbor website').dragTo(lane('Proposal sent').locator('header'))
  await lane('Proposal sent').locator('button.deal').filter({ hasText: 'Harbor website' }).waitFor()
  assert.match(await lane('Proposal sent').locator('header strong').textContent(), /\$1,250\.50/)
  await press('Edit stages')
  const proposalStage = dialog
    .locator('.stage-editor')
    .filter({ has: page.locator('input[value="Proposal sent"]') })
  assert.ok(await button('Remove stage', proposalStage).isDisabled())
  await submit('Cancel')

  await press('Add pipeline')
  await fill('Pipeline name', 'Community partnerships', dialog)
  await dialog.getByLabel('Stage name', { exact: true }).first().fill('Introduced')
  await submit('Save pipeline')
  await createDeal({ name: 'Seaport partnership', amount: '125', stage: 'Introduced' })
  await press('Client services')
  await dealCard('Harbor website').click()
  await fill('Notes', 'Proposal sent to Dana.', dialog)
  await fill('Value (USD)', '1350.25', dialog)
  await submit('Save deal')
  await navigate('Overview')
  assert.equal(
    await page.locator('.metric').filter({ hasText: 'Open pipeline' }).locator('strong').textContent(),
    '$1,475.25',
  )
  await visible('3 open deals')
  const crm = (await snapshot(page)).workspace
  assert.deepEqual(
    crm.stages.filter(({ pipelineId }) => pipelineId === crm.pipelines[0].id).map(({ name }) => name),
    ['Discovery', 'Proposal sent', 'Won', 'Archived'],
  )
  assert.equal(crm.stages.find((stage) => stage.name === 'Proposal sent').color, '#327b72')
  assert.equal(crm.deals.find((deal) => deal.title === 'Harbor website').notes, 'Proposal sent to Dana.')
  assert.equal(crm.deals.find((deal) => deal.title === 'Community donation').value, 0)
  await page.locator('.stage-line').filter({ hasText: 'Introduced' }).click()
  await dealCard('Seaport partnership').waitFor()
  assert.equal(await page.locator('.tabs .selected').innerText(), 'Community partnerships')

  const search = (term) => dialog.getByRole('searchbox', { name: 'Search workspace' }).fill(term)
  await page.keyboard.press('Control+k')
  for (const term of ['dana@example.org', '(202) 555-0137']) {
    await search(term)
    await dialog.getByRole('button', { name: /Dana Park/ }).waitFor()
  }
  for (const term of ['codex', 'docx']) {
    await search(term)
    assert.equal(await dialog.getByText('No results found.').count(), 0)
  }
  await search('deal')
  assert.equal(await dialog.getByRole('button', { name: /Seaport partnership/ }).count(), 0)
  await search('Northwind')
  await dialog.getByRole('button', { name: /Dana Park/ }).click()
  await page.getByRole('dialog', { name: 'Edit contact' }).waitFor()
  assert.equal(await field('Notes', dialog).inputValue(), 'Requested a studio tour.')
  assert.ok(await field('SMS consent recorded', dialog).isChecked())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await dana.locator('td').nth(-2).innerText(), '1')
  for (let visit = 0; visit < 2; visit++) {
    await press('Search workspace')
    await search('Seaport partnership')
    await dialog.getByRole('button', { name: /Seaport partnership/ }).click()
    await page.getByRole('dialog', { name: 'Deal details' }).waitFor()
    await submit('Cancel')
  }
  await lane('Introduced').waitFor()
  await press('Search workspace')
  await search('no-such-result')
  await visible('No results found.', dialog)
  await press('Close', dialog)
  console.log(
    'Passed pipeline editing and linked-stage guard, deal creation and drag-and-drop, cross-pipeline totals, and global search.',
  )

  const date = await page.evaluate(() => {
    const offset = (days) => {
      const date = new Date()
      date.setDate(date.getDate() + days)
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map((part) => String(part).padStart(2, '0'))
        .join('-')
    }
    return { today: offset(0), tomorrow: offset(1), due: offset(14) }
  })

  await navigate('Projects')
  await visible('No projects yet')
  const newProject = () => press('New project', page.locator('.page-heading'))
  await newProject()
  await fill('Project name', 'Museum launch', dialog)
  await choose('Linked deal', 'Harbor website', dialog)
  await fill('Due date', date.due, dialog)
  await fill('Description', 'Update the exhibition site and publish the opening hours.', dialog)
  await submit('Save')
  await press('Add task')
  await fill('Title', 'Draft launch notes', dialog)
  await fill('Due date', date.today, dialog)
  await submit('Save')
  await press('Add milestone')
  await fill('Title', 'Exhibition release', dialog)
  await fill('Due date', date.due, dialog)
  await submit('Save')
  await press('Edit Draft launch notes')
  await fill('Title', 'Approve launch notes', dialog)
  await submit('Save')
  const completion = button('Approve launch notes completion')
  await completion.click()
  await page
    .getByRole('progressbar', { name: 'Project completion' })
    .locator('xpath=self::*[@value="50"]')
    .waitFor()
  await completion.click()
  await page
    .getByRole('progressbar', { name: 'Project completion' })
    .locator('xpath=self::*[@value="0"]')
    .waitFor()
  await press('Harbor website', page.locator('.work-project-summary'))
  await page.getByRole('dialog', { name: 'Deal details' }).waitFor()
  assert.equal(await field('Deal name', dialog).inputValue(), 'Harbor website')
  await submit('Cancel')
  await navigate('Projects')
  await fill('Search projects', 'Harbor website')
  await page.getByRole('heading', { name: 'Museum launch' }).waitFor()
  await fill('Search projects', 'absent-project')
  await visible('No matching projects')
  await newProject()
  await fill('Project name', 'Temporary installation', dialog)
  await submit('Save')
  await press('Add task')
  await fill('Title', 'Remove sample frame', dialog)
  await submit('Save')
  await press('Remove Remove sample frame')
  await submit('Cancel')
  await visible('Remove sample frame')
  await press('Remove Remove sample frame')
  await submit('Remove')
  await visible('No tasks yet.')
  await press('Add milestone')
  await fill('Title', 'Temporary milestone', dialog)
  await submit('Save')
  await press('Search workspace')
  await search('Approve launch notes')
  await dialog.getByRole('button', { name: /Approve launch notes/ }).click()
  await page.getByRole('heading', { name: 'Museum launch' }).waitFor()
  await page.locator('.work-task[data-search-destination]').filter({ hasText: 'Approve launch notes' }).waitFor()
  await press('Search workspace')
  await search('Temporary installation')
  await dialog.getByRole('button', { name: /Temporary installation/ }).click()
  await page.getByRole('heading', { name: 'Temporary installation' }).waitFor()
  await press('Remove project')
  await submit('Remove')
  assert.ok(!(await snapshot(page)).workspace.tasks.some((task) => task.title === 'Temporary milestone'))
  await press('Edit project')
  await fill('Project name', 'Museum opening', dialog)
  await submit('Save')

  await navigate('Overview')
  await visible('1 due today')
  await visible('2 open tasks')
  await press('Complete Approve launch notes')
  await page.getByText('Approve launch notes', { exact: true }).waitFor({ state: 'hidden' })
  await visible('0 due today')
  await visible('1 open task')
  console.log(
    'Passed projects, deal links, project search, due dates, milestones, task completion and reopening, and deletion cascade.',
  )

  await navigate('Calendar')
  const newEvent = () => press('New event', page.locator('.page-heading'))
  await newEvent()
  await fill('Title', 'Private project prep', dialog)
  await fill('Starts', date.today + 'T10:15', dialog)
  await fill('Ends', date.today + 'T10:00', dialog)
  await press('Save event', dialog)
  await visible('Enter an event title and an end time after the start time.', dialog)
  await fill('Ends', date.today + 'T11:00', dialog)
  await fill('Notes', 'Confirm accessibility requirements.', dialog)
  await submit('Save event')
  await press('Team calendar')
  assert.equal(await page.getByText('Private project prep', { exact: true }).count(), 0)
  await newEvent()
  assert.ok(await field('Share with the team', dialog).isChecked())
  await fill('Title', 'Gallery team handoff', dialog)
  await fill('Starts', date.today + 'T14:30', dialog)
  await fill('Ends', date.tomorrow + 'T11:30', dialog)
  await fill('Notes', 'Walk through the installation checklist.', dialog)
  await submit('Save event')
  const agenda = (title) => page.locator('.work-agenda-item').filter({ hasText: title })
  await agenda('Gallery team handoff').click()
  await fill('Notes', 'Bring the updated installation checklist.', dialog)
  await submit('Save event')
  await press('My calendar')
  await agenda('Private project prep').waitFor()
  await agenda('Gallery team handoff').waitFor()
  const monthHeading = page.locator('.work-calendar-nav h2')
  const month = await monthHeading.textContent()
  await press('Next month')
  assert.notEqual(await monthHeading.textContent(), month)
  await press('Previous month')
  assert.equal(await monthHeading.textContent(), month)
  await press('Today')
  await agenda('Private project prep').waitFor()
  await newEvent()
  await fill('Title', 'Remove this hold', dialog)
  await submit('Save event')
  await agenda('Remove this hold').click()
  await press('Remove', dialog)
  await press('Confirm removal', dialog)
  await dialog.waitFor({ state: 'hidden' })
  await agenda('Remove this hold').waitFor({ state: 'hidden' })
  await navigate('Overview')
  await visible('Gallery team handoff')
  await visible('Private project prep')
  await press('Next day')
  await visible('Gallery team handoff')
  assert.equal(await page.getByText('Private project prep', { exact: true }).count(), 0)
  await page.locator('.agenda-line').filter({ hasText: 'Gallery team handoff' }).click()
  await page.getByRole('dialog', { name: 'Event details' }).waitFor()
  assert.equal(await field('Notes', dialog).inputValue(), 'Bring the updated installation checklist.')
  await submit('Cancel')

  await navigate('Files')
  const mediaName = 'gallery-preview.png'
  await page.locator('input[type="file"]').setInputFiles({
    name: mediaName,
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9b71kAAAAASUVORK5CYII=',
      'base64',
    ),
  })
  await visible(mediaName)

  await navigate('Social calendar')
  await visible('No publishing connection')
  const newPost = () => press('New post', page.locator('.page-heading'))
  await newPost()
  assert.ok(await field('Status', dialog).locator('option[value="scheduled"]').isDisabled())
  await dialog
    .locator('label')
    .filter({ hasText: 'CRM file for planning' })
    .locator('select')
    .selectOption({ label: mediaName })
  await visible('Scheduled publishing is paused or unavailable.', dialog)
  await fill('Post text', 'Museum opening announcement', dialog)
  await fill('Planned time', '', dialog)
  await submit('Save draft')
  await visible('Unscheduled posts')
  await agenda('Museum opening announcement').click()
  await choose('Platform', 'Instagram', dialog)
  assert.ok(await field('Status', dialog).locator('option[value="scheduled"]').isDisabled())
  await fill('Post text', 'Museum opening announcement with gallery hours', dialog)
  await fill('Planned time', date.today + 'T15:20', dialog)
  await submit('Save draft')
  await agenda('Museum opening announcement with gallery hours').waitFor()
  assert.equal(await page.getByText('Unscheduled posts').count(), 0)
  await newPost()
  await fill('Post text', 'Discard this post', dialog)
  await choose('Platform', 'X', dialog)
  await submit('Save draft')
  await agenda('Discard this post').click()
  await press('Remove', dialog)
  await press('Confirm removal', dialog)
  await dialog.waitFor({ state: 'hidden' })
  await agenda('Discard this post').waitFor({ state: 'hidden' })
  await page.reload()
  await agenda('Museum opening announcement with gallery hours').waitFor()
  const saved = (await snapshot(page)).workspace
  assert.equal(saved.posts.length, 1)
  assert.equal(saved.posts[0].platform, 'Instagram')
  assert.equal(saved.posts[0].status, 'draft')
  assert.equal(saved.posts[0].fileId, saved.files.find((file) => file.name === mediaName).id)
  assert.equal(saved.events.length, 2)
  assert.equal(saved.events.find((event) => event.shared).notes, 'Bring the updated installation checklist.')
  assert.equal(saved.projects[0].due, date.due)
  assert.equal(saved.tasks.find((task) => task.title === 'Approve launch notes').done, true)
  console.log(
    'Passed calendar validation, personal/team views, shared event editing, month navigation, and social draft scheduling guards, edits, removal, and reload.',
  )

  await navigate('Team')
  await press('Add member')
  await fill('Full name', 'Jordan Chen', dialog)
  await fill('Email', 'jordan@example.org', dialog)
  await press('Add member and create invite', dialog)
  const invitation = page.getByRole('dialog', { name: 'Invitation created' })
  const inviteLink = await field('Invite link', invitation).inputValue()
  await submit('Done')
  await navigate('Projects')
  await press('Add task')
  await fill('Title', 'Check signage', dialog)
  await choose('Assigned to', 'Jordan Chen', dialog)
  await fill('Due date', date.today, dialog)
  await submit('Save')

  const member = await browser.newPage({ viewport: { width: 390, height: 844 } })
  member.setDefaultTimeout(6000)
  const teamMember = ui(member)
  await member.goto(inviteLink)
  await teamMember.fill('Passphrase', 'local-test-passphrase')
  await teamMember.press('Accept invitation')
  await member.locator('.welcome').waitFor()
  await teamMember.visible('1 due today')
  await teamMember.press('Complete Check signage')
  await teamMember.visible('0 due today')
  await teamMember.navigate('Projects')
  assert.equal(await teamMember.button('Edit project').count(), 0)
  assert.ok((await teamMember.button('Check signage completion').getAttribute('aria-pressed')) === 'true')
  assert.equal(await member.getByText('Approve launch notes', { exact: true }).count(), 0)
  assert.equal((await snapshot(member)).workspace.deals.length, 0)

  await teamMember.navigate('Calendar')
  const teamAgenda = member.locator('.work-agenda-item').filter({ hasText: 'Gallery team handoff' })
  await teamAgenda.click()
  await teamMember.visible('Bring the updated installation checklist.', teamMember.dialog)
  assert.equal(await teamMember.button('Save event', teamMember.dialog).count(), 0)
  await teamMember.press('Close', teamMember.dialog.locator('.modal-actions'))
  await teamMember.dialog.waitFor({ state: 'hidden' })
  await teamMember.press('My calendar')
  await teamAgenda.waitFor({ state: 'hidden' })
  assert.equal(await member.getByText('Private project prep', { exact: true }).count(), 0)
  await teamMember.press('New event', member.locator('.page-heading'))
  await teamMember.fill('Title', 'Jordan private review', teamMember.dialog)
  await teamMember.submit('Save event')
  await teamMember.visible('Jordan private review', member.locator('.work-agenda'))
  const adminAfterMember = (await snapshot(page)).workspace
  assert.ok(adminAfterMember.tasks.find((task) => task.title === 'Check signage').done)
  assert.ok(!adminAfterMember.events.some((event) => event.title === 'Jordan private review'))
  await member.close()
  console.log(
    'Passed invite acceptance, task assignment, member-scoped projects, and read-only shared and private calendar visibility between accounts.',
  )

  await page.setViewportSize({ width: 390, height: 844 })
  await button('Open navigation').waitFor()
  for (const section of ['Overview', 'Contacts', 'Pipeline', 'Projects', 'Calendar', 'Social calendar']) {
    await navigate(section)
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      section + ' mobile page overflow',
    )
  }
  await newPost()
  assert.ok(await dialog.evaluate((element) => element.getBoundingClientRect().right <= innerWidth))
  await submit('Cancel')
  assert.deepEqual(applicationErrors, [])
  console.log('Passed six authenticated mobile views and dialog sizing with no application errors.')
} finally {
  await stop()
}
