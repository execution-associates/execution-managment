import { useEffect, useRef, useState } from 'react'
import {
  BriefcaseBusiness,
  CalendarDays,
  ChevronDown,
  CircleDollarSign,
  ContactRound,
  FolderClosed,
  Globe,
  Inbox,
  Kanban,
  LayoutDashboard,
  Menu,
  MessagesSquare,
  Settings,
  Users,
  Workflow,
  X,
} from 'lucide-react'
import type { PageProps, Section } from './model'
import { useI18n, type Messages } from './i18n'
import { useMedia } from './Appearance'

export const icons = {
  Overview: LayoutDashboard,
  Inbox,
  Calendar: CalendarDays,
  Pipeline: Kanban,
  Contacts: ContactRound,
  Projects: BriefcaseBusiness,
  Files: FolderClosed,
  Social: MessagesSquare,
  Workflows: Workflow,
  Payments: CircleDollarSign,
  Team: Users,
  Settings,
}
const groups: [string, Section[]][] = [
  ['Workspace', ['Overview', 'Inbox', 'Calendar', 'Projects', 'Files']],
  ['Business', ['Pipeline', 'Contacts', 'Payments', 'Social', 'Workflows']],
  ['Administration', ['Team', 'Settings']],
]
const primary: Section[] = ['Overview', 'Inbox', 'Calendar', 'Pipeline', 'Contacts', 'Projects']
const compact = matchMedia('(max-width: 1000px)')
export const sectionTitle = (s: Section) => (s === 'Social' ? 'Social calendar' : s)
const labels: Record<Section, Messages> = {
  Overview: ['Overview', 'Vista general', 'Vue d’ensemble'],
  Inbox: ['Inbox', 'Bandeja', 'Réception'],
  Calendar: ['Calendar', 'Calendario', 'Calendrier'],
  Pipeline: ['Pipeline', 'Ventas', 'Ventes'],
  Contacts: ['Contacts', 'Contactos', 'Contacts'],
  Projects: ['Projects', 'Proyectos', 'Projets'],
  Files: ['Files', 'Archivos', 'Fichiers'],
  Social: ['Social calendar', 'Calendario social', 'Calendrier social'],
  Workflows: ['Workflows', 'Flujos', 'Automatisations'],
  Payments: ['Payments', 'Pagos', 'Paiements'],
  Team: ['Team', 'Equipo', 'Équipe'],
  Settings: ['Settings', 'Ajustes', 'Paramètres'],
}
export function usePageTitle() {
  const { t } = useI18n()
  return (section: Section) => t(labels[section])
}
type NavProps = Pick<PageProps, 'go' | 'section' | 'me' | 'data'> & {
  position: 'top' | 'side'
  finance?: boolean
  website: () => void
  unread: number
  can: (section: Section) => boolean
}

export function Navigation({ position, section, go, can, unread, data, me, finance, website }: NavProps) {
  const { t } = useI18n()
  const title = usePageTitle()
  const labelFor = (s: Section) =>
    finance && s === 'Payments' ? t(['Finance', 'Finanzas', 'Finances']) : title(s)
  const small = useMedia(compact)
  const [more, setMore] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const drawer = useRef<HTMLDialogElement>(null)
  const onHome = section === 'Overview'
  useEffect(() => {
    setMore(false)
    drawer.current?.close()
  }, [small, position, section])
  useEffect(() => {
    if (!more) return
    function outside(event: Event) {
      if (!menu.current?.contains(event.target as Node)) setMore(false)
    }
    function keys(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMore(false)
        trigger.current?.focus()
      }
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('focusin', outside)
    window.addEventListener('keydown', keys)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('focusin', outside)
      window.removeEventListener('keydown', keys)
    }
  }, [more])

  const visit = (item: Section) => {
    setMore(false)
    drawer.current?.close()
    go(item)
  }
  const brand = (mark: boolean) => (
    <button className="brand" aria-label="Execution Associates home" onClick={() => visit('Overview')}>
      <img src={mark ? '/mark.png' : '/lockup.png'} alt="" />
    </button>
  )
  const link = (s: Section) => {
    const Icon = icons[s]
    const rail = !small && position === 'side'
    return (
      <button
        key={s}
        aria-current={section === s ? 'page' : undefined}
        aria-label={rail && s === 'Social' ? title(s) : undefined}
        onClick={() => visit(s)}
      >
        <Icon aria-hidden="true" />
        {rail && s === 'Social' ? 'Social' : labelFor(s)}
        {s === 'Inbox' && unread > 0 && <span className="unread">{unread > 99 ? '99+' : unread}</span>}
      </button>
    )
  }
  const groupLinks = (secondary = false) =>
    groups.map(([name, items]) => {
      const links = items.filter((s) => can(s) && (!secondary || !primary.includes(s)))
      const showWebsite = name === 'Business' && me.role === 'admin'
      return (
        (links.length > 0 || showWebsite) && (
          <div key={name} className="nav-group">
            <h3>
              {name === 'Workspace'
                ? t([name, 'Espacio', 'Espace'])
                : name === 'Business'
                  ? t([name, 'Negocio', 'Activité'])
                  : t([name, 'Administración', 'Administration'])}
            </h3>
            {links.map(link)}
            {showWebsite && (
              <button
                onClick={() => {
                  setMore(false)
                  drawer.current?.close()
                  website()
                }}
              >
                <Globe aria-hidden="true" />
                {t(['Website', 'Sitio web', 'Site web'])}
              </button>
            )}
          </div>
        )
      )
    })
  if (small)
    return (
      <>
        <button
          type="button"
          className="icon-btn mobile-menu"
          aria-label="Open navigation"
          onClick={() => drawer.current?.showModal()}
        >
          <Menu />
        </button>
        {onHome ? brand(false) : <b className="mobile-title">{labelFor(section)}</b>}
        <dialog
          className="nav-drawer"
          ref={drawer}
          aria-label="Navigation"
          onClick={(event) => {
            if (event.target === drawer.current) drawer.current.close()
          }}
        >
          <div className="drawer-inner">
            <div className="drawer-name">
              <span>{data.company || me.name}</span>
              <button className="icon-btn" aria-label="Close menu" onClick={() => drawer.current?.close()}>
                <X />
              </button>
            </div>
            <nav>{groupLinks()}</nav>
          </div>
        </dialog>
      </>
    )
  if (position === 'side')
    return (
      <>
        <aside className="rail">
          {brand(true)}
          <nav>{groupLinks()}</nav>
        </aside>
        <div className="crumb">
          <span>{data.company || 'Workspace'}</span>
          <span aria-hidden="true">/</span>
          <b>{labelFor(section)}</b>
        </div>
      </>
    )
  const extra = groups.flatMap(([, items]) => items).filter((item) => can(item) && !primary.includes(item))
  return (
    <>
      {brand(false)}
      <nav className="horizon">
        {primary.filter(can).map(link)}
        {(extra.length > 0 || me.role === 'admin') && (
          <div className="extra-nav" ref={menu}>
            <button
              ref={trigger}
              aria-expanded={more}
              aria-controls={more ? 'more-pages' : undefined}
              aria-label="More pages"
              className={extra.includes(section) ? 'current-more' : ''}
              onClick={() => setMore(!more)}
            >
              {t(['More', 'Más', 'Plus'])} <ChevronDown size={14} />
            </button>
            {more && (
              <div id="more-pages" className="nav-popup">
                {groupLinks(true)}
              </div>
            )}
          </div>
        )}
      </nav>
    </>
  )
}
