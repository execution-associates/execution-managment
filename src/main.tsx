import { I18nProvider, useI18n } from './i18n'
import { useFinance } from './finance/useFinance'
import McpAccess from './McpAccess'
import { isMcpOAuthRequest, McpOAuthConsent } from './McpOAuthConsent'
import { lazy, Suspense, useState, useEffect, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ChartColumn,
  Activity,
  ArrowUpRight,
  FileText,
  Sheet,
  Kanban,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Globe,
  Settings as Gear,
  UserPlus,
  X,
} from 'lucide-react'
import '@fontsource-variable/geist/index.css'
import '@fontsource-variable/geist-mono/index.css'
import '@fontsource-variable/newsreader/index.css'
import '@fontsource-variable/newsreader/wght-italic.css'
import './app.css'
import './finish.css'
import { startFinish } from './finish'
import { type PageProps, type Section, type Snapshot } from './model'
import { workspaceSearch } from './workspace-search'
import { api, Avatar, Modal, sections } from './ui'
import { sample } from './demo'
import Overview from './Overview'
import { hasStudio } from './agent-permissions'
import { hostedDemo } from './AIConnections'
import { NotificationCenter, useDashboardLayout } from './DashboardTools'
import { mergeById, type ContactPage, type DealPage } from './crm-data'
const ImportModule = lazy(() => import('./ImportModule'))
import { ContactEditor, Contacts, DealEditor, Pipeline } from './CRM'
import { Login, Setup, PasswordSettings } from './Setup'
import Projects from './modules/Projects'
import Calendar from './modules/Calendar'
import Files from './modules/Files'
import { useFileCatalog } from './use-file-catalog'
import Inbox from './modules/Inbox'
import Team from './Team'
import Workflows from './Workflows'
import Settings, { Payments } from './Settings'

import { AppearanceOptions, MenuSwitch, ThemeSwitch, useAppearance } from './Appearance'
import { icons, Navigation, usePageTitle } from './Navigation'
import './shell.css'
import Assistant from './AssistantPanel'
import type { PageChoice } from './WebsiteHome'
const BundleEditor = lazy(() => import('./BundleEditor'))
const WebsiteHome = lazy(() => import('./WebsiteHome'))
const SiteBuilder = lazy(() => import('./SiteBuilder'))
import type { Question } from './reports/operations'
const OperationsCenter = lazy(() => import('./reports/OperationsCenter'))
const Reports = lazy(() => import('./reports/Reports'))
const Finance = lazy(() => import('./finance/Finance'))
const Collections = lazy(() => import('./Collections'))
const PersonalModules = lazy(() => import('./Marketplace').then((m) => ({ default: m.PersonalModules })))
const RecordAudit = lazy(() => import('./RecordAudit'))
const Marketplace = lazy(() => import('./Marketplace'))
const SupportDesk = lazy(() => import('./SupportDesk'))
const OfficePage = lazy(() => import('./modules/OfficePage'))
function officeRoute() {
  const [path, query] = location.hash.split('?')
  const folderId = new URLSearchParams(query).get('folder') || undefined
  const match = /^#office\/(docx|xlsx)(?:\/([\w.-]{1,100}))?$/.exec(path)
  return match
    ? { kind: match[1] as 'docx' | 'xlsx', fileId: match[2], folderId: match[2] ? undefined : folderId }
    : undefined
}
import { useDiagnostics } from './Diagnostics'
import { catalog, type ModuleTarget } from './module-catalog'
import './studio.css'

import type { Connection } from './AIConnections'
type Overlay =
  | Connection
  | 'search'
  | 'create'
  | 'contact'
  | 'deal'
  | 'profile'
  | 'mcp'
  | 'import'
  | 'csv'
  | 'assistant'
  | 'website'
  | 'bundle-editor'
  | 'editor'
  | 'reports'
  | 'operations'
  | 'marketplace'
  | 'modules'
  | 'audit'
  | 'support'
  | 'voice'
