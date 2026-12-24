import { createContext, useContext, useEffect, useReducer } from 'react'
import { BriefcaseBusiness, CircleCheck, ContactRound, FileText, Kanban, Lock } from 'lucide-react'
import type { PageProps, Section } from '../model'
import { api } from '../ui'
import { parseRef, type Card, type RecordKind } from '../team-chat'
import type { TeamChat } from './useTeamChat'

export const ChatContext = createContext<{ chat: TeamChat; page: PageProps } | null>(null)
export const recordIcons = {
  contact: ContactRound,
  deal: Kanban,
  project: BriefcaseBusiness,
  task: CircleCheck,
  file: FileText,
}
const places: Record<RecordKind, Section> = {
  contact: 'Contacts',
  deal: 'Pipeline',
  project: 'Projects',
  task: 'Projects',
  file: 'Files',
}

// Cards are looked up in small groups and refreshed after a minute, so access changes show soon.
const cache = new Map<string, { card: Card | null; at: number }>()
const waiting = new Set<string>()
const watchers = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined
export function forgetCards() {
  cache.clear()
}
function request(ref: string) {
  if (waiting.has(ref)) return
  waiting.add(ref)
  timer ??= setTimeout(() => {
    timer = undefined
    const refs = [...waiting].slice(0, 100)
    void api<{ cards: Record<string, Card | null> }>('chat/cards', { refs })
      .then(({ cards }) => {
        for (const ref of refs) cache.set(ref, { card: cards[ref] ?? null, at: Date.now() })
      })
      .catch(() => {})
      .finally(() => {
        for (const ref of refs) waiting.delete(ref)
        for (const watcher of watchers) watcher()
      })
  }, 30)
}
export function useCard(ref: string) {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const entry = cache.get(ref)
  useEffect(() => {
    watchers.add(redraw)
    if (!entry || Date.now() - entry.at > 60_000) request(ref)
    return () => void watchers.delete(redraw)
  }, [ref, entry])
  return entry?.card
}
export function RecordChip({ reference }: { reference: string }) {
  const card = useCard(reference)
  const context = useContext(ChatContext)
  const { kind, id } = parseRef(reference)!
  const Icon = card === null ? Lock : recordIcons[kind]
  if (!card)
    return (
      <span
        className="tc-chip"
        title={card === null ? 'This record was removed or is not shared with you' : undefined}
      >
        <Icon size={14} aria-hidden="true" />
        {card === null ? 'You don’t have access' : 'Loading…'}
      </span>
    )
  return (
    <button
      type="button"
      className="tc-chip"
      onClick={() => context?.page.go(places[kind], kind === 'task' ? 'task:' + id : id)}
    >
      <Icon size={14} aria-hidden="true" />
      <b>{card.title}</b>
      <small>{card.detail}</small>
    </button>
  )
}
