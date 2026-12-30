import { contactForEmail, addRecords } from './records'
import { webEnabled } from './support'
import { readWebsite } from './public-page'
import { siteGithub } from './site-github'
import { checkedVisual } from '../src/site-visual'
import type { CalendarEvent, Contact, Deal, Workspace } from '../src/model'
import {
  defaultWebsite,
  isWebsiteSectionOrder,
  renderWebsite,
  websiteLimits,
  websiteTemplates,
  type WebsiteBooking,
  type WebsiteDraft,
} from '../src/website-template'
import {
  digest,
  equalDigest,
  HttpError,
  isObject,
  json,
  newToken,
  readBody,
  readJsonObject,
  requireSameOrigin,
  toHex,
} from './http'
import { requireWorkspace, writeWorkspace, type AuthContext, type Env } from './platform'

type SettingsRow = {
  draft: string
  published: string | null
  published_at: string | null
  revision: number
  form_key: string | null
}
type BookingRow = {
  id: string
  contact_id: string
  owner_id: string
  starts_at: string
  ends_at: string
  time_zone: string
  created_at: string
  booking_status: WebsiteBooking['status']
  event_id: string | null
}

const bookingFields =
  'id, contact_id, owner_id, starts_at, ends_at, time_zone, created_at, booking_status, event_id'
const timeWindow = 15 * 60 * 1000
const tokenLifetime = 2 * 60 * 60 * 1000
const oneDay = 24 * 60 * 60 * 1000
const sessionGuard = `EXISTS (
  SELECT 1 FROM member_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?
)`

function text(value: unknown, label: string, limit: number, required = false) {
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim()))
    throw new HttpError(400, `Enter a valid ${label}.`)
  return value.trim()
}

