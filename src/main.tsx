import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUpRight,
  Kanban,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Settings as Gear,
  UserPlus,
  X,
} from 'lucide-react'
import '@fontsource-variable/geist/index.css'
import '@fontsource-variable/geist-mono/index.css'
import '@fontsource-variable/newsreader/index.css'
import '@fontsource-variable/newsreader/wght-italic.css'
import './app.css'
import { type PageProps, type Section, type Snapshot } from './model'
import { api, Avatar, Modal, sections } from './ui'
import { sample } from './demo'
import Overview from './Overview'
import { ContactEditor, Contacts, DealEditor, Pipeline } from './CRM'
import { Login, Setup } from './Setup'
import Projects from './modules/Projects'
import Calendar from './modules/Calendar'
import Files from './modules/Files'
import Inbox from './modules/Inbox'
import Team from './Team'
import Workflows from './Workflows'
import Settings, { Payments } from './Settings'

import { AppearanceOptions, MenuSwitch, ThemeSwitch, useAppearance } from './Appearance'
import { icons, Navigation, sectionTitle as title } from './Navigation'
import './shell.css'

type Overlay = 'search' | 'create' | 'contact' | 'deal' | 'profile'
const demoKey = 'execution-managment.sample.v2'
function getDemo() {
  const saved = localStorage.getItem(demoKey)
  try {
    return saved ? (JSON.parse(saved) as Snapshot) : sample()
  } catch {
    return sample()
  }
}
function App() {
  const checkout = new URLSearchParams(location.search).get('checkout')
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [loading, setLoading] = useState(true)
  const [demo, setDemo] = useState(false)
  const [section, setSection] = useState<Section>(
    () => sections.find((s) => s === location.hash.slice(1)) ?? 'Overview',
  )
  const appearance = useAppearance(snapshot?.memberId, demo)
  const [overlay, setOverlay] = useState<Overlay>()
  const [search, query] = useState('')
  const [target, focus] = useState<{ id: string; visit: number }>()
  const openId = target?.id
  const [setup, setSetup] = useState(false)
  const [toast, notify] = useState('')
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
  const saving = useRef(false)
  const close = () => {
    setOverlay(undefined)
    query('')
  }
  function go(s: Section, id?: string) {
    close()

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
    if (
      !location.hash.startsWith('#invite=') &&
      (sessionStorage.getItem('execution-sample') === '1' ||
        (import.meta.env.DEV && location.search !== '?login' && !sessionStorage.getItem('execution-signin')))
    ) {
      explore()
      return
    }
    if (location.hash.startsWith('#invite=')) {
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
      setSection(sections.find((s) => s === location.hash.slice(1)) || 'Overview')
      focus(undefined)
      close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        snapshot &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        setOverlay('search')
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('popstate', onPop)
    }
  }, [snapshot])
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
  const data = snapshot?.workspace
  const me = data?.members.find((m) => m.id === snapshot?.memberId && m.active)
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
            go('Overview')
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
  const props: PageProps = { data, me, save, refresh, go, notify, section: active, demo }
  if ((!data.setupComplete || setup) && me.role === 'admin')
    return (
      <>
        <div className="entry-appearance">
          <ThemeSwitch appearance={appearance} />
        </div>
        <Setup {...props} onDone={setup ? () => setSetup(false) : undefined} />
        {status}
      </>
    )
  const unread = demo ? data.messages.filter((m) => !m.read).length : mailCount
  const matches = [
    ...data.contacts.map((c) => ({
      id: c.id,
      label: c.name,
      detail: c.company,
      section: 'Contacts' as Section,
    })),
    ...data.deals.map((d) => ({ id: d.id, label: d.title, detail: 'Deal', section: 'Pipeline' as Section })),
    ...sections.filter(can).map((s) => ({ id: '', label: title(s), detail: 'Page', section: s })),
  ]
    .filter((x) => can(x.section) && (x.label + ' ' + x.detail).toLowerCase().includes(search.toLowerCase()))
    .slice(0, 12)
  const pages: Record<Section, ReactNode> = {
    Overview: (
      <Overview
        {...props}
        theme={appearance.theme}
        create={() => setOverlay('create')}
        setup={() => setSetup(true)}
      />
    ),
    Contacts: <Contacts {...props} openId={openId} />,
    Pipeline: <Pipeline {...props} openId={openId} />,
    Projects: <Projects {...props} />,
    Files: <Files {...props} />,
    Inbox: <Inbox {...props} openId={openId} />,
    Social: <Calendar {...props} />,
    Calendar: <Calendar {...props} openId={openId} />,
    Workflows: <Workflows {...props} />,
    Payments: <Payments {...props} />,
    Team: <Team {...props} />,
    Settings: <Settings {...props} openId={openId} setup={() => setSetup(true)} />,
  }
  return (
    <div className={'shell' + (active === 'Overview' ? ' home' : '')} data-menu={appearance.position}>
      <div className="surface">
        <header className="topbar">
          <Navigation {...props} position={appearance.position} can={can} unread={unread} />
          <div className="top-actions">
            {demo && (
              <button className="sample" onClick={() => setOverlay('profile')}>
                Sample workspace
              </button>
            )}
            <button className="finder" onClick={() => setOverlay('search')} aria-label="Search workspace">
              <Search size={16} />
              <span>Search</span>
              <kbd>{navigator.platform.includes('Mac') ? '\u2318' : 'Ctrl'} K</kbd>
            </button>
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
      {overlay === 'search' && (
        <Modal title="Search workspace" onClose={close}>
          <input
            autoFocus
            type="search"
            placeholder="Contacts, companies, deals or pages"
            value={search}
            onChange={(e) => query(e.target.value)}
          />
          <div className="result-list">
            {matches.map((x) => (
              <button key={x.section + x.id} onClick={() => go(x.section, x.id || undefined)}>
                {x.label}
                <small>{x.detail}</small>
              </button>
            ))}
            {!matches.length && <div className="empty">No results found.</div>}
          </div>
        </Modal>
      )}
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
            <AppearanceOptions appearance={appearance} />
            {can('Settings') && (
              <button className="btn" onClick={() => go('Settings')}>
                <Gear />
                Workspace settings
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
createRoot(document.getElementById('root')!).render(<App />)