const demoKey = 'execution-managment.sample.v2'
function getDemo() {
  const saved = localStorage.getItem(demoKey)
  try {
    return saved ? (JSON.parse(saved) as Snapshot) : sample()
  } catch {
    return sample()
  }
}
function OperationsDialog({
  storageKey,
  onClose,
  ...props
}: PageProps & { storageKey?: string; onClose: () => void }) {
  const [draft, chart] = useState<Question>()
  if (storageKey && draft)
    return (
      <Reports
        {...props}
        storageKey={storageKey}
        onClose={onClose}
        openOperations={() => chart(undefined)}
        initialQuery={draft}
      />
    )
  return (
    <Modal title="Operations center" wide onClose={onClose}>
      <div className="rp stack">
        <OperationsCenter
          {...props}
          chart={storageKey ? chart : undefined}
          go={(section, id) => {
            onClose()
            props.go(section, id)
          }}
        />
      </div>
    </Modal>
  )
}
function useModulePreference(key: string, notify: (message: string) => void) {
  const [enabledKey, set] = useState('')
  useEffect(() => {
    const read = () => {
      try {
        set(localStorage.getItem(key) === 'on' ? key : '')
      } catch {
        set('')
      }
    }
    read()
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) read()
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])
  function toggle(enabled: boolean) {
    set(enabled ? key : '')
    try {
      localStorage.setItem(key, enabled ? 'on' : 'off')
    } catch {
      notify('Storage is unavailable. This preference applies until reload.')
    }
  }
  return [enabledKey === key, toggle] as const
}
function App() {
  const state = useState<Snapshot>()
  const sampleState = useState(false)
  return (
    <I18nProvider memberId={state[0]?.memberId} demo={sampleState[0]}>
      <WorkspaceApp state={state} sampleState={sampleState} />
    </I18nProvider>
  )
}
function WorkspaceApp({
  state,
  sampleState,
}: {
  state: [Snapshot | undefined, React.Dispatch<React.SetStateAction<Snapshot | undefined>>]
  sampleState: [boolean, React.Dispatch<React.SetStateAction<boolean>>]
}) {
  const { t } = useI18n()
  const title = usePageTitle()
  const checkout = new URLSearchParams(location.search).get('checkout')
  const [snapshot, setSnapshot] = state
  const [loading, setLoading] = useState(true)
  const [demo, setDemo] = sampleState
  const [office, openOffice] = useState(officeRoute)
  const [section, setSection] = useState<Section>(
    () => sections.find((s) => s === location.hash.slice(1)) ?? 'Overview',
  )
  const appearance = useAppearance(snapshot?.memberId, demo)
  const [overlay, setOverlay] = useState<Overlay | undefined>(() =>
    location.hash === '#Website' ? 'website' : undefined,
  )
  const [bundlePath, setBundlePath] = useState('')
  function openWebsite() {
    siteStart('site')
    if (location.hash !== '#Website') history.pushState(null, '', '#Website')
    setOverlay('website')
  }
  const [choice, selectPage] = useState<PageChoice>({ slug: '' })
  const { pagePreview, previewPage } = appearance
  const [siteAI, configureSiteAI] = useState(false)
  const [voicePrompt, setVoicePrompt] = useState('')
  const [siteMode, siteStart] = useState<'site' | 'migration' | 'landing'>('site')
  const [brief, prepare] = useState<{
    text: string
    advanced: boolean
    preferConnected?: boolean
    website?: boolean
  }>({
    text: '',
    advanced: false,
  })
  const [designerRequested, designer] = useState(false)
  useDiagnostics(section, !!snapshot && !demo)
  function edit(choice: PageChoice) {
    selectPage(choice)
    setOverlay('editor')
  }
  function ask(text: string, slug = '', advanced = false, preferConnected = false, website = false) {
    prepare({ text, advanced, preferConnected, website })
    selectPage({ slug })
    setOverlay('assistant')
  }
  const [toast, notify] = useState('')
  const data = snapshot?.workspace
  const me = data?.members.find((m) => m.id === snapshot?.memberId && m.active)
  const dashboard = useDashboardLayout(
    me,
    demo,
    !(snapshot?.contactCount ?? data?.contacts.length) || !data?.pipelines.length,
    notify,
  )
  const memberKey = (demo ? 'demo:' : '') + snapshot?.memberId
  const finance = useFinance(
    snapshot?.workspace.members.find((m) => m.id === snapshot.memberId),
    demo,
    section,
  )
  const reportKey = 'execution-reports:v1:' + memberKey
  const [reportsEnabled, toggleReports] = useModulePreference(reportKey, notify)
  const [operationsEnabled, toggleOperations] = useModulePreference(
    'execution-operations:v1:' + memberKey,
    notify,
  )
  function launch(target: ModuleTarget) {
    if (target === 'finance') go('Payments', 'finance:home')
    else if (target === 'reports') {
      toggleReports(true)
      setOverlay('reports')
    } else if (target === 'operations') {
      toggleOperations(true)
      setOverlay('operations')
    } else if (target === 'designer') {
      go('Workflows')
      designer(true)
    } else if (target === 'support') setOverlay('support')
    else if (target === 'social') go('Social')
    else if (target === 'slack') go('Workflows')
    else if (target === 'custom') ask(catalog.find((m) => m.target === target)!.instruction, '', true)
    else if (target !== 'kit') {
      siteStart(target)
      setOverlay('website')
    }
  }
  const [search, query] = useState('')
  const [searchLimit, setSearchLimit] = useState(12)
  const [target, focus] = useState<{ id: string; visit: number }>()
  const openId = target?.id
  const [setup, setSetup] = useState(false)
  const [mailCount, countMail] = useState(0)
  useEffect(() => {
    const current = snapshot?.workspace.members.find((m) => m.id === snapshot.memberId)
    if (demo || !current || !(current.role === 'admin' || current.access.includes('Inbox'))) {
      countMail(0)
      return
    }
    let active = true
    void api<{ unread: number }>('mail/count')
      .then((r) => {
        if (active) countMail(r.unread)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [snapshot, demo])
  const [found, setFound] = useState<{ contacts: ContactPage['contacts']; deals: DealPage['deals'] }>()
  useEffect(() => {
    setFound(undefined)
    const q = search.trim()
    if (demo || !snapshot || overlay !== 'search' || q.length < 2) return
    const current = snapshot.workspace.members.find((m) => m.id === snapshot.memberId)
    if (!current) return
    const controller = new AbortController()
    const canSearch = (s: Section) => current.role === 'admin' || current.access.includes(s)
    const suffix = '?limit=30&q=' + encodeURIComponent(q)
    const timer = setTimeout(
      () =>
        void Promise.all([
          canSearch('Contacts')
            ? api<ContactPage>('contacts' + suffix, undefined, 'GET', controller.signal).catch(() => null)
            : null,
          canSearch('Pipeline')
            ? api<DealPage>('deals' + suffix, undefined, 'GET', controller.signal).catch(() => null)
            : null,
        ]).then(([c, d]) => {
          if (!controller.signal.aborted) setFound({ contacts: c?.contacts || [], deals: d?.deals || [] })
        }),
      220,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [demo, snapshot, overlay, search])
  const saving = useRef(false)
  function close() {
    if (location.hash === '#Website') history.replaceState(null, '', '#' + section)
    resetOverlay()
  }
  function resetOverlay() {
    setBundlePath('')
    previewPage(undefined)
    configureSiteAI(false)
    setVoicePrompt('')
    selectPage({ slug: '' })
    prepare({ text: '', advanced: false })
    siteStart('site')
    designer(false)
    setOverlay(undefined)
    query('')
    setSearchLimit(12)
  }
  function go(s: Section, id?: string) {
    close()
    if (office) {
      openOffice(undefined)
      void refresh()
    }
    setSection(s)
    focus((previous) => (id ? { id, visit: (previous?.visit ?? 0) + 1 } : undefined))
    if (location.hash !== '#' + s) history.pushState(null, '', '#' + s)
    window.scrollTo(0, 0)
  }
  function explore() {
    setDemo(true)
    setSnapshot(getDemo())
    setLoading(false)
    sessionStorage.setItem('execution-sample', '1')
  }
  useEffect(() => {
    if (demo || !snapshot) return
    const expire = () => {
      sessionStorage.setItem('execution-signin', '1')
      // Drop all cached records, open dialogs and in-flight application state.
      location.replace(location.pathname)
    }
    window.addEventListener('workspace-session-expired', expire)
    return () => window.removeEventListener('workspace-session-expired', expire)
  }, [demo, snapshot])
  useEffect(() => {
    if (checkout === 'success' || checkout === 'canceled') return
    const onboarding =
      location.hash.startsWith('#access=') ||
      location.hash.startsWith('#invite=') ||
      location.hash === '#first'
    if (
      !onboarding &&
      (sessionStorage.getItem('execution-sample') === '1' ||
        (import.meta.env.DEV && location.search !== '?login' && !sessionStorage.getItem('execution-signin')))
    ) {
      explore()
      return
    }
    if (onboarding) {
      setLoading(false)
      return
    }
    void api<Snapshot>('workspace')
      .then(setSnapshot)
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => notify(''), 4200)
    return () => clearTimeout(timer)
  }, [toast])
  useEffect(() => {
    const onPop = () => {
      if (!window.dispatchEvent(new Event('office-before-navigate', { cancelable: true }))) return
      openOffice(officeRoute())
      setSection(sections.find((s) => s === location.hash.slice(1)) || 'Overview')
      focus(undefined)
      const pages = location.hash === '#Website'
      resetOverlay()
      if (pages) setOverlay('website')
    }
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        !officeRoute() &&
        snapshot &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        setOverlay('search')
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('popstate', onPop)
    window.addEventListener('hashchange', onPop)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('hashchange', onPop)
    }
  }, [snapshot])
  useEffect(() => {
    if (office || section !== 'Files' || !snapshot || demo) return
    const current = snapshot
    const sync = () => {
      if (saving.current || document.querySelector('dialog[open]')) return
      void api<Snapshot>('workspace')
        .then((latest) =>
          setSnapshot((before) =>
            before === current && latest.revision > before.revision ? latest : before,
          ),
        )
        .catch(() => {})
    }
    window.addEventListener('focus', sync)
    return () => window.removeEventListener('focus', sync)
  }, [section, snapshot, office, demo])
  const fileCatalog = useFileCatalog(
    snapshot,
    !demo &&
      !office &&
      (section === 'Files' ||
        ((section === 'Inbox' || section === 'Social' || overlay === 'search') &&
          (snapshot?.fileCount ?? 0) > (snapshot?.workspace.files.length ?? 0))),
  )
  const status = toast && (
    <div className="toast" role="status">
      {toast}
      <button onClick={() => notify('')} aria-label="Dismiss">
        <X size={15} />
      </button>
    </div>
  )
  if (checkout === 'success' || checkout === 'canceled')
    return (
      <div className="entrance">
        <div className="poster">
          <img className="lockup" src="/lockup.png" alt="Execution Associates" />
        </div>
        <div className="entry-side">
          <div className="entry-form">
            <span className="kicker">Stripe Checkout</span>
            <h2>{checkout === 'success' ? 'Thank you.' : 'Checkout canceled'}</h2>
            <p>
              {checkout === 'success'
                ? 'Checkout is complete. The merchant will receive payment confirmation directly from Stripe.'
                : 'You can return to the original payment link when you are ready.'}
            </p>
            <p>You can close this page.</p>
          </div>
        </div>
      </div>
    )
  if (loading)
    return (
      <div className="loading">
        <img width="68" alt="Execution Associates" src="/mark.png" />
      </div>
    )
  if (!snapshot || !data || !me)
    return (
      <>
        <div className="entry-appearance">
          <ThemeSwitch appearance={appearance} />
        </div>
        <Login
          onLogin={(s) => {
            sessionStorage.setItem('execution-signin', '1')
            sessionStorage.removeItem('execution-sample')
            setDemo(false)
            setSnapshot(s)
            if (!office) go(section === 'Inbox' ? 'Inbox' : 'Overview')
          }}
          tryDemo={() => {
            explore()
            go('Overview')
          }}
        />
      </>
    )
  async function signOut() {
    if (!demo) {
      try {
        await api('logout', {})
      } catch {
        notify('Sign out failed. Please retry.')
        return
      }
    }
    if (location.hostname === 'crm-demo.execution.associates') {
      location.replace('/')
      return
    }
    sessionStorage.setItem('execution-signin', '1')
    sessionStorage.removeItem('execution-sample')
    close()
    setSnapshot(undefined)
    setDemo(false)
    setSetup(false)
    history.replaceState(null, '', location.pathname)
  }
  function showError(e: unknown) {
    const message = e instanceof Error ? e.message : 'Unable to save changes.'
    const active = document.querySelector('dialog[open] .modal-body')
    if (active) {
      active.querySelector('.request-error')?.remove()
      const error = document.createElement('p')
      error.className = 'request-error'
      error.setAttribute('role', 'alert')
      error.textContent = message
      active.appendChild(error)
      error.scrollIntoView({ block: 'nearest' })
    } else notify(message)
  }
  const refresh = async () => {
    if (demo) return
    try {
      setSnapshot(await api<Snapshot>('workspace'))
    } catch (e) {
      showError(e)
    }
  }
  const save: PageProps['save'] = async (patch, message) => {
    if (saving.current) {
      notify('A save is already in progress. Try again.')
      return false
    }
    saving.current = true
    try {
      const workspace = { ...data, ...patch }
      const next = demo
        ? { ...snapshot, workspace, revision: snapshot.revision + 1 }
        : await api<Snapshot>('workspace', { workspace, revision: snapshot.revision }, 'PUT')
      if (demo) localStorage.setItem(demoKey, JSON.stringify(next))
      setSnapshot(next)
      if (message) notify(message)
      return true
    } catch (e) {
      if ((e as Error).message.includes('workspace changed')) await refresh()
      showError(e)
      return false
    } finally {
      saving.current = false
    }
  }
  const can = (s: Section) =>
    me.role === 'admin' || (s !== 'Team' && s !== 'Settings' && (s === 'Overview' || me.access.includes(s)))
  const active = can(section) ? section : 'Overview'
  const withFiles = fileCatalog ? { ...data, files: fileCatalog.files } : data
  const props: PageProps = {
    fileCount: snapshot.fileCount,
    contactCount: snapshot.contactCount,
    dealTotals: snapshot.dealTotals,
    data,
    me,
    save,
    refresh,
    go,
    notify,
    section: active,
    demo,
  }
  if ((!data.setupComplete || setup) && me.role === 'admin')
    return (
      <>
        <div className="entry-appearance">
          <ThemeSwitch appearance={appearance} />
        </div>
        <Setup
          {...props}
          onDone={setup ? () => setSetup(false) : undefined}
          openImport={() => {
            go('Contacts')
            setOverlay('import')
          }}
        />
        {status}
      </>
    )
  if (office)
    return (
      <Suspense fallback={<div className="loading">Opening file…</div>}>
        {can('Files') ? (
          <OfficePage
            key={office.kind + ':' + (office.fileId ?? office.folderId ?? '')}
            {...props}
            {...office}
            section="Files"
            revision={snapshot.revision}
          />
        ) : (
          <div className="loading">
            <p>You need Files access to open this editor.</p>
            <button className="btn" onClick={() => go('Overview')}>
              Back to workspace
            </button>
          </div>
        )}
        {status}
      </Suspense>
    )
  const unread = demo ? data.messages.filter((m) => !m.read).length : mailCount
  const matches =
    overlay === 'search'
      ? workspaceSearch(
          found
            ? {
                ...withFiles,
                contacts: mergeById(found.contacts, data.contacts),
                deals: mergeById(found.deals, data.deals),
              }
            : withFiles,
          search,
          can,
          sections.map((section) => ({ section, label: title(section) })),
          reportsEnabled,
          operationsEnabled,
          finance.active,
        )
      : []
  const pages: Record<Section, ReactNode> = {
    Overview: (
      <Overview
        {...props}
        openImport={() => setOverlay('import')}
        voice={() => setOverlay('voice')}
        theme={appearance.theme}
        dashboard={dashboard}
        previewLayout={pagePreview?.layout}
        create={() => setOverlay('create')}
        website={openWebsite}
        setup={() => setSetup(true)}
      />
    ),
    Contacts:
      openId === 'collections' ? (
        <Suspense fallback={<div role="status">Loading custom objects…</div>}>
          <button className="link" onClick={() => go('Contacts')}>
            ← {t(['Contacts', 'Contactos', 'Contacts'])}
          </button>
          <Collections {...props} />
        </Suspense>
      ) : (
        <Contacts
          {...props}
          openId={openId}
          openImport={() => setOverlay('import')}
          openCsv={() => setOverlay('csv')}
        />
      ),
    Pipeline: <Pipeline {...props} openId={openId} />,
    Projects: <Projects {...props} openId={openId} />,
    Files: (
      <Files
        {...props}
        data={withFiles}
        catalogError={fileCatalog?.error}
        storedUsage={fileCatalog?.usedBytes}
        openId={openId}
        revision={snapshot.revision}
      />
    ),
    Inbox: <Inbox {...props} data={withFiles} openId={openId} />,
    Social: (
      <Calendar
        {...props}
        data={withFiles}
        openId={openId}
        askPublisher={hasStudio(me) ? (prompt) => ask(prompt, '', false, true) : undefined}
      />
    ),
    Calendar: <Calendar {...props} openId={openId} />,
    Workflows: (
      <Workflows
        {...props}
        openId={openId}
        designerRequested={designerRequested}
        onDesignerOpened={() => designer(false)}
        describe={() => ask('', '', false, true)}
      />
    ),
    Payments: finance.active ? (
      <Suspense fallback={<div role="status">Opening Finance…</div>}>
        <Finance {...props} control={finance} openId={openId} />
      </Suspense>
    ) : (
      <Payments {...props} openId={openId} />
    ),
    Team: <Team {...props} />,
    Settings: <Settings {...props} openId={openId} setup={() => setSetup(true)} openStudio={setOverlay} />,
  }
  return (
    <div className={'shell' + (active === 'Overview' ? ' home' : '')} data-menu={appearance.position}>
      <div className="surface">
        <header className="topbar">
          <Navigation
            website={openWebsite}
            {...props}
            finance={finance.active}
            position={appearance.position}
            can={can}
            unread={unread}
          />
          <div className="top-actions">
            {demo && (
              <button className="sample" onClick={() => setOverlay('profile')}>
                Sample workspace
              </button>
            )}
            <button
              className="finder"
              onClick={() => setOverlay('search')}
              aria-label={t(['Search workspace', 'Buscar en el espacio', 'Rechercher dans l’espace'])}
            >
              <Search size={16} />
              <span>{t(['Search', 'Buscar', 'Rechercher'])}</span>
              <kbd>{navigator.platform.includes('Mac') ? '\u2318' : 'Ctrl'} K</kbd>
            </button>
            {hasStudio(me) && (
              <button
                className="icon-btn studio-open"
                aria-label="Open AI studio"
                title={'AI chat · ' + title(active)}
                onClick={() => ask('', '', false, true)}
              >
                <Sparkles />
                <span>AI chat</span>
              </button>
            )}
            <NotificationCenter {...props} unread={unread} />
            <MenuSwitch appearance={appearance} />
            <ThemeSwitch appearance={appearance} />
            {!demo && (
              <button className="icon-btn" title="Refresh workspace" onClick={refresh}>
                <RefreshCw />
              </button>
            )}
            {(can('Pipeline') || can('Projects') || can('Contacts') || can('Calendar')) && (
              <button className="btn primary create" onClick={() => setOverlay('create')}>
                <Plus />
                Create
              </button>
            )}
            <button
              className="account"
              aria-label={'Profile and appearance for ' + me.name}
              title={me.name}
              onClick={() => setOverlay('profile')}
            >
              <Avatar name={me.name} />
            </button>
          </div>
        </header>
        <main key={`${active}:${target?.visit ?? 0}`}>{pages[active]}</main>
      </div>
      <Suspense
        fallback={
          <div role="status" className="toast">
            Opening module…
          </div>
        }
      >
        {overlay === 'modules' && <PersonalModules demo={demo} onClose={close} />}
        {overlay === 'audit' && me.role === 'admin' && !demo && <RecordAudit {...props} close={close} />}
        {me.role === 'admin' && (overlay === 'import' || overlay === 'csv') && (
          <ImportModule
            key={overlay}
            csvOnly={overlay === 'csv'}
            onClose={close}
            refresh={refresh}
            ask={setVoicePrompt}
            demo={demo || hostedDemo}
          />
        )}
        {me.role === 'admin' && (overlay === 'support' || overlay === 'voice') && (
          <SupportDesk onClose={close} demo={demo} initialVoice={overlay === 'voice'} ask={setVoicePrompt} />
        )}
        {me.role === 'admin' && reportsEnabled && overlay === 'reports' && (
          <Reports
            {...props}
            openFinance={finance.active ? () => go('Payments', 'finance:reports') : undefined}
            storageKey={reportKey + ':cards'}
            onClose={close}
            openOperations={operationsEnabled ? () => setOverlay('operations') : undefined}
          />
        )}
        {me.role === 'admin' && operationsEnabled && overlay === 'operations' && (
          <OperationsDialog
            key={memberKey}
            {...props}
            onClose={close}
            storageKey={reportsEnabled ? reportKey + ':cards' : undefined}
          />
        )}
        {me.role === 'admin' && overlay === 'marketplace' && (
          <Marketplace
            {...props}
            onClose={close}
            finance={finance}
            launch={launch}
            reportsEnabled={reportsEnabled}
            disableReports={() => toggleReports(false)}
            operationsEnabled={operationsEnabled}
            disableOperations={() => toggleOperations(false)}
            ask={(text, advanced) => ask(text, '', advanced)}
          />
        )}
        {me.role === 'admin' && overlay === 'website' && (
          <WebsiteHome
            demo={demo}
            initial={siteMode}
            openBundle={(path) => {
              setBundlePath(path)
              setOverlay('bundle-editor')
            }}
            onClose={close}
            edit={edit}
            ask={(text, slug, advanced) => ask(text, slug, advanced, true, true)}
          />
        )}
        {me.role === 'admin' && overlay === 'bundle-editor' && bundlePath && (
          <BundleEditor key={bundlePath} path={bundlePath} onClose={close} back={openWebsite} />
        )}
        {me.role === 'admin' && overlay === 'editor' && (
          <SiteBuilder
            key={choice.slug}
            {...props}
            onClose={close}
            page={choice.slug}
            startTab={choice.tab}
            suggestedCopy={choice.copy}
            connecting={siteAI}
            connectAI={() => configureSiteAI(true)}
            back={openWebsite}
          />
        )}
      </Suspense>
      {me.role === 'admin' &&
        (overlay === 'voice' || overlay === 'support' || overlay === 'import' || overlay === 'csv') &&
        voicePrompt && (
          <Assistant
            {...props}
            onClose={() => setVoicePrompt('')}
            appearance={appearance}
            initialMessage={voicePrompt}
            website={() => setVoicePrompt('')}
          />
        )}
      {me.role === 'admin' && overlay === 'editor' && siteAI && (
        <Assistant
          {...props}
          onClose={() => configureSiteAI(false)}
          appearance={appearance}
          connectionOnly
          pageTitle={choice.slug ? '/landing/' + choice.slug : 'Website homepage'}
          website={() => configureSiteAI(false)}
        />
      )}
      {hasStudio(me) &&
        (overlay === 'assistant' ||
          overlay === 'refuseless' ||
          overlay === 'openrouter' ||
          overlay === 'cheaperinference' ||
          overlay === 'codex' ||
          overlay === 'claude') && (
          <Assistant
            {...props}
            key={active + ':' + (brief.website ? choice.slug || 'homepage' : 'workspace')}
            onClose={close}
            appearance={appearance}
            websitePage={choice.slug}
            pageTitle={
              brief.website ? (choice.slug ? '/landing/' + choice.slug : 'Website homepage') : title(active)
            }
            pageScope={!brief.website && overlay === 'assistant'}
            dashboard={active === 'Overview' ? dashboard : undefined}
            previewPage={previewPage}
            initialMessage={brief.text}
            preferConnected={brief.preferConnected}
            initialConnection={overlay === 'assistant' ? undefined : overlay}
            advanced={brief.advanced}
            website={(copy) => (copy ? edit({ slug: choice.slug, copy }) : setOverlay('website'))}
          />
        )}
      {overlay === 'search' && (
        <Modal
          title={t(['Search workspace', 'Buscar en el espacio', 'Rechercher dans l’espace'])}
          onClose={close}
        >
          <input
            autoFocus
            type="search"
            aria-label="Search workspace"
            placeholder={t([
              'Search records, files, pages and shortcuts',
              'Buscar registros, archivos, páginas y accesos',
              'Rechercher fiches, fichiers, pages et raccourcis',
            ])}
            value={search}
            onKeyDown={(e) => {
              const first = e.currentTarget.nextElementSibling?.querySelector('button')
              if (first && (e.key === 'ArrowDown' || e.key === 'Enter')) {
                e.preventDefault()
                if (e.key === 'Enter') first.click()
                else first.focus()
              }
            }}
            onChange={(e) => {
              query(e.target.value)
              setSearchLimit(12)
            }}
          />
          <div
            className="result-list"
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
              e.preventDefault()
              const button = (e.target as HTMLElement).closest('button')
              const next =
                e.key === 'ArrowDown'
                  ? button?.nextElementSibling
                  : button?.previousElementSibling || e.currentTarget.previousElementSibling
              if (next instanceof HTMLElement) next.focus()
            }}
          >
            {matches.slice(0, searchLimit).map((match) => (
              <button
                key={'overlay' in match ? match.overlay : match.section + ':' + (match.id ?? '')}
                onClick={() => ('overlay' in match ? setOverlay(match.overlay) : go(match.section, match.id))}
              >
                {match.label}
                <small>{match.detail}</small>
              </button>
            ))}
            {matches.length > searchLimit && (
              <button className="link" onClick={() => setSearchLimit(searchLimit + 12)}>
                Show more results ({matches.length - searchLimit} remaining)
              </button>
            )}
            {!matches.length && <div className="empty">No results found.</div>}
          </div>
        </Modal>
      )}
      {overlay === 'mcp' && !demo && !hostedDemo && <McpAccess me={me} close={close} refresh={refresh} />}
      {overlay === 'profile' && (
        <Modal title={me.name} onClose={close}>
          <div className="stack">
            <p>
              {me.email} · {me.role}
            </p>
            {demo && (
              <p>
                This sample lives in this browser. Messages, publishing and payments are simulated or
                disabled.
              </p>
            )}
            {!demo && !hostedDemo && (
              <button className="btn" onClick={() => setOverlay('mcp')}>
                Personal MCP
              </button>
            )}
            {!demo && !hostedDemo && me.email && <PasswordSettings email={me.email} />}
            {!demo && !hostedDemo && (
              <>
                <button className="btn" onClick={() => setOverlay('modules')}>
                  {t(['My modules', 'Mis módulos', 'Mes modules'])}
                </button>
                {me.role === 'admin' && (
                  <button className="btn" onClick={() => setOverlay('audit')}>
                    {t(['Record history', 'Historial de registros', 'Historique des fiches'])}
                  </button>
                )}
              </>
            )}
            <AppearanceOptions appearance={appearance} />
            {me.role !== 'admin' && hasStudio(me) && (
              <button className="btn" onClick={() => setOverlay('assistant')}>
                <Sparkles />
                AI chat
              </button>
            )}
            {can('Settings') && (
              <button className="btn" onClick={() => go('Settings')}>
                <Gear />
                {t(['Workspace settings', 'Configuración del espacio', 'Paramètres de l’espace'])}
              </button>
            )}
            {demo && (
              <button
                className="btn"
                onClick={() => {
                  localStorage.removeItem(demoKey)
                  localStorage.removeItem('execution-workflow-opt-outs')
                  setSnapshot(sample())
                  go('Overview')
                  notify('Sample data restored')
                }}
              >
                Reset sample data
              </button>
            )}
            <button className="btn primary" onClick={signOut}>
              <LogOut />
              {demo ? 'Exit sample workspace' : 'Sign out'}
            </button>
          </div>
        </Modal>
      )}
      {overlay === 'create' && (
        <Modal title="Create" onClose={close}>
          <div className="result-list">
            {me.role === 'admin' && (
              <button onClick={openWebsite}>
                <Globe />
                Website
              </button>
            )}
            {me.role === 'admin' && (
              <button onClick={() => setOverlay('marketplace')}>
                <Sparkles /> Module marketplace
              </button>
            )}
            {me.role === 'admin' && reportsEnabled && (
              <button onClick={() => setOverlay('reports')}>
                <ChartColumn />
                Reporting studio
              </button>
            )}
            {me.role === 'admin' && operationsEnabled && (
              <button onClick={() => setOverlay('operations')}>
                <Activity />
                Operations center
              </button>
            )}
            {can('Contacts') && (
              <button onClick={() => setOverlay('contact')}>
                <UserPlus />
                New contact
              </button>
            )}
            {can('Pipeline') && (
              <button onClick={() => (data.stages.length ? setOverlay('deal') : go('Pipeline'))}>
                <Kanban />
                {data.stages.length ? 'New deal' : 'Set up a pipeline'}
              </button>
            )}
            {can('Files') && (
              <>
                <button onClick={() => go('Files', 'docx')}>
                  <FileText /> New document <small>Word · .docx</small>
                </button>
                <button onClick={() => go('Files', 'xlsx')}>
                  <Sheet /> New spreadsheet <small>Excel · .xlsx</small>
                </button>
              </>
            )}
            {(['Projects', 'Calendar', 'Social', 'Workflows', 'Team'] as Section[]).filter(can).map((s) => {
              const Icon = icons[s]
              return (
                <button onClick={() => go(s)} key={s}>
                  <Icon />
                  {title(s)}
                  <ArrowUpRight className="push" />
                </button>
              )
            })}
          </div>
        </Modal>
      )}
      {overlay === 'contact' && <ContactEditor props={props} close={close} />}
      {overlay === 'deal' && <DealEditor props={props} close={close} />}
      {status}
    </div>
  )
}
startFinish()
createRoot(document.getElementById('root')!).render(isMcpOAuthRequest() ? <McpOAuthConsent /> : <App />)