function normalizeDraft(value: unknown, publish: boolean): WebsiteDraft {
  if (!isObject(value)) throw new HttpError(400, 'Enter your website details.')
  const template = websiteTemplates.find((item) => item.id === value.template)
  if (!template || !Array.isArray(value.services) || value.services.length > 12)
    throw new HttpError(400, 'Choose a template and enter up to twelve services.')
  const services = value.services.map((service: unknown) => {
    if (!isObject(service)) throw new HttpError(400, 'Enter a valid service.')
    const name = text(service.name, 'service name', websiteLimits.serviceName)
    const description = text(service.description, 'service description', websiteLimits.serviceDescription)
    if (publish && description && !name)
      throw new HttpError(400, 'Each service with a description needs a name.')
    return { name, description }
  })
  const timeZone = text(value.timeZone, 'time zone', 100, true)
  try {
    new Intl.DateTimeFormat('en', { timeZone })
  } catch {
    throw new HttpError(400, 'Choose a valid booking time zone.')
  }
  const durationMinutes = value.durationMinutes
  if (typeof durationMinutes !== 'number' || ![15, 30, 45, 60, 75, 90].includes(durationMinutes))
    throw new HttpError(400, 'Choose a booking duration.')
  if (typeof value.bookings !== 'boolean')
    throw new HttpError(400, 'Choose whether to accept booking requests.')
  for (const color of [value.heroColor, value.buttonColor])
    if (color !== undefined && (typeof color !== 'string' || !/^#[a-f0-9]{6}$/i.test(color)))
      throw new HttpError(400, 'Choose a valid color.')
  const sections = value.sections ?? []
  const sectionOrder = value.sectionOrder
  if (sectionOrder !== undefined && !isWebsiteSectionOrder(sectionOrder))
    throw new HttpError(400, 'Include each page section once.')
  if (!Array.isArray(sections) || sections.length > 8)
    throw new HttpError(400, 'Add up to eight custom sections.')
  let visual: WebsiteDraft['visual']
  if (value.visual !== undefined) {
    try {
      visual = checkedVisual(value.visual)
    } catch (error) {
      throw new HttpError(400, (error as Error).message)
    }
  }
  return {
    ...(visual && { visual }),
    ...(typeof value.heroColor === 'string' ? { heroColor: value.heroColor } : {}),
    ...(typeof value.buttonColor === 'string' ? { buttonColor: value.buttonColor } : {}),
    ...(sectionOrder ? { sectionOrder } : {}),
    ...(sections.length
      ? {
          sections: sections.map((s) => {
            if (!isObject(s)) throw new HttpError(400, 'Check the custom section.')
            return {
              heading: text(s.heading, 'section heading', 100, publish),
              body: text(s.body, 'section copy', 1600, publish),
            }
          }),
        }
      : {}),
    template: template.id,
    services,
    company: text(value.company, 'company name', websiteLimits.company, publish),
    headline: text(value.headline, 'headline', websiteLimits.headline, publish),
    introduction: text(value.introduction, 'introduction', websiteLimits.introduction),
    about: text(value.about, 'about section', websiteLimits.about),
    location: text(value.location, 'location', websiteLimits.location),
    action: text(value.action, 'contact button label', websiteLimits.action, publish),
    privacy: text(value.privacy, 'form privacy statement', websiteLimits.privacy, publish),
    dealStageId: text(value.dealStageId, 'sales stage', 100),
    ownerId: text(value.ownerId, 'lead owner', 100),
    bookings: value.bookings,
    timeZone,
    durationMinutes,
  }
}

function openStage(workspace: Workspace, id: string) {
  return workspace.stages.find(
    (stage) =>
      stage.id === id &&
      stage.outcome === 'open' &&
      workspace.pipelines.some((pipeline) => pipeline.id === stage.pipelineId),
  )
}

function eligibleOwner(workspace: Workspace, id: string, section: 'Calendar' | 'Pipeline') {
  return workspace.members.find(
    (member) =>
      member.id === id && member.active && (member.role === 'admin' || member.access.includes(section)),
  )
}

const validSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export function pageId(input: unknown) {
  if (typeof input !== 'string' || !input || input.length > 64 || !validSlug.test(input))
    throw new HttpError(400, 'Choose a short page address with lowercase letters, numbers and hyphens.')
  return input
}
function pageFrom(request: Request) {
  const page = new URL(request.url).searchParams.get('page')
  return page === null ? '' : pageId(page)
}
function pageTable(page: string) {
  return page ? 'website_landing_pages' : 'website_settings'
}
export async function draftLandingPage(
  env: Env,
  args: Record<string, unknown>,
  guard?: { sql: string; params: (string | number)[] },
) {
  const page = pageId(args.slug)
  if (!isObject(args.copy)) throw new HttpError(400, 'Provide landing page copy.')
  const { workspace } = await requireWorkspace(env)
  const owner = workspace.members.find((m) => m.active && m.role === 'admin')
  if (!owner) throw new HttpError(409, 'Set up an administrator first.')
  const { headline, introduction, action, services = [], about = '', sections, heroColor } = args.copy
  const draft = normalizeDraft(
    {
      ...defaultWebsite(workspace.company, owner.id),
      headline,
      introduction,
      action,
      services,
      about,
      sections,
      heroColor,
    },
    false,
  )
  if (!draft.headline || !draft.action) throw new HttpError(400, 'Include a headline and action label.')
  const result = await env.DB.prepare(
    `INSERT INTO website_landing_pages (id,revision,draft)
    SELECT ?,1,? WHERE (SELECT count(*) FROM website_landing_pages WHERE published IS NULL)<100 AND (${guard?.sql ?? '1'})
    ON CONFLICT(id) DO NOTHING`,
  )
    .bind(page, JSON.stringify(draft), ...(guard?.params ?? []))
    .run()
  if (!result.meta.changes)
    throw new HttpError(
      409,
      'That page already exists or there are 100 unpublished pages. Review drafts in Website builder.',
    )
  return {
    status: 'draft',
    slug: page,
    next: 'Review the draft in Website builder, set lead routing and bookings, then publish manually.',
  }
}
async function readSettings(env: Env, page = '') {
  return env.DB.prepare(
    `SELECT draft, published, published_at, revision, form_key FROM ${pageTable(page)} WHERE id = ?`,
  )
    .bind(page || 1)
    .first<SettingsRow>()
}

const copyFields = [
  'visual',
  'headline',
  'introduction',
  'about',
  'action',
  'heroColor',
  'buttonColor',
  'services',
  'sections',
  'sectionOrder',
  'location',
]
export async function websiteCopy(
  env: Env,
  args: Record<string, unknown>,
  guard?: { sql: string; params: (string | number)[] },
) {
  const page = args.slug === undefined || args.slug === '' ? '' : pageId(args.slug)
  const row = await readSettings(env, page)
  const draft = row ? JSON.parse(row.draft) : null
  if (!guard) {
    const pages = page
      ? undefined
      : (
          await env.DB.prepare('SELECT id FROM website_landing_pages ORDER BY id LIMIT 500').all<{
            id: string
          }>()
        ).results.map((p) => p.id)
    return {
      pages,
      revision: row?.revision,
      copy: draft ? Object.fromEntries(copyFields.map((k) => [k, draft[k]])) : null,
    }
  }
  if (!row || args.revision !== row.revision)
    throw new HttpError(409, 'Check the saved draft revision first.')
  const patch = args.copy
  if (
    !isObject(patch) ||
    !Object.keys(patch).length ||
    Object.keys(patch).some((k) => !copyFields.includes(k))
  )
    throw new HttpError(400, 'Only page text, sections and visual settings can change.')
  const next = normalizeDraft({ ...draft, ...patch }, false)
  const result = await env.DB.prepare(
    `UPDATE ${pageTable(page)} SET draft=?,revision=revision+1 WHERE id=? AND revision=? AND (${guard.sql})`,
  )
    .bind(JSON.stringify(next), page || 1, row.revision, ...guard.params)
    .run()
  if (!result.meta.changes) throw new HttpError(409, 'Page or access changed. Review again.')
  return { status: 'draft', revision: row.revision + 1 }
}

function origins(env: Env, request: Request, page = '') {
  const crmOrigin = new URL(env.PUBLIC_URL || request.url).origin
  const websiteOrigin = env.WEBSITE_ORIGIN ? new URL(env.WEBSITE_ORIGIN).origin : ''
  return {
    crmOrigin,
    websiteOrigin,
    publicUrl: page
      ? (websiteOrigin || crmOrigin) + '/landing/' + page
      : websiteOrigin
        ? websiteOrigin + '/'
        : crmOrigin + '/site',
  }
}

async function settingsResponse(request: Request, env: Env, auth: AuthContext) {
  const page = pageFrom(request)
  const before = new URL(request.url).searchParams.get('before') || ''
  if (before && !/^[\da-f-]{36}$/.test(before)) throw new HttpError(400, 'Invalid inquiry cursor.')
  const [settings, { results }, inquiries] = await Promise.all([
    readSettings(env, page),
    env.DB.prepare(
      `SELECT ${bookingFields} FROM website_submissions WHERE page=? AND booking_status IS NOT NULL
      ORDER BY booking_status = 'pending' DESC, created_at DESC LIMIT 100`,
    )
      .bind(page)
      .all<BookingRow>(),
    env.DB.prepare(
      `SELECT id, contact_id, created_at, notes FROM website_submissions
      WHERE page=? AND (? = '' OR (created_at,id) < (SELECT created_at,id FROM website_submissions WHERE id=?))
      ORDER BY created_at DESC,id DESC LIMIT 51`,
    )
      .bind(page, before, before)
      .all<Pick<BookingRow, 'id' | 'contact_id' | 'created_at'> & { notes: string }>(),
  ])
  await addRecords(
    env,
    auth.state.workspace,
    [...results, ...inquiries.results].map((r) => r.contact_id),
  )
  const contacts = new Map(auth.state.workspace.contacts.map(({ id, name }) => [id, { id, name }]))
  const bookings: WebsiteBooking[] = results.map((row) => ({
    id: row.id,
    contact: contacts.get(row.contact_id),
    ownerId: row.owner_id,
    start: row.starts_at,
    end: row.ends_at,
    timeZone: row.time_zone,
    createdAt: row.created_at,
    status: row.booking_status,
    eventId: auth.state.workspace.events.some((event) => event.id === row.event_id) ? row.event_id : null,
  }))
  const { crmOrigin, websiteOrigin, publicUrl } = origins(env, request, page)
  return json({
    draft: settings ? JSON.parse(settings.draft) : null,
    revision: settings?.revision ?? 0,
    publishedAt: settings?.published_at ?? null,
    hasUnpublishedChanges: Boolean(settings?.published && settings.draft !== settings.published),
    publicUrl,
    crmOrigin,
    dedicatedDomain: Boolean(websiteOrigin),
    bookings,
    moreInquiries: inquiries.results.length > 50,
    inquiries: inquiries.results.slice(0, 50).map(({ id, contact_id, created_at, notes }) => ({
      id,
      contact: contacts.get(contact_id),
      createdAt: created_at,
      notes,
    })),
  })
}

async function saveSettings(request: Request, env: Env, auth: AuthContext) {
  const page = pageFrom(request)
  const table = pageTable(page)
  const { action, draft: input, revision } = await readJsonObject(request, 128_000)
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
    throw new HttpError(400, 'A website revision is required.')
  if (action !== 'save' && action !== 'publish' && action !== 'unpublish')
    throw new HttpError(400, 'Choose a website action.')
  const row = await readSettings(env, page)
  if (revision !== (row?.revision ?? 0))
    throw new HttpError(409, 'The website changed. Reopen the builder and try again.')
  if (action === 'unpublish' && !row?.published) return settingsResponse(request, env, auth)
  const now = new Date().toISOString()
  const publishing = action === 'publish'
  const draft = action === 'unpublish' ? row!.draft : JSON.stringify(normalizeDraft(input, publishing))
  if (publishing) {
    const current: WebsiteDraft = JSON.parse(draft)
    const workspace = auth.state.workspace
    if (
      current.dealStageId &&
      (!openStage(workspace, current.dealStageId) || !eligibleOwner(workspace, current.ownerId, 'Pipeline'))
    )
      throw new HttpError(400, 'Choose an open sales stage and an active owner with Pipeline access.')
    if (current.bookings && !eligibleOwner(workspace, current.ownerId, 'Calendar'))
      throw new HttpError(400, 'Choose an active owner with Calendar access for booking requests.')
  }
  const published = publishing ? draft : action === 'save' ? (row?.published ?? null) : null
  const publishedAt = publishing ? now : action === 'save' ? (row?.published_at ?? null) : null
  const formKey = publishing ? newToken() : action === 'save' ? (row?.form_key ?? null) : null
  const result = await env.DB.prepare(
    `INSERT INTO ${table} (id, revision, draft, published, published_at, form_key)
    SELECT ?, 1, ?, ?, ?, ? WHERE ${sessionGuard}
      AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND revision = ?)
      AND (? = 0 OR EXISTS (SELECT 1 FROM ${table} WHERE id = ?))
    ON CONFLICT (id) DO UPDATE SET revision = ${table}.revision + 1,
      draft = excluded.draft, published = excluded.published, published_at = excluded.published_at, form_key = excluded.form_key
    WHERE ${table}.revision = ?`,
  )
    .bind(
      page || 1,
      draft,
      published,
      publishedAt,
      formKey,
      auth.sessionHash,
      now,
      auth.state.revision,
      revision,
      page || 1,
      revision,
    )
    .run()
  if (result.meta.changes !== 1)
    throw new HttpError(409, 'The workspace or website changed. Reopen the builder and try again.')
  return settingsResponse(request, env, auth)
}

async function decideBooking(request: Request, env: Env, auth: AuthContext, id: string) {
  const { action } = await readJsonObject(request)
  if (action !== 'confirm' && action !== 'decline')
    throw new HttpError(400, 'Choose to confirm or decline the request.')
  const booking = await env.DB.prepare(
    `SELECT ${bookingFields} FROM website_submissions WHERE id = ? AND page=? AND booking_status IS NOT NULL`,
  )
    .bind(id, pageFrom(request))
    .first<BookingRow>()
  if (!booking) throw new HttpError(404, 'Booking request not found.')
  if (booking.booking_status !== 'pending')
    throw new HttpError(409, 'This booking request has already been reviewed.')
  const confirm = action === 'confirm'
  const eventId = confirm ? crypto.randomUUID() : null
  const { workspace } = auth.state
  if (eventId) {
    const start = Date.parse(booking.starts_at)
    const end = Date.parse(booking.ends_at)
    const owner = eligibleOwner(workspace, booking.owner_id, 'Calendar')
    if (!owner || start <= Date.now())
      throw new HttpError(409, 'The requested time has passed or its calendar is unavailable.')
    const conflict = workspace.events.some(
      (event) =>
        event.memberId === owner.id &&
        Date.parse(event.start) < end &&
        Math.max(Date.parse(event.start), Date.parse(event.end) || 0) > start,
    )
    if (conflict) throw new HttpError(409, 'The calendar already has an event during this time.')
    await addRecords(env, workspace, [booking.contact_id])
    const contact = workspace.contacts.find((item) => item.id === booking.contact_id)
    const event: CalendarEvent = {
      id: eventId,
      title: contact ? `Website appointment · ${contact.name}` : 'Website appointment',
      memberId: owner.id,
      start: booking.starts_at,
      end: booking.ends_at,
      shared: false,
      notes: 'Confirmed from a website booking request.',
    }
    // Keep the workspace update and decision in a single transaction.
    const next = await writeWorkspace(
      env,
      auth.state,
      { ...workspace, events: [...workspace.events, event] },
      {
        sessionHash: auth.sessionHash,
        writes: (writeId) => [
          env.DB.prepare(
            `UPDATE website_submissions SET booking_status = CASE WHEN booking_status = 'pending' THEN 'confirmed' ELSE '' END,
          event_id = ? WHERE id = ? AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)`,
          ).bind(eventId, id, writeId),
        ],
      },
    ).catch(async (error: unknown) => {
      const status = await env.DB.prepare('SELECT booking_status FROM website_submissions WHERE id = ?')
        .bind(id)
        .first<string>('booking_status')
      if (status !== 'pending') throw new HttpError(409, 'This booking request has already been reviewed.')
      throw error
    })
    if (!next) throw new HttpError(409, 'The calendar changed. Refresh and review the request again.')
  } else {
    const result = await env.DB.prepare(
      `UPDATE website_submissions SET booking_status = 'declined' WHERE id = ? AND booking_status = 'pending'
       AND ${sessionGuard} AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND revision = ?)`,
    )
      .bind(id, auth.sessionHash, new Date().toISOString(), auth.state.revision)
      .run()
    if (result.meta.changes !== 1)
      throw new HttpError(409, 'The workspace or booking changed. Refresh and try again.')
  }
  return settingsResponse(request, env, auth)
}

async function signature(value: string, key: string) {
  const encoder = new TextEncoder()
  const secret = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return toHex(await crypto.subtle.sign('HMAC', secret, encoder.encode(value)))
}

async function formToken(formKey: string) {
  const value = `${Date.now()}.${crypto.randomUUID()}`
  return `${value}.${await signature(value, formKey)}`
}

async function submissionId(token: string, formKey: string) {
  const match = token.match(/^(\d{13})\.([\da-f-]{36})\.([\da-f]{64})$/)
  if (
    !match ||
    Date.now() - Number(match[1]) > tokenLifetime ||
    Number(match[1]) > Date.now() ||
    !equalDigest(await signature(`${match[1]}.${match[2]}`, formKey), match[3])
  )
    throw new HttpError(400, 'The form expired. Reload the website and try again.')
  return match[2]
}

async function rateLimit(env: Env, request: Request) {
  const bucket = Math.floor(Date.now() / timeWindow)
  const ip = request.headers.get('CF-Connecting-IP')?.slice(0, 64) || 'unknown'
  const ipKey = await digest(`${env.ADMIN_TOKEN || env.DEV_TOKEN || bucket}\n${ip}`)
  const increment = (key: string) =>
    env.DB.prepare(
      `INSERT INTO website_attempts (key, bucket, attempts) VALUES (?, ?, 1)
     ON CONFLICT (key) DO UPDATE SET attempts = CASE WHEN bucket = excluded.bucket THEN min(attempts + 1, 121) ELSE 1 END,
       bucket = excluded.bucket RETURNING attempts`,
    )
      .bind(key, bucket)
      .first<number>('attempts')
  if (((await increment(ipKey)) ?? 0) > 12)
    throw new HttpError(429, 'Too many submissions. Please try again in 15 minutes.')
  return async () => {
    if (((await increment('all')) ?? 0) > 120)
      throw new HttpError(429, 'Too many submissions. Please try again in 15 minutes.')
    await env.DB.prepare('DELETE FROM website_attempts WHERE bucket < ?')
      .bind(bucket - 1)
      .run()
  }
}

function utcTime(localValue: string, timeZone: string) {
  const target = Date.parse(localValue + ':00Z')
  if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 16) !== localValue)
    throw new HttpError(400, 'Enter a valid preferred date and time.')
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  function wallClock(utc: number) {
    const parts = Object.fromEntries(formatter.formatToParts(utc).map(({ type, value }) => [type, value]))
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
  }
  const offsets = new Set(
    [target - oneDay, target, target + oneDay].map((utc) => Date.parse(wallClock(utc) + ':00Z') - utc),
  )
  const possible = [...offsets]
    .map((offset) => target - offset)
    .filter((utc) => wallClock(utc) === localValue)
  if (possible.length !== 1) throw new HttpError(400, 'Choose a time outside the daylight-saving change.')
  if (possible[0] <= Date.now() || possible[0] > Date.now() + 90 * oneDay)
    throw new HttpError(400, 'Choose a future appointment within the next 90 days.')
  return possible[0]
}

