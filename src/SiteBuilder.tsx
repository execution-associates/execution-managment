import SiteCanvas, { type Sample } from './SiteCanvas'
import SiteInspector from './SiteInspector'
import { useDraftHistory, removeItem, moveBlock } from './site-design'
import { effectiveSectionOrder, visualOrder, withSectionOrder } from './site-visual'
import { Redo2, Undo2, Eye, MousePointer2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CalendarDays,
  ExternalLink,
  Globe,
  Monitor,
  Plus,
  Smartphone,
  Sparkles,
  Trash2,
  WandSparkles,
  X,
} from 'lucide-react'
import type { PageProps } from './model'
import { api, CopyButton, Field, Toggle } from './ui'
import {
  defaultWebsite,
  renderWebsite,
  websiteLimits,
  websiteSectionLabels,
  websiteTemplates,
  type WebsiteDraft,
  type WebsiteSettings,
} from './website-template'
import './website-builder.css'
import SiteAssistant, { type SiteConversation } from './SiteAssistant'
import SiteGitHub from './SiteGitHub'

const tabs = ['Content', 'Design', 'Edit with AI', 'GitHub', 'Lead routing', 'Bookings', 'Domains'] as const
type Tab = (typeof tabs)[number]
const dateTime = (time: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(
    new Date(time),
  )

function domainSettings(domain: string, subdomain: string) {
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
  const host = domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')
  const prefix = subdomain.trim().toLowerCase()
  if (
    !label.test(prefix) ||
    host.length + prefix.length + 1 > 253 ||
    !host.split('.').every((part) => label.test(part)) ||
    !/\.[a-z]{2,63}$/.test(host)
  )
    return
  const crm = new URL('https://' + prefix + '.' + host)
  const website = new URL('https://' + host)
  const environment = `PUBLIC_URL=${crm.origin}\nWEBSITE_ORIGIN=${website.origin}`
  return {
    crm,
    website,
    environment: environment + '\nWEBSITE_PROXY_ADDRESS=127.0.0.1',
    agent: [
      'Plan a two-domain deployment of my existing Execution Managment installation. Read docs/website.md and the current release instructions.',
      'Serve the public website at ' +
        website.origin +
        ' and the private CRM at ' +
        crm.origin +
        '. Use the existing Worker or VM, database and files.',
      'Check existing DNS, HTTPS, active traffic, email records, callback URLs and backups. Show me conflicts and a rollback plan. Ask before changing DNS, deploying or replacing any live site. Keep all secrets private.',
      'Merge these environment values without removing unrelated settings:',
      environment,
      'On Workers, preserve existing route ownership. Use Custom Domains or scoped Worker routes with assets.run_worker_first=true. On a VM, use TLS and preserve Host in the proxy. After approval verify the CRM login and check that /api/workspace and /mcp on the website return 404. Leave publishing to me in the builder.',
    ].join('\n'),
    caddy: `${crm.host}, ${website.host} {\n  reverse_proxy 127.0.0.1:8787 {\n    header_up X-Real-IP {remote_host}\n  }\n}`,
    cloudflare: JSON.stringify(
      {
        vars: { PUBLIC_URL: crm.origin, WEBSITE_ORIGIN: website.origin },
        routes: [crm.host, website.host].map((pattern) => ({ pattern, custom_domain: true })),
        assets: { run_worker_first: true },
      },
      null,
      2,
    ),
  }
}

type SuggestedCopy = Partial<
  Pick<
    WebsiteDraft,
    'company' | 'headline' | 'introduction' | 'about' | 'services' | 'action' | 'heroColor' | 'sections'
  >
>

export default function SiteBuilder({
  data,
  me,
  demo,
  go,
  onClose,
  notify,
  refresh,
  suggestedCopy,
  page = '',
  startTab = 'Content',
  connectAI,
  connecting,
  back,
}: PageProps & {
  onClose: () => void
  suggestedCopy?: SuggestedCopy
  page?: string
  startTab?: Tab
  connectAI: () => void
  connecting: boolean
  back: () => void
}) {
  const suffix = page ? '?page=' + encodeURIComponent(page) : ''
  const dialog = useRef<HTMLDialogElement>(null)
  const initial = useRef(defaultWebsite(data.company, me.id))
  const {
    draft,
    edit: setDraft,
    replace,
    undo,
    redo,
  } = useDraftHistory({ ...initial.current, ...suggestedCopy })
  const [selected, select] = useState('')
  const [sample, setSample] = useState<Sample>()
  const [jump, setJump] = useState(0)
  const [previewOnly, preview] = useState(false)
  function pick(id: string, scroll = false) {
    select(id)
    if (scroll) setJump((n) => n + 1)
    if (tab !== 'Edit with AI' || id === 'privacy') setTab('Design')
  }
  const [settings, setSettings] = useState<WebsiteSettings | null>(null)
  const [domain, setDomain] = useState('')
  const [subdomain, setSubdomain] = useState('crm')
  const [tab, setTab] = useState<Tab>(startTab)
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [working, setWorking] = useState(!demo)
  const [locked, lock] = useState(false)
  const [conversation, updateConversation] = useState<SiteConversation>({ history: [] })
  const [published, publishedNow] = useState(false)
  const [error, setError] = useState('')
  const [askUnpublish, setAskUnpublish] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  useEffect(() => {
    if (demo) return
    let active = true
    api<WebsiteSettings>('website' + suffix)
      .then((result) => {
        if (!active) return
        setSettings(result)
        const siteHost = new URL(result.publicUrl).hostname
        const crmHost = new URL(result.crmOrigin).hostname
        if (result.dedicatedDomain) {
          setDomain(siteHost)
          if (crmHost.endsWith('.' + siteHost)) setSubdomain(crmHost.slice(0, -siteHost.length - 1))
        } else if (crmHost.startsWith('crm.') && !crmHost.endsWith('.workers.dev'))
          setDomain(crmHost.slice(4))
        replace({ ...(result.draft ?? initial.current), ...suggestedCopy }, true)
        select('')
        updateConversation({ history: [] })
        setError('')
      })
      .catch((error: Error) => {
        if (active) setError(error.message)
      })
      .finally(() => {
        if (active) setWorking(false)
      })
    return () => {
      active = false
    }
  }, [demo, reload, suggestedCopy, suffix])

  const update = <Key extends keyof WebsiteDraft>(key: Key, value: WebsiteDraft[Key]) =>
    setDraft((previous) => ({ ...previous, [key]: value }), typeof value === 'string' ? key : undefined)
  const changeService = (index: number, key: 'name' | 'description', value: string) =>
    update(
      'services',
      draft.services.map((service, i) => (i === index ? { ...service, [key]: value } : service)),
    )
  const sectionOrder = effectiveSectionOrder(draft)
  function moveSection(index: number, offset: number) {
    const next = [...sectionOrder]
    next.splice(index + offset, 0, ...next.splice(index, 1))
    setDraft(withSectionOrder(draft, next))
  }
  const savedDraft = settings?.draft ?? initial.current
  const dirty = JSON.stringify(draft) !== JSON.stringify(savedDraft)
  const live = Boolean(settings?.publishedAt)
  const busy = working || (!settings && !demo)
  const hosts = domainSettings(domain, subdomain)
  const owner = data.members.find(({ id }) => id === draft.ownerId)
  const ownerCan = (section: 'Calendar' | 'Pipeline') =>
    owner?.active && (owner.role === 'admin' || owner.access.includes(section))
  const canPublish = Boolean(
    draft.company.trim() &&
    draft.headline.trim() &&
    draft.action.trim() &&
    draft.privacy.trim() &&
    (!draft.dealStageId || ownerCan('Pipeline')) &&
    (!draft.bookings || ownerCan('Calendar')),
  )
  const timeZones = Array.from(new Set([draft.timeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])).sort()

  function generate() {
    const company = draft.company.trim()
    if (!company) return
    const service = draft.services.find((item) => item.name.trim())?.name.trim()
    const location = draft.location.trim()
    const headline = service && location ? `${service} in ${location}` : service || company
    const introduction = [
      service && location ? `${company} offers ${service} in ${location}.` : '',
      service && !location ? `${company} offers ${service}.` : '',
      !service && location ? `${company} serves ${location}.` : '',
      'Tell us what you’re looking for and we’ll get in touch.',
    ]
      .filter(Boolean)
      .join(' ')
    setDraft({
      ...draft,
      headline: draft.headline.trim() || (headline.length <= websiteLimits.headline ? headline : company),
      introduction: draft.introduction.trim() || introduction,
    })
  }

  function reloadSettings() {
    setWorking(true)
    setReload((value) => value + 1)
  }

  function updateInbox(result: WebsiteSettings) {
    // A different administrator may have edited the site while this draft
    // was open. A booking decision must not advance our editing revision.
    setSettings((current) =>
      current
        ? {
            ...current,
            bookings: result.bookings,
            inquiries: result.inquiries,
            moreInquiries: result.moreInquiries,
          }
        : result,
    )
  }

  async function refreshBookings(before?: string) {
    setWorking(true)
    setError('')
    try {
      const result = await api<WebsiteSettings>(
        'website' + suffix + (before ? (page ? '&' : '?') + 'before=' + encodeURIComponent(before) : ''),
      )
      updateInbox(result)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Booking requests could not be refreshed.')
    } finally {
      setWorking(false)
    }
  }

  async function persist(action: 'save' | 'publish' | 'unpublish', base: WebsiteSettings) {
    setError('')
    const result = await api<WebsiteSettings>('website' + suffix, {
      action,
      draft,
      revision: base.revision,
    })
    if (result.revision !== base.revision + 1) throw Error('The page changed. Reload before continuing.')
    if ((action === 'publish' && !result.publishedAt) || (action === 'unpublish' && result.publishedAt)) {
      throw Error('The website response did not confirm the publication change. Reload before continuing.')
    }
    setSettings(result)
    if (action !== 'unpublish' && result.draft) replace(result.draft)
    publishedNow(action === 'publish')
    notify(
      action === 'publish'
        ? 'Website published'
        : action === 'unpublish'
          ? 'Website unpublished'
          : 'Website draft saved',
    )
    setAskUnpublish(false)
    return result
  }

  async function saveWebsite(action: 'save' | 'publish' | 'unpublish') {
    if (!settings || busy) return
    setWorking(true)
    setError('')
    try {
      await persist(action, settings)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The website could not be updated.')
    } finally {
      setWorking(false)
    }
  }

  async function reviewBooking(id: string, action: 'confirm' | 'decline') {
    setWorking(true)
    setError('')
    try {
      updateInbox(await api<WebsiteSettings>(`website/bookings/${id}` + suffix, { action }))
      if (action === 'confirm') await refresh()
      notify(action === 'confirm' ? 'Appointment added to the calendar' : 'Booking request declined')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The booking could not be updated.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="modal website-builder"
      aria-labelledby="website-builder-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!locked) onClose()
      }}
    >
      <header className="website-builder-heading">
        <div className="website-builder-title">
          <span aria-hidden="true">
            <Globe size={21} />
          </span>
          <div>
            <h2 id="website-builder-title">{page ? 'Landing page · ' + page : 'Website builder'}</h2>
            <p>
              {demo
                ? 'Demo preview'
                : live
                  ? dirty || settings?.hasUnpublishedChanges
                    ? 'Live · Unpublished changes'
                    : 'Live'
                  : 'Draft'}
            </p>
          </div>
        </div>
        <div className="website-builder-actions" inert={locked}>
          <button
            className="btn"
            type="button"
            disabled={working}
            onClick={() => {
              if (!dirty || window.confirm('Discard unsaved page changes?')) back()
            }}
          >
            <ArrowLeft size={16} /> Back to pages
          </button>
          {live && (
            <a className="btn" href={settings?.publicUrl} target="_blank" rel="noreferrer">
              <ExternalLink size={15} /> View site
            </a>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => void saveWebsite('save')}
            disabled={demo || busy || !dirty}
          >
            Save draft
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void saveWebsite('publish')}
            disabled={demo || busy || !canPublish}
          >
            {live ? 'Publish changes' : 'Publish website'}
          </button>
          <button type="button" className="icon-btn" aria-label="Close website builder" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
      </header>
      {published && !dirty && settings && (
        <div className="website-builder-alert" role="status">
          <span>Published. Refresh the live page to see your changes.</span>
          <a href={settings.publicUrl} target="_blank" rel="noreferrer">
            Open live page ↗
          </a>
        </div>
      )}
      {error && (
        <div className="website-builder-alert" role="alert">
          <span>{error}</span>
          <button type="button" className="btn small" disabled={working} onClick={reloadSettings}>
            Reload website
          </button>
        </div>
      )}
      <div className="website-builder-layout" inert={busy} aria-busy={working}>
        <div className="website-builder-left">
          <nav className="website-builder-nav" aria-label="Website settings" inert={locked}>
            {tabs.map((item) => (
              <button
                key={item}
                type="button"
                aria-current={tab === item ? 'page' : undefined}
                onClick={() => {
                  setTab(item)
                  if (item === 'Design' || item === 'Edit with AI') preview(false)
                  if (item === 'Content') select('')
                }}
              >
                {item === 'Edit with AI' && <Sparkles size={14} aria-hidden="true" />}
                {item}
              </button>
            ))}
          </nav>
          <div className="website-builder-panel" key={tab}>
            {tab === 'Design' && (
              <SiteInspector
                id={selected || 'hero'}
                sample={sample}
                draft={draft}
                change={setDraft}
                select={(id) => {
                  preview(false)
                  pick(id, true)
                }}
                ask={() => {
                  select(selected || 'hero')
                  setTab('Edit with AI')
                }}
              />
            )}
            {tab === 'Edit with AI' && (
              <SiteAssistant
                selection={selected || undefined}
                selectionSize={selected && sample?.id === selected ? sample.size : undefined}
                clearSelection={() => select('')}
                draft={draft}
                page={page}
                member={me.id}
                demo={demo}
                connecting={connecting}
                connect={connectAI}
                change={setDraft}
                lock={lock}
                conversation={conversation}
                updateConversation={updateConversation}
              />
            )}
            {tab === 'GitHub' && (
              <SiteGitHub
                draft={draft}
                page={page}
                settings={settings}
                demo={demo}
                dirty={dirty}
                canPublish={canPublish}
                lock={lock}
                change={setDraft}
                save={(publish, base) => persist(publish ? 'publish' : 'save', base)}
              />
            )}
            {tab === 'Content' && (
              <>
                <section className="website-builder-section">
                  <button
                    className="btn small"
                    type="button"
                    onClick={() => {
                      preview(false)
                      setTab('Design')
                    }}
                  >
                    <MousePointer2 size={15} /> Edit on the page
                  </button>
                  <p>Click text in the preview to type. Select a section to move, resize or restyle it.</p>
                </section>
                <section className="website-builder-section">
                  <h3>Page section order</h3>
                  {sectionOrder.map((key, index) => (
                    <div className="website-section-order" key={key}>
                      <span>{websiteSectionLabels[key]}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={'Move ' + websiteSectionLabels[key] + ' up'}
                        disabled={index === 0}
                        onClick={() => moveSection(index, -1)}
                      >
                        <ArrowUp size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={'Move ' + websiteSectionLabels[key] + ' down'}
                        disabled={index === sectionOrder.length - 1}
                        onClick={() => moveSection(index, 1)}
                      >
                        <ArrowDown size={16} />
                      </button>
                    </div>
                  ))}
                </section>
                <section className="website-builder-section">
                  <h3>Business details</h3>
                  <Field label="Company name">
                    <input
                      value={draft.company}
                      maxLength={websiteLimits.company}
                      onChange={(event) => update('company', event.target.value)}
                    />
                  </Field>
                  <Field label="City or service area">
                    <input
                      value={draft.location}
                      maxLength={websiteLimits.location}
                      onChange={(event) => update('location', event.target.value)}
                    />
                  </Field>
                  {draft.services.map((service, index) => (
                    <div className="website-builder-service" key={index}>
                      <div className="website-builder-inline">
                        <Field label="Service name">
                          <input
                            value={service.name}
                            maxLength={websiteLimits.serviceName}
                            onChange={(event) => changeService(index, 'name', event.target.value)}
                          />
                        </Field>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Remove service ${index + 1}`}
                          onClick={() => setDraft(removeItem(draft, 'services', index))}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                      <Field label="Service description">
                        <textarea
                          value={service.description}
                          rows={2}
                          maxLength={websiteLimits.serviceDescription}
                          onChange={(event) => changeService(index, 'description', event.target.value)}
                        />
                      </Field>
                    </div>
                  ))}
                  <div className="website-builder-inline website-builder-generate">
                    {draft.services.length < 12 && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => update('services', [...draft.services, { name: '', description: '' }])}
                      >
                        <Plus size={15} /> Add service
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn small"
                      onClick={generate}
                      disabled={busy || !draft.company.trim()}
                    >
                      <WandSparkles size={15} /> Generate starter copy
                    </button>
                  </div>
                </section>
                <section className="website-builder-section">
                  <h3>Optional starting styles</h3>
                  <p>
                    Choose a starting look or personalize the color and build your own sections below. For a
                    custom codebase, use the agent brief on the page list.
                  </p>
                  <label className="row">
                    Hero color
                    <input
                      style={{ width: 72 }}
                      type="color"
                      value={draft.heroColor || '#332320'}
                      onChange={(e) => update('heroColor', e.target.value)}
                    />
                  </label>
                  {draft.heroColor && (
                    <button
                      className="btn small"
                      type="button"
                      onClick={() => update('heroColor', undefined)}
                    >
                      Reset color
                    </button>
                  )}
                  <label className="row">
                    Button color
                    <input
                      type="color"
                      style={{ width: 72 }}
                      value={draft.buttonColor || '#ffad93'}
                      onChange={(e) => update('buttonColor', e.target.value)}
                    />
                  </label>
                  {draft.buttonColor && (
                    <button className="btn small" onClick={() => update('buttonColor', undefined)}>
                      Reset button color
                    </button>
                  )}
                  <div className="website-builder-templates">
                    {websiteTemplates.map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        data-template={item.id}
                        aria-pressed={draft.template === item.id}
                        title={item.description}
                        onClick={() => update('template', item.id)}
                      >
                        <span aria-hidden="true">
                          <i />
                          <i />
                          <i />
                        </span>
                        {item.name}
                      </button>
                    ))}
                  </div>
                </section>
                <section className="website-builder-section">
                  <h3>Custom sections</h3>
                  {visualOrder(draft)
                    .filter((id) => id.startsWith('section.'))
                    .map((id) => Number(id.slice(8)))
                    .map((index) => {
                      const block = draft.sections![index]
                      return (
                        <div key={index} className="studio-box">
                          <Field label="Section heading">
                            <input
                              maxLength={100}
                              value={block.heading}
                              onChange={(e) =>
                                update(
                                  'sections',
                                  draft.sections?.map((s, i) =>
                                    i === index ? { ...s, heading: e.target.value } : s,
                                  ),
                                )
                              }
                            />
                          </Field>
                          <Field label="Section text">
                            <textarea
                              maxLength={1600}
                              value={block.body}
                              onChange={(e) =>
                                update(
                                  'sections',
                                  draft.sections?.map((s, i) =>
                                    i === index ? { ...s, body: e.target.value } : s,
                                  ),
                                )
                              }
                            />
                          </Field>
                          <div className="actions">
                            <button
                              className="btn small"
                              disabled={visualOrder(draft).indexOf('section.' + index) <= 0}
                              onClick={() => {
                                const order = visualOrder(draft)
                                const id = 'section.' + index
                                setDraft(moveBlock(draft, id, order.indexOf(id) - 1))
                              }}
                            >
                              Move up
                            </button>
                            <button
                              className="btn small"
                              onClick={() => setDraft(removeItem(draft, 'sections', index))}
                            >
                              Remove section
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  <button
                    className="btn small"
                    disabled={(draft.sections?.length ?? 0) >= 8}
                    onClick={() => update('sections', [...(draft.sections ?? []), { heading: '', body: '' }])}
                  >
                    <Plus size={16} /> Add section
                  </button>
                </section>
                <section className="website-builder-section">
                  <h3>Page copy</h3>
                  <Field label="Headline">
                    <input
                      value={draft.headline}
                      maxLength={websiteLimits.headline}
                      onChange={(event) => update('headline', event.target.value)}
                    />
                  </Field>
                  <Field label="Introduction">
                    <textarea
                      value={draft.introduction}
                      rows={3}
                      maxLength={websiteLimits.introduction}
                      onChange={(event) => update('introduction', event.target.value)}
                    />
                  </Field>
                  <Field label="About your business">
                    <textarea
                      value={draft.about}
                      rows={4}
                      maxLength={websiteLimits.about}
                      onChange={(event) => update('about', event.target.value)}
                    />
                  </Field>
                  <Field label="Contact button label">
                    <input
                      value={draft.action}
                      maxLength={websiteLimits.action}
                      onChange={(event) => update('action', event.target.value)}
                    />
                  </Field>
                </section>
              </>
            )}
            {tab === 'Lead routing' && (
              <>
                <section className="website-builder-section">
                  <h3>CRM capture</h3>
                  <p>
                    Inquiries create a contact or add a note to an existing contact with the same email. The
                    form leaves email and SMS consent unchanged.
                  </p>
                  <Field label="Sales pipeline stage">
                    <select
                      value={draft.dealStageId}
                      onChange={(event) => update('dealStageId', event.target.value)}
                    >
                      <option value="">Capture contacts only</option>
                      {data.pipelines.map((pipeline) => (
                        <optgroup key={pipeline.id} label={pipeline.name}>
                          {data.stages
                            .filter((stage) => stage.pipelineId === pipeline.id && stage.outcome === 'open')
                            .map((stage) => (
                              <option key={stage.id} value={stage.id}>
                                {stage.name}
                              </option>
                            ))}
                        </optgroup>
                      ))}
                      {draft.dealStageId &&
                        !data.stages.some(
                          ({ id, outcome }) => id === draft.dealStageId && outcome === 'open',
                        ) && <option value={draft.dealStageId}>Unavailable stage</option>}
                    </select>
                  </Field>
                  <Field label="Lead and booking owner">
                    <select value={draft.ownerId} onChange={(event) => update('ownerId', event.target.value)}>
                      <option value="">Choose a team member</option>
                      {data.members
                        .filter(({ active }) => active)
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      {draft.ownerId && !owner?.active && (
                        <option value={draft.ownerId}>Unavailable member</option>
                      )}
                    </select>
                  </Field>
                  {draft.dealStageId && !ownerCan('Pipeline') && (
                    <p role="status">The owner needs access to Pipeline.</p>
                  )}
                  {draft.bookings && !ownerCan('Calendar') && (
                    <p role="status">The owner needs access to Calendar.</p>
                  )}
                </section>
                <section className="website-builder-section">
                  <h3>Form privacy</h3>
                  <Field label="Privacy statement">
                    <textarea
                      value={draft.privacy}
                      rows={4}
                      maxLength={websiteLimits.privacy}
                      onChange={(event) => update('privacy', event.target.value)}
                    />
                  </Field>
                </section>
                <section className="website-builder-section">
                  <div className="website-builder-inline">
                    <h3>Inquiries</h3>
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy}
                      onClick={() => void refreshBookings()}
                    >
                      Show latest
                    </button>
                  </div>
                  {!settings?.inquiries.length && <p>No website inquiries yet.</p>}
                  {settings?.inquiries.map((item) => (
                    <details key={item.id}>
                      <summary>
                        {item.contact?.name ?? 'Inquiry'} · {new Date(item.createdAt).toLocaleString()}
                      </summary>
                      <p className="website-inquiry-note">{item.notes}</p>
                      {item.contact && (
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => {
                            go('Contacts', item.contact!.id)
                            onClose()
                          }}
                        >
                          Open contact
                        </button>
                      )}
                    </details>
                  ))}
                  {settings?.moreInquiries && (
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy}
                      onClick={() => void refreshBookings(settings.inquiries.at(-1)?.id)}
                    >
                      Older inquiries
                    </button>
                  )}
                </section>
              </>
            )}
            {tab === 'Bookings' && (
              <>
                <section className="website-builder-section">
                  <h3>Booking requests</h3>
                  <Toggle
                    checked={draft.bookings}
                    onChange={(value) => update('bookings', value)}
                    label="Accept appointment requests"
                  />
                  {draft.bookings && (
                    <>
                      <p>
                        Visitors choose a preferred time in your business time zone. Confirm a request to add
                        it to the assigned owner’s calendar.
                      </p>
                      <Field label="Business time zone">
                        <select
                          value={draft.timeZone}
                          onChange={(event) => update('timeZone', event.target.value)}
                        >
                          {timeZones.map((zone) => (
                            <option key={zone} value={zone}>
                              {zone.replaceAll('_', ' ')}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Appointment duration">
                        <select
                          value={draft.durationMinutes}
                          onChange={(event) => update('durationMinutes', Number(event.target.value))}
                        >
                          {[15, 30, 45, 60, 75, 90].map((value) => (
                            <option key={value} value={value}>
                              {value} minutes
                            </option>
                          ))}
                        </select>
                      </Field>
                      {!ownerCan('Calendar') && (
                        <p>Select an active owner with Calendar access in Lead routing.</p>
                      )}
                    </>
                  )}
                </section>
                <section className="website-builder-section">
                  <div className="website-builder-inline">
                    <h3>Requests</h3>
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy}
                      onClick={() => void refreshBookings()}
                    >
                      Refresh
                    </button>
                  </div>
                  {!settings?.bookings.length && <p>No booking requests yet.</p>}
                  {settings?.bookings.map((item) => (
                    <article className="website-builder-booking" key={item.id}>
                      <div className="website-builder-inline">
                        <strong>{item.contact?.name ?? 'Contact removed'}</strong>
                        <span className="website-booking-status" data-status={item.status}>
                          {item.status}
                        </span>
                      </div>
                      <p>
                        {dateTime(item.start, item.timeZone)} · {item.timeZone.replaceAll('_', ' ')}
                      </p>
                      <p>
                        {data.members.find((member) => member.id === item.ownerId)?.name ??
                          'Owner unavailable'}
                      </p>
                      {item.status === 'pending' && (
                        <div className="website-builder-inline">
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={busy || Date.parse(item.start) <= Date.now()}
                            onClick={() => void reviewBooking(item.id, 'confirm')}
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            className="btn small"
                            disabled={busy}
                            onClick={() => void reviewBooking(item.id, 'decline')}
                          >
                            Decline
                          </button>
                        </div>
                      )}
                      {item.status === 'confirmed' && !item.eventId && <p>Calendar event removed</p>}
                      {item.eventId && (
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => {
                            go('Calendar', item.eventId!)
                            onClose()
                          }}
                        >
                          <CalendarDays size={14} /> Open calendar
                        </button>
                      )}
                    </article>
                  ))}
                </section>
              </>
            )}
            {tab === 'Domains' && (
              <>
                <section className="website-builder-section">
                  <h3>Public website address</h3>
                  {settings && (
                    <>
                      <p className="website-url">{settings.publicUrl}</p>
                      <CopyButton value={settings.publicUrl} label="Copy address" />
                    </>
                  )}
                  {!settings?.dedicatedDomain && (
                    <p>Publish on your CRM host, or use a separate public domain.</p>
                  )}
                  {live && !askUnpublish && (
                    <button type="button" className="btn small" onClick={() => setAskUnpublish(true)}>
                      Unpublish website
                    </button>
                  )}
                  {askUnpublish && (
                    <div className="website-builder-inline">
                      <button
                        type="button"
                        className="btn small"
                        disabled={busy}
                        onClick={() => void saveWebsite('unpublish')}
                      >
                        Confirm unpublish
                      </button>
                      <button type="button" className="btn small" onClick={() => setAskUnpublish(false)}>
                        Cancel
                      </button>
                    </div>
                  )}
                </section>
                <section className="website-builder-section">
                  <h3>Use your own domain</h3>
                  <p>
                    Keep /site for now or plan two addresses on this installation. Enter a domain you own.
                    This prepares instructions and leaves your DNS unchanged.
                  </p>
                  <Field label="Website domain">
                    <input
                      placeholder="example.com"
                      value={domain}
                      onChange={(e) => setDomain(e.target.value)}
                      autoCapitalize="none"
                    />
                  </Field>
                  <Field label="CRM subdomain">
                    <input
                      placeholder="crm"
                      value={subdomain}
                      onChange={(e) => setSubdomain(e.target.value)}
                      autoCapitalize="none"
                    />
                  </Field>
                  {!hosts && domain && (
                    <p role="alert">
                      Check the domain and CRM prefix. Use a hostname without a path and a single prefix like
                      crm.
                    </p>
                  )}
                  {hosts && (
                    <>
                      <dl className="website-domain-list">
                        <div>
                          <dt>CRM app</dt>
                          <dd>{hosts.crm.host}</dd>
                        </div>
                        <div>
                          <dt>Public website</dt>
                          <dd>{hosts.website.host}</dd>
                        </div>
                      </dl>
                      <p>
                        Check for an existing website before switching traffic. Give your agent this plan or
                        follow the hosting instructions below.
                      </p>
                      <CopyButton label="Copy setup for my agent" value={hosts.agent} />
                      <details>
                        <summary>Cloudflare Workers</summary>
                        <p>
                          Add both hostnames as Custom Domains on the existing Worker. Merge these entries
                          into your Wrangler configuration, then apply D1 migrations and deploy.
                        </p>
                        <pre>{hosts.cloudflare}</pre>
                        <CopyButton value={hosts.cloudflare} label="Copy Wrangler settings" />
                      </details>
                      <details>
                        <summary>VM or Docker</summary>
                        <p>
                          Point both DNS records to the existing reverse proxy. Set these variables and
                          configure HTTPS for both hostnames before restarting. The proxy IP below assumes
                          Caddy is on the same VM and overwrites X-Real-IP. For containers use the direct
                          proxy address, or omit WEBSITE_PROXY_ADDRESS.
                        </p>
                        <pre>{hosts.environment}</pre>
                        <CopyButton value={hosts.environment} label="Copy environment settings" />
                        <pre>{hosts.caddy}</pre>
                        <CopyButton value={hosts.caddy} label="Copy Caddy example" />
                      </details>
                    </>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
        <section className="website-builder-preview" aria-label="Live preview">
          <header>
            <button
              type="button"
              aria-pressed={!previewOnly}
              disabled={locked}
              onClick={() => preview(!previewOnly)}
              title={previewOnly ? 'Return to editing' : 'View without editing controls'}
            >
              {previewOnly ? (
                <>
                  <MousePointer2 size={15} />
                  Edit page
                </>
              ) : (
                <>
                  <Eye size={15} />
                  Preview
                </>
              )}
            </button>
            <div className="design-tools" aria-label="Page controls">
              <button
                type="button"
                className="icon-btn"
                aria-label="Undo page change"
                title="Undo"
                disabled={!undo || locked}
                onClick={() => {
                  undo?.()
                  select('')
                }}
              >
                <Undo2 size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Redo page change"
                title="Redo"
                disabled={!redo || locked}
                onClick={() => {
                  redo?.()
                  select('')
                }}
              >
                <Redo2 size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Desktop preview"
                aria-pressed={viewport === 'desktop'}
                onClick={() => setViewport('desktop')}
              >
                <Monitor size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Mobile preview"
                aria-pressed={viewport === 'mobile'}
                onClick={() => setViewport('mobile')}
              >
                <Smartphone size={16} />
              </button>
            </div>
          </header>
          <div className="website-preview-canvas" data-viewport={viewport}>
            {previewOnly ? (
              <iframe title="Website draft preview" srcDoc={renderWebsite(draft)} sandbox="" />
            ) : (
              <SiteCanvas
                draft={draft}
                change={setDraft}
                enabled={!busy && !locked}
                selection={selected || (tab === 'Design' ? 'hero' : '')}
                sample={setSample}
                select={pick}
                jump={jump}
              />
            )}
          </div>
        </section>
      </div>
    </dialog>
  )
}