async function captureSubmission(
  request: Request,
  env: Env,
  draft: WebsiteDraft,
  formKey: string,
  page: string,
) {
  requireSameOrigin(request)
  if (request.headers.get('Content-Type')?.split(';', 1)[0] !== 'application/x-www-form-urlencoded')
    throw new HttpError(415, 'Use the form on the website to submit your inquiry.')
  const body = new URLSearchParams(new TextDecoder().decode(await readBody(request, 16_384)))
  const id = await submissionId(body.get('token') || '', formKey)
  if (body.get('companyWebsite')) return
  const receipt = () => env.DB.prepare('SELECT id FROM website_submissions WHERE id = ?').bind(id).first()
  if (await receipt()) return
  const countValidSubmission = await rateLimit(env, request)
  const name = text(body.get('name'), 'name', websiteLimits.name, true)
  const email = text(body.get('email'), 'email address', websiteLimits.email, true).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.')
  const company = text(body.get('company') ?? '', 'company', 160)
  const phone = text(body.get('phone') ?? '', 'phone number', websiteLimits.phone)
  const message = text(body.get('message') ?? '', 'message', websiteLimits.message)
  const date = body.get('date') || ''
  const time = body.get('time') || ''
  let start: string | null = null
  let end: string | null = null
  if (date || time) {
    if (!draft.bookings || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time))
      throw new HttpError(400, 'Enter a valid preferred date and time.')
    const instant = utcTime(`${date}T${time}`, draft.timeZone)
    start = new Date(instant).toISOString()
    end = new Date(instant + draft.durationMinutes * 60_000).toISOString()
  }
  await countValidSubmission()
  const now = new Date().toISOString()
  const pointer = `Website inquiry · ${page || 'Home'} · ${now} · See Website builder, Lead routing`
  const notes = [
    `Website inquiry · ${now}`,
    `From ${name} <${email}>`,
    company && 'Company: ' + company,
    phone && `Phone provided: ${phone}`,
    start && `Requested appointment: ${date} ${time} (${draft.timeZone}), pending review`,
    message,
  ]
    .filter(Boolean)
    .join('\n')

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt && (await receipt())) return
    const current = await requireWorkspace(env)
    const { workspace } = current
    const previous =
      workspace.contacts.find((contact) => contact.email.trim().toLowerCase() === email) ??
      (await contactForEmail(env, email))
    if (previous && !workspace.contacts.some((row) => row.id === previous.id))
      workspace.contacts.push(previous)
    const combined = [pointer, previous?.notes].filter(Boolean).join('\n\n')
    const contact: Contact = previous
      ? { ...previous, notes: combined.length <= 50_000 ? combined : previous.notes }
      : {
          id: crypto.randomUUID(),
          name,
          email,
          phone,
          company,
          emailConsent: false,
          smsConsent: false,
          notes: pointer,
        }
    const stage = openStage(workspace, draft.dealStageId)
    const owner = eligibleOwner(workspace, draft.ownerId, 'Pipeline')
    const deal: Deal | undefined =
      stage && owner
        ? {
            id: crypto.randomUUID(),
            title: page ? 'Website inquiry · ' + page : 'Website inquiry',
            contactId: contact.id,
            stageId: stage.id,
            ownerId: owner.id,
            updatedAt: now,
            value: 0,
            notes: pointer,
          }
        : undefined
    const next = {
      ...workspace,
      contacts: previous
        ? workspace.contacts.map((row) => (row.id === contact.id ? contact : row))
        : [...workspace.contacts, contact],
      deals: deal ? [...workspace.deals, deal] : workspace.deals,
    }
    try {
      const saved = await writeWorkspace(env, current, next, {
        internalNotificationsOnly: true,
        writes: (writeId) => [
          env.DB.prepare(
            `INSERT INTO website_submissions (id, contact_id, created_at, notes, owner_id, starts_at, ends_at, time_zone, booking_status,page)
          SELECT CASE WHEN EXISTS (SELECT 1 FROM ${pageTable(page)} WHERE id = ? AND form_key = ?) THEN ? END,
            ?, ?, ?, ?, ?, ?, ?, ?,? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)`,
          ).bind(
            page || 1,
            formKey,
            id,
            contact.id,
            now,
            notes,
            start ? draft.ownerId : null,
            start,
            end,
            start ? draft.timeZone : null,
            start ? 'pending' : null,
            page,
            writeId,
          ),
        ],
      })
      if (saved) return
    } catch (error) {
      // The unique form ID rolls back a duplicate write, including the CRM changes.
      if (await receipt()) return
      if ((await readSettings(env, page))?.form_key !== formKey)
        throw new HttpError(409, 'The website changed. Reload the page and submit the form again.')
      throw error
    }
  }
  throw new HttpError(409, 'The workspace is busy. Please submit the form again.')
}

function websiteResponse(body: string, status = 200, method = 'GET', extra?: HeadersInit) {
  const headers = new Headers(extra)
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Cache-Control', 'no-store')
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  )
  headers.set('Referrer-Policy', 'same-origin')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('X-Frame-Options', 'DENY')
  return new Response(method === 'HEAD' ? null : body, { status, headers })
}

async function publicWebsite(request: Request, env: Env, publicHost: boolean) {
  const url = new URL(request.url)
  const match = url.pathname.match(/^\/landing\/([a-z0-9-]{1,64})(?:\/submit)?$/)
  const page = match?.[1] || ''
  const home = page ? '/landing/' + page : publicHost ? '/' : '/site'
  const formPath = page ? home + '/submit' : '/site/submit'
  const homepage = url.pathname === home || (!publicHost && url.pathname === '/site/')
  const submission = url.pathname === formPath
  const bundle = publicHost && env.WEBSITE_BUNDLES === 'true'
  const tokenRequest = bundle && url.pathname === '/site/token'
  const missing = () => websiteResponse('Website not found.', 404, request.method)
  if (!homepage && !submission && !tokenRequest) return missing()
  if (tokenRequest) {
    requireSameOrigin(request)
    if (request.method !== 'GET') return missing()
  }
  if (homepage && !['GET', 'HEAD'].includes(request.method))
    return websiteResponse('Use GET or HEAD.', 405, request.method, { Allow: 'GET, HEAD' })
  if (submission && request.method !== 'POST')
    return websiteResponse('Use POST.', 405, request.method, { Allow: 'POST' })
  const { websiteOrigin, publicUrl } = origins(env, request, page)
  if (!publicHost && websiteOrigin)
    return homepage ? websiteResponse('', 308, request.method, { Location: publicUrl }) : missing()
  const row = await readSettings(env, page)
  if (!row?.published || !row.form_key) return missing()
  const draft: WebsiteDraft = JSON.parse(row.published)
  if (tokenRequest) return json({ token: await formToken(row.form_key), submitPath: formPath })
  const model = { submitPath: formPath, canonical: publicUrl }
  if (submission) {
    const destination = (key: string) => {
      const value = bundle && url.searchParams.get(key)
      if (!value) return null
      if (!/^\/(?!\/)/.test(value) || /[\\\x00-\x1f]/.test(value))
        throw new HttpError(400, 'Use a local return path.')
      const target = new URL(value, url.origin)
      if (target.origin !== url.origin || target.pathname.startsWith('//'))
        throw new HttpError(400, 'Use a local return path.')
      return target.href
    }
    const success = destination('success'),
      failure = destination('error')
    try {
      await captureSubmission(request, env, draft, row.form_key, page)
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      if (failure && error.status !== 403)
        return websiteResponse('', 303, request.method, { Location: failure })
      return websiteResponse(
        renderWebsite(draft, { ...model, token: await formToken(row.form_key), notice: error.message }),
        error.status,
        request.method,
        error.status === 429 ? { 'Retry-After': '900' } : undefined,
      )
    }
    return websiteResponse('', 303, request.method, { Location: success ?? `${home}?submitted=1#contact` })
  }
  const token = request.method === 'HEAD' ? '' : await formToken(row.form_key)
  let html = renderWebsite(draft, { ...model, token, submitted: url.searchParams.get('submitted') === '1' })
  if (await webEnabled(env))
    html = html.replace(
      '</body>',
      '<a href="/support" target="_blank" rel="noopener" style="position:fixed;bottom:16px;right:16px;background:#22231d;color:white;border-radius:40px;padding:13px 20px;z-index:5">Chat with us ↗</a></body>',
    )
  return websiteResponse(html, 200, request.method)
}

export async function handleWebsite(
  request: Request,
  env: Env,
  auth: AuthContext | null,
  publicHost = false,
) {
  const { pathname } = new URL(request.url)
  if (publicHost || pathname === '/site' || pathname.startsWith('/site/') || pathname.startsWith('/landing/'))
    return publicWebsite(request, env, publicHost)
  if (pathname !== '/api/website' && !pathname.startsWith('/api/website/')) return null
  if (!auth) throw new HttpError(401, 'Sign in to continue.')
  if (!auth.member.active || auth.member.role !== 'admin')
    throw new HttpError(403, 'Administrator access is required.')
  if (pathname === '/api/website/github') {
    const page = pageFrom(request)
    return siteGithub(request, env, page, () => readSettings(env, page))
  }
  if (pathname === '/api/website/read' && request.method === 'POST') return readWebsite(request, env)
  if (pathname === '/api/website/pages' && request.method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT p.id, json_extract(p.draft,'$.headline') AS headline,p.published_at AS publishedAt,
    (SELECT count(*) FROM website_submissions s WHERE s.page=p.id) AS leads,
    (SELECT count(*) FROM website_submissions s WHERE s.page=p.id AND s.booking_status='pending') AS pending
    FROM website_landing_pages p ORDER BY p.id`,
    ).all()
    return json({ pages: results, home: origins(env, request).publicUrl })
  }
  if (pathname === '/api/website' && request.method === 'GET') return settingsResponse(request, env, auth)
  if (pathname === '/api/website' && request.method === 'POST') return saveSettings(request, env, auth)
  const booking = pathname.match(/^\/api\/website\/bookings\/([\da-f-]{36})$/)
  if (booking && request.method === 'POST') return decideBooking(request, env, auth, booking[1])
  return json({ error: 'Website endpoint not found.' }, 404)
}
